// 식 인스턴스 의존 그래프 - 노드는 식 노드(식 인스턴스 번호)와 블록 노드(블록 풀 번호, block.ts) 두 종류다. 두 번호는
// 공간이 따로다. 간선 A -> B는 B를 평가하기 전에 A를 먼저 확정해야 한다는 뜻이다. 노드마다 간선 종류별로 incoming과
// outgoing 목록을 두고, 목록에는 [상대 노드, label]을 나란히 담는다. 간선 종류마다 시작점과 끝점의 노드 종류가 정해져
// 있어(간선 상수 주석), 종류별 목록은 한 번호 공간으로만 인덱싱된다.
//
// label은 간선에 붙은 숫자이고 그 뜻은 간선 종류가 정한다. 고르기 간선과 group 간선의 label은 request가 시작점
// 노드의 값과 비교해, 끝점이 평가 대상인지 정한다.

import {
  COND_POSITION,
  ELSE_POSITION,
  type ExprInstancePool,
  EXPR_KIND_TERNARY as NODE_TERNARY,
  NOT_SHARED,
  THEN_POSITION,
  type TExprKind as TNodeKind,
} from "./expr-layer.ts";
import type { LeafStoreSubject } from "./leaf-store.ts";
import type { TScope } from "./scope.ts";

type TNodeExprs = Pick<
  ExprInstancePool,
  | "create"
  | "findShared"
  | "markShared"
  | "free"
  | "kindOf"
  | "eagerInputCountOf"
  | "inputGlobalExprIndexAt"
  | "inputScopeUidOf"
  | "pairsOf"
  | "isExprOperand"
  | "operandValue"
  | "operandLeafIndexOf"
  | "setInputValue"
  | "triggerCountOf"
  | "evaluate"
  | "reevaluate"
  | "writeResult"
>;

type TLeafReader = Pick<LeafStoreSubject, "get">;

// 고르기 간선. 식 노드 -> 블록 노드. 시작점은 @if의 조건 식이고 끝점은 then이나 else 가지의 블록 노드, label은
// LABEL_THEN이나 LABEL_ELSE다. `@if (c) { ${x} }`면 `[c] --(then)--> [then 블록 노드] --observer--> [x]`이고, flush의
// pull은 c의 값이 then과 맞을 때만 x를 평가한다.
export const EDGE_CHOOSE = 0;
// 값 입력 간선. 식 노드 -> 식 노드. label은 끝점 식에서 이 입력이 들어가는 입력 자리다.
export const EDGE_INPUT = 1;
// group 간선. 식 노드 -> 블록 노드. 시작점은 개수 @for의 행 수 식이고 끝점은 행 블록 노드, label은 행 번호 k다. flush의
// pull은 k < 행 수일 때만 그 행 블록 노드가 observe하는 노드를 평가한다.
export const EDGE_GROUP = 2;
// observer 간선. 블록 노드 -> 식 노드. 블록이 식의 값을 그래프 밖(DOM, 가지 전환)에서 사용한다는 뜻이다. label은 늘 0이다.
// 노드를 평가할지는 그 노드를 observe하는 블록 노드가 평가 대상인지로 정한다(request).
export const EDGE_OBSERVE = 3;
// own 간선. 블록 노드 -> 블록 노드. 부모 블록이 자식 블록을 소유한다는 뜻이고, 블록끼리는 이 간선으로 트리를 이룬다.
// label은 늘 0이다. 부모의 outgoing이 자식 목록이고 그 순서가 DOM에 붙이는 순서다 - 가지 블록 노드는 그 안의 @if와
// @for 블록 노드, @if 블록 노드는 [then, else], @for 블록 노드는 회차 순서다. root 블록 노드는 들어오는 own 간선이 없다.
export const EDGE_OWN = 4;
type TEdgeKind = typeof EDGE_CHOOSE | typeof EDGE_INPUT | typeof EDGE_GROUP | typeof EDGE_OBSERVE | typeof EDGE_OWN;

// 고르기 간선의 label. then은 조건이 truthy일 때, else는 falsy일 때 끝점을 평가한다.
export const LABEL_THEN = 0;
export const LABEL_ELSE = 1;

// 삼항이 고른 갈래에 따라 설정하는 활성 간선. cond는 늘 활성이다.
const THEN_CHOSEN = (1 << COND_POSITION) | (1 << THEN_POSITION);
const ELSE_CHOSEN = (1 << COND_POSITION) | (1 << ELSE_POSITION);

// 들어오는 값 입력 간선이 모두 활성이다. 비트가 모두 켜진 값이다. 바깥에 내놓지 않는다 - "모두 활성"은 이 값과 노드의
// 입력 자리를 모두 켠 비트(입력 자리 0, 1이면 0b11) 두 가지로 나타날 수 있어, 값을 비교하면 틀린다. 판정은 isEdgeActive로만
// 한다.
const ALL_EDGES_ACTIVE = -1;

// 입력 자리에 연결한 입력 노드가 없다는 뜻(inputAt).
const NO_INPUT = -1;

export class RuntimeGraph {
  // incoming[kind][node]은 [시작점, label, 시작점, label, ...], outgoing[kind][node]은 [끝점, label, 끝점, label, ...]이다.
  // 간선이 없는 노드는 undefined다.
  //   0 -> 1 (label 7), 2 -> 1 (label 8)이면 incoming[kind][1] = [0, 7, 2, 8], outgoing[kind][0] = [1, 7]
  private incoming: Array<Array<number[] | undefined>> = [[], [], [], [], []];
  private outgoing: Array<Array<number[] | undefined>> = [[], [], [], [], []];
  // 노드 번호로 인덱싱한다. 한 번도 표시하지 않은 노드는 undefined다.
  private stale: boolean[] = [];
  // 노드 번호로 인덱싱한다. 설정하지 않은 노드는 undefined다.
  private activeEdges: number[] = [];
  // 노드 번호로 인덱싱한다. 한 번도 설정하지 않은 노드는 undefined다.
  private values: unknown[] = [];
  // leaf 간선. 시작점은 그래프 노드가 아니라 store의 leafIndex다. leafIncoming[node]은 자리 순서의 leafIndex이고 -1인
  // 자리는 간선이 없다. 한 번도 설정하지 않은 노드는 undefined다. leafOutgoing[leafIndex]은 그 leaf를 읽는 노드다 -
  // 읽는 노드가 하나뿐인 leaf가 대부분이라 하나면 번호 그대로, 둘째가 들어오면 Set으로 바꾼다. 한 노드가 같은 leaf를
  // 여러 자리에서 읽어도 한 번만 든다.
  //   (a + b) * a 에서 trigger 자리가 [a, b, a]면 leafIncoming[node] = [a, b, a], leafOutgoing[a] = node
  private leafIncoming: Array<number[] | undefined> = [];
  private leafOutgoing: Array<number | Set<number> | undefined> = [];
  // 노드 번호로 인덱싱한다. 마지막으로 평가한 뒤 leaf가 바뀐 leaf 간선 자리의 비트다. 자리 n의 leaf가 바뀌면 n번 비트를
  // 켠다(markLeafChanged). 평가할 때 꺼내 0으로 지우고 노드 평가에 넘긴다. 평가 대상이 아니라 평가하지 않은 노드는
  // 비트가 다음에 평가할 때까지 남는다. 한 번도 켜지 않은 노드는 undefined다.
  private changedLeafPositions: number[] = [];
  // markLeafChanged가 낡음 표시를 켠 노드. evaluateMarked가 평가하고 비운다. 배열을 만들지 않고 비우며 재사용한다.
  private marked: number[] = [];
  // 노드 번호로 인덱싱한다. 노드 종류(식 종류 EXPR_KIND_CALC, EXPR_KIND_TERNARY)다. createNode가 기록한다.
  private kinds: TNodeKind[] = [];
  // 블록 노드의 조건. 블록 노드 번호로 인덱싱하고, 그 블록 노드와 조상 중 고르기 간선이나 group 간선이 들어오는
  // 가장 가까운 블록 노드 번호를 담는다. 그런 블록 노드가 없으면 undefined다. 블록 노드가 평가 대상인지는 이 블록
  // 노드로 들어오는 간선만 보고 정한다(isBlockNodeActive). 블록 노드로 간선이 걸릴 때 기록한다(addEdge) - 블록
  // 노드는 부모의 조건이 정해진 뒤에 own 간선으로 붙는다.
  //   `@if (c) { @for (row of rows) { ${x} } }`의 행 블록 노드는 then 블록 노드를 담고, root 바로 아래 배열 @for의
  //   행 블록 노드는 undefined다.
  private conditionOf: Array<number | undefined> = [];
  // 다시 평가한 계산 식이 읽은 leaf가 달라진 자리([자리, leafIndex, ...]). 풀의 reevaluate가 채우면 곧바로 leaf 간선을
  // 고친다. 평가할 때마다 배열을 만들지 않고 비우며 재사용한다.
  private rereadLeaves: number[] = [];
  // 다시 평가한 값이 지난 값과 달라진 노드. 처음 평가한 노드는 넣지 않는다 - 그 값은 아직 아무도 보지 않았다. 결과
  // leaf에는 평가할 때 이미 기록했다. VM이 읽어 그 결과 leaf를 읽는 노드를 표시하거나 통지하고 비운다.
  readonly changedNodes: number[] = [];
  // 노드가 가리키는 식 인스턴스. 그래프는 노드를 만들 때 식 인스턴스를 만들고(create), 낡은 노드를 평가할 때 계산 식이면
  // evaluate나 reevaluate를, 삼항이면 operandValue를 호출한다. 다시 평가한 값이 바뀌면 writeResult를, 노드를 반납할 때
  // free를 호출한다.
  private exprs: TNodeExprs;
  // leaf 값을 읽는 store. store는 모든 층이 읽는 기반 층이라 그래프도 직접 읽는다. 쓰기는 정해진 경로(결과 leaf는
  // 풀의 writeResult)로만 해, 그래프에는 get만 준다.
  private store: TLeafReader;

  constructor(exprs: TNodeExprs, store: TLeafReader) {
    this.exprs = exprs;
    this.store = store;
  }

  // (globalExprIndex, scopeUid)로 공유 중인 노드를 찾아 돌려준다. 없으면 만들어(createNode) 공유 표에 올린다. VM이
  // 여러 행이 함께 쓰는 식을 실을 때와, 그래프가 입력 노드를 연결할 때(linkInput) 호출한다. 아직 평가하지 않은 노드를
  // 찾아도, 붙드는 쪽이 요청할 때 낡음 표시를 보고 평가한다.
  nodeOf = (globalExprIndex: number, pairs: TScope, scopeUid: number): number => {
    const shared = this.exprs.findShared(globalExprIndex, scopeUid);
    if (shared !== NOT_SHARED) {
      return shared;
    }
    const node = this.createNode(globalExprIndex, pairs, scopeUid);
    this.exprs.markShared(node);
    return node;
  };

  // 식 인스턴스를 만들어 노드로 더한다. 공유 표에 올리지 않는다 - 행마다 값이 달라 공유할 것이 없는 식을 VM이 실을 때
  // 호출한다. 아직 observer도 값 입력으로 읽는 노드도 없다 - 붙드는 쪽이 observer 간선이나 값 입력 간선의 addEdge를
  // 호출한다. 노드 종류를 기록하고 낡음 표시를 켠 뒤, 평가할 때마다 읽는 입력(계산 식의 입력, 삼항의 cond)을
  // 연결한다. 삼항의 갈래는 고를 때 연결한다(chooseBranch). 평가하지 않는다 - 처음 요청할 때 평가한다.
  createNode = (globalExprIndex: number, pairs: TScope, scopeUid: number): number => {
    const node = this.exprs.create(globalExprIndex, pairs, scopeUid);
    this.kinds[node] = this.exprs.kindOf(node);
    this.stale[node] = true;
    const eagerInputCount = this.exprs.eagerInputCountOf(node);
    for (let position = 0; position < eagerInputCount; position++) {
      this.linkInput(node, position);
    }
    return node;
  };

  // node의 입력 자리 position에 입력 노드를 연결해 그 번호를 돌려준다. 입력 노드는 다른 식들도 읽을 수 있어 늘
  // 공유한다(nodeOf). 값 입력 간선을 걸어 붙든다. 평가하지 않는다 - node를 평가할 때 요청한다.
  private linkInput = (node: number, position: number): number => {
    const inputGlobalExprIndex = this.exprs.inputGlobalExprIndexAt(node, position);
    const input = this.nodeOf(
      inputGlobalExprIndex,
      this.exprs.pairsOf(node),
      this.exprs.inputScopeUidOf(node, inputGlobalExprIndex),
    );
    this.addEdge(input, node, EDGE_INPUT, position);
    return input;
  };

  addEdge = (startNode: number, endNode: number, kind: TEdgeKind, label: number): void => {
    addToList(this.outgoing[kind], startNode, endNode, label);
    addToList(this.incoming[kind], endNode, startNode, label);
    // 조건 간선이 들어오는 블록 노드는 자기가 조건이다. own 간선으로 붙는 자식은 부모의 조건을 따르되, 이미 자기가
    // 조건인 블록 노드는 덮지 않는다.
    if (kind === EDGE_CHOOSE || kind === EDGE_GROUP) {
      this.conditionOf[endNode] = endNode;
    } else if (kind === EDGE_OWN && this.conditionOf[endNode] !== endNode) {
      this.conditionOf[endNode] = this.conditionOf[startNode];
    }
  };

  // 양 끝, 종류, label이 같은 간선 하나를 지운다. 값 입력 간선이면 시작점을 읽는 쪽이, observer 간선이면 끝점을
  // observe하는 쪽이 하나 줄었으므로 그 노드를 freeIfUnheld로 반납한다.
  removeEdge = (startNode: number, endNode: number, kind: TEdgeKind, label: number): void => {
    removeFromList(this.incoming[kind], endNode, startNode, label);
    removeFromList(this.outgoing[kind], startNode, endNode, label);
    if (kind === EDGE_INPUT) {
      this.freeIfUnheld(startNode);
    } else if (kind === EDGE_OBSERVE) {
      this.freeIfUnheld(endNode);
    }
  };

  // 블록 노드를 지운다. observe하던 노드로 가는 observer 간선을 모두 지워, 다른 observer도 값 입력으로 읽는 노드도
  // 없는 노드를 반납한다. 블록 노드로 들어오는 고르기, group, own 간선도 지운다. 자식 블록 노드는 호출자가 먼저 지운다.
  // 번호를 재사용하는 블록 노드가 옛 조건을 따르지 않게 conditionOf도 지운다.
  removeBlockNode = (blockNode: number): void => {
    // removeEdge가 이 목록에서 간선을 하나씩 빼므로, 지울 때마다 목록을 다시 읽어 끝 간선부터 지운다.
    let observed = this.outgoing[EDGE_OBSERVE][blockNode];
    while (observed !== undefined) {
      const last = observed.length - 2;
      this.removeEdge(blockNode, observed[last], EDGE_OBSERVE, observed[last + 1]);
      observed = this.outgoing[EDGE_OBSERVE][blockNode];
    }
    for (const kind of [EDGE_CHOOSE, EDGE_GROUP, EDGE_OWN] as const) {
      let incoming = this.incoming[kind][blockNode];
      while (incoming !== undefined) {
        const last = incoming.length - 2;
        this.removeEdge(incoming[last], blockNode, kind, incoming[last + 1]);
        incoming = this.incoming[kind][blockNode];
      }
    }
    this.conditionOf[blockNode] = undefined;
  };

  // leaf 간선이 아직 없는 node에 자리 순서의 leafIndex 목록으로 간선을 건다. 목록은 복사하지 않고 그래프가 가진다.
  private setLeafEdges = (node: number, leaves: number[]): void => {
    this.leafIncoming[node] = leaves;
    for (const leafIndex of leaves) {
      if (leafIndex >= 0) {
        this.addLeafReader(leafIndex, node);
      }
    }
  };

  // node의 자리 position의 leaf를 leafIndex로 바꾼다. -1이면 지운다. 옛 leaf는 node의 다른
  // 자리도 읽지 않을 때만 읽는 노드에서 뺀다.
  //   rows[pivot].price 에서 pivot이 0 -> 1이면 그 trigger 자리의 leaf가 40에서 43이 되어 40에서 빼고 43에 더한다.
  private setLeafEdge = (node: number, position: number, leafIndex: number): void => {
    const leaves = this.leafIncoming[node] as number[];
    const previous = leaves[position];
    if (previous === leafIndex) {
      return;
    }
    leaves[position] = leafIndex;
    if (previous >= 0 && !leaves.includes(previous)) {
      this.removeLeafReader(previous, node);
    }
    if (leafIndex >= 0) {
      this.addLeafReader(leafIndex, node);
    }
  };

  leafEdgesOf = (node: number): readonly number[] | undefined => this.leafIncoming[node];

  leafReadersOf = (leafIndex: number): number | Set<number> | undefined => this.leafOutgoing[leafIndex];

  changedLeafPositionsOf = (node: number): number => this.changedLeafPositions[node] ?? 0;

  // leafIndex를 leaf 간선으로 읽는 노드마다 그 leaf가 바뀐 것을 표시한다.
  markLeafChanged = (leafIndex: number): void => {
    const readers = this.leafOutgoing[leafIndex];
    if (readers === undefined) {
      return;
    }
    if (typeof readers === "number") {
      this.markReader(readers, leafIndex);
    } else {
      for (const node of readers) {
        this.markReader(node, leafIndex);
      }
    }
  };

  // node의 leaf 간선에서 leafIndex인 자리의 비트를 켠다. 같은 leaf를 두 자리가 읽으면(부모가 같은 leaf를 두 prop으로
  // 넘긴 경우) 두 비트를 켠다. 비트가 0이었으면 낡음 표시를 켜고 marked에 넣고, 그 값을 읽는 노드로 표시를 올린다.
  // 입력 노드의 새 값은 아직 몰라 위로는 비트를 켜지 않는다 - 평가할 때 입력 값을 비교한다.
  //
  // 비트가 0이 아니던 노드는 이미 marked에 있거나, 앞선 flush에서 평가 대상이 아니라 평가하지 않고 쉬는 노드다. 둘 다
  // 다시 넣지 않는다 - 쉬는 노드는 다시 붙을 때 평가한다. 낡음 표시만 켜져 있던 노드는 비트가 0이라 다시 든다. 평가할
  // 때 표시를 지우므로 두 번 평가하지 않는다.
  private markReader = (node: number, leafIndex: number): void => {
    const leaves = this.leafIncoming[node] as number[];
    const previous = this.changedLeafPositionsOf(node);
    let bits = previous;
    for (let n = 0; n < leaves.length; n++) {
      if (leaves[n] === leafIndex) {
        bits |= 1 << n;
      }
    }
    this.changedLeafPositions[node] = bits;
    if (previous === 0) {
      this.markStale(node);
      this.marked.push(node);
      this.markStaleDownstream(node, this.marked);
    }
  };

  // marked의 노드를 요청해 평가 대상이면 평가한다. 평가하고 나면 marked를 비운다. 노드 평가가 throw해도 나머지를 모두
  // 평가한 뒤 첫 예외를 다시 throw한다 - 이미 바뀐 leaf를 읽는 노드를 평가하다 말면 화면이 값을 따라오지 못한다.
  //
  // observer가 없는 노드(입력으로만 읽힘)는 요청하지 않는다. 그 값을 읽는 노드를 평가할 때 요청하고, 삼항이 고르지 않은
  // 갈래면 평가하지 않는다. 앞선 요청이 재귀로 이미 평가한 노드는 낡음 표시가 지워져 다시 평가하지 않는다.
  evaluateMarked = (): void => {
    const { marked } = this;
    let failed = false;
    let firstError: unknown;
    for (const node of marked) {
      if (this.incoming[EDGE_OBSERVE][node] === undefined) {
        continue;
      }
      try {
        this.request(node);
      } catch (error) {
        if (!failed) {
          failed = true;
          firstError = error;
        }
      }
    }
    marked.length = 0;
    if (failed) {
      throw firstError;
    }
  };

  private addLeafReader = (leafIndex: number, node: number): void => {
    const current = this.leafOutgoing[leafIndex];
    if (current === undefined) {
      this.leafOutgoing[leafIndex] = node;
    } else if (typeof current === "number") {
      if (current !== node) {
        this.leafOutgoing[leafIndex] = new Set([current, node]);
      }
    } else {
      current.add(node);
    }
  };

  private removeLeafReader = (leafIndex: number, node: number): void => {
    const current = this.leafOutgoing[leafIndex];
    if (current === node) {
      this.leafOutgoing[leafIndex] = undefined;
    } else if (current !== undefined && typeof current !== "number") {
      current.delete(node);
    }
  };

  incomingOf = (node: number, kind: TEdgeKind): readonly number[] | undefined => this.incoming[kind][node];

  outgoingOf = (node: number, kind: TEdgeKind): readonly number[] | undefined => this.outgoing[kind][node];

  // node에서 나가는 kind 간선 중 a번째와 b번째의 순서를 맞바꾼다. own 간선은 이 순서가 자식 순서다.
  swapOutgoingOrder = (node: number, kind: TEdgeKind, a: number, b: number): void => {
    const list = this.outgoing[kind][node] as number[];
    const endNode = list[2 * a];
    const label = list[2 * a + 1];
    list[2 * a] = list[2 * b];
    list[2 * a + 1] = list[2 * b + 1];
    list[2 * b] = endNode;
    list[2 * b + 1] = label;
  };

  // 노드의 값이 낡아 다시 평가해야 하는가. 노드 번호를 반납하기 전에 clearStale로 지워, 번호를 재사용한 노드가 옛 표시를
  // 물려받지 않게 한다.
  isStale = (node: number): boolean => this.stale[node] === true;

  markStale = (node: number): void => {
    this.stale[node] = true;
  };

  clearStale = (node: number): void => {
    this.stale[node] = false;
  };

  // 노드의 값. 노드(식 인스턴스)를 마지막으로 평가한 값이다. 노드 번호를 반납하기 전에 setValue(node, undefined)로 지워,
  // 번호를 재사용한 노드가 옛 값을 물려받지 않고 반납한 값을 붙들지도 않게 한다.
  valueOf = (node: number): unknown => this.values[node];

  setValue = (node: number, value: unknown): void => {
    this.values[node] = value;
  };

  // 노드가 낡았으면 평가 대상인지 보지 않고 평가해, 노드의 최신 값을 돌려준다. VM이 가지를 만들 때 보간에 넣을 값을
  // 받으려고 호출한다 - 만드는 가지는 곧 보일 가지라 값이 꼭 있어야 한다. 평가하다 throw하면 그대로 throw한다.
  freshValueOf = (node: number): unknown => {
    if (this.isStale(node)) {
      this.evaluateNode(node);
    }
    return this.values[node];
  };

  // observer도 값 입력으로 읽는 노드도 없으면 노드를 반납한다. 낡음 표시, 바뀐 leaf 자리 비트, 활성 간선, 노드 값,
  // leaf 간선을 지우고 식 인스턴스를 반납한 뒤(free), 들어오는 값 입력 간선을 놓는다. 그 시작점도 읽는 쪽이 없으면 removeEdge가 함께 반납한다. 입력을
  // 연결하던 중 throw한 노드도 그때까지 건 간선이 있어 여기서 놓인다.
  //
  // 쉬는 동안 낡음 표시가 남은 채 반납될 수 있고, 삼항은 활성 간선을 좁혀 두었다. 번호를 재사용한 새 노드가 물려받지
  // 않게 둘 다 되돌린다. 노드 값도 지워 반납한 값을 붙들지 않는다.
  freeIfUnheld = (node: number): void => {
    if (this.incoming[EDGE_OBSERVE][node] !== undefined || this.outgoing[EDGE_INPUT][node] !== undefined) {
      return;
    }
    this.clearStale(node);
    this.changedLeafPositions[node] = 0;
    this.resetActiveEdges(node);
    this.setValue(node, undefined);
    // 값이 바뀐 채 반납되면(가지를 만들다 throw한 경우) 목록에서 뺀다. 대개 목록이 비어 있어 찾기가 바로 끝난다.
    const indexInChangedNodes = this.changedNodes.indexOf(node);
    if (indexInChangedNodes >= 0) {
      this.changedNodes.splice(indexInChangedNodes, 1);
    }
    const leaves = this.leafIncoming[node];
    if (leaves !== undefined) {
      for (const leafIndex of leaves) {
        if (leafIndex >= 0) {
          this.removeLeafReader(leafIndex, node);
        }
      }
      this.leafIncoming[node] = undefined;
    }
    this.exprs.free(node);
    // removeEdge가 이 목록에서 간선을 하나씩 빼므로, 지울 때마다 목록을 다시 읽어 끝 간선부터 놓는다.
    let incoming = this.incoming[EDGE_INPUT][node];
    while (incoming !== undefined) {
      const last = incoming.length - 2;
      this.removeEdge(incoming[last], node, EDGE_INPUT, incoming[last + 1]);
      incoming = this.incoming[EDGE_INPUT][node];
    }
  };

  // node로 들어오는 값 입력 간선 중 활성인 것을 label(입력 자리)의 비트로 정한다. 표시는 활성 간선으로만 올라간다.
  // 간선마다 두지 않고 끝점에 두는 이유는 바꾸는 비용이다. 공유 cond가 뒤집혀 1000행의 삼항이 갈래를 바꿀 때, 간선마다
  // 두면 공유 갈래 노드의 outgoing 목록(길이 1000)을 행마다 훑지만 끝점에 두면 행마다 숫자 하나만 쓴다.
  //   삼항(입력 자리 cond 0, 참 갈래 1, 거짓 갈래 2)이 참 갈래를 고르면 0b011
  setActiveEdges = (node: number, bits: number): void => {
    this.activeEdges[node] = bits;
  };

  // node로 들어오는 값 입력 간선 중 label이 이것인 간선이 활성인가. 설정하지 않은 노드는 모두 활성이다.
  isEdgeActive = (node: number, label: number): boolean =>
    ((this.activeEdges[node] ?? ALL_EDGES_ACTIVE) & (1 << label)) !== 0;

  // node의 값을 활성 값 입력 간선으로 읽는 노드에 낡음 표시를 켜고, 그 노드의 값 입력 outgoing으로 이어 올린다. 이미
  // 낡은 노드에서는 멈춘다 - 그 아래는 이미 표시되어 있다. 새로 표시한 노드를 깊이 우선 순서로 reached 끝에 넣는다.
  // node 자신은 표시하지 않는다.
  //   ok ? price * 2 : row.x 에서 price * 2가 낡으면 ok가 true인 행의 삼항으로 올라간다. ok가 false인 행은 price * 2를
  //   고르지 않아 그 간선이 활성이 아니다.
  markStaleDownstream = (node: number, reached: number[]): void => {
    const outgoing = this.outgoing[EDGE_INPUT][node];
    if (outgoing === undefined) {
      return;
    }
    for (let i = 0; i < outgoing.length; i += 2) {
      const output = outgoing[i];
      if (!this.isEdgeActive(output, outgoing[i + 1]) || this.isStale(output)) {
        continue;
      }
      this.markStale(output);
      reached.push(output);
      this.markStaleDownstream(output, reached);
    }
  };

  // 노드가 평가 대상이면 true를 돌려준다. 평가 대상이고 낡았으면 평가한다(evaluateNode). 평가 대상이 아니면 평가하지 않고
  // 낡음 표시를 그대로 둔다 - 나중에 평가 대상이 될 때 그 표시로 평가한다. 값은 valueOf로 읽는다.
  //
  // 노드를 observe하는 블록 노드가 있으면 그중 하나라도 평가 대상이어야 평가 대상이다(isBlockNodeActive). observer
  // 간선이 없는 노드는 값 입력으로만 읽혀, 읽는 노드가 평가할 때만 요청하므로 늘 평가 대상이다.
  request = (node: number): boolean => {
    const observers = this.incoming[EDGE_OBSERVE][node];
    if (observers !== undefined && !this.someBlockNodeActive(observers)) {
      return false;
    }
    if (this.isStale(node)) {
      this.evaluateNode(node);
    }
    return true;
  };

  // observers는 observer 간선의 [블록 노드, 0, ...]다.
  private someBlockNodeActive = (observers: readonly number[]): boolean => {
    for (let i = 0; i < observers.length; i += 2) {
      if (this.isBlockNodeActive(observers[i])) {
        return true;
      }
    }
    return false;
  };

  // 블록 노드가 평가 대상인가. 블록 노드의 조건(conditionOf)이 없으면(root, 조건 없이 root까지 이어지는 블록 노드)
  // 평가 대상이다. 있으면 그 조건 블록 노드로 들어오는 간선으로 정한다 - 고르기 간선이면 시작점이 평가 대상이면서 그
  // 값이 label과 맞는 간선이, group 간선이면 행 번호가 행 수보다 작은 간선이 하나라도 있어야 한다.
  //
  // 조건 블록 노드에서 더 위로 올라가지 않는다. 시작점인 조건 식을 요청하면 그 조건 식을 observe하는 바깥 블록 노드가
  // 판정된다. 시작점이 평가 대상인지까지 보는 이유는 겹친 @if다. `@if (c1) { @if (c2) { ${x} } }`에서 c1이 false면
  // c2는 평가하지 않아 값이 낡았다. 그 낡은 값이 then과 맞아도 x를 평가하면 안 된다.
  private isBlockNodeActive = (blockNode: number): boolean => {
    const condition = this.conditionOf[blockNode];
    if (condition === undefined) {
      return true;
    }
    const chooseIncoming = this.incoming[EDGE_CHOOSE][condition];
    if (chooseIncoming !== undefined) {
      return this.someEdgeChooses(chooseIncoming);
    }
    return this.someRowInCount(this.incoming[EDGE_GROUP][condition]);
  };

  // 낡음 표시와 바뀐 leaf 자리 비트를 지우고 노드를 평가해 값을 기록한다. 평가하기 전에 지워, throw해도 다음 flush로
  // 남지 않는다. leaf 간선이 아직 없으면 처음 평가하는 것이다.
  //
  // 다시 평가한 값이 바뀌었으면 곧바로 결과 leaf에 기록하고(writeResult) changedNodes에 넣는다. 곧바로 기록해야 같은
  // round에 뒤이어 평가하는 노드가 그 결과 leaf의 새 값을 읽는다. NaN이 그대로면 바뀌지 않은 것이다 - !==로 비교하면
  // NaN끼리도 달라 평가할 때마다 결과 leaf에 기록하고 통지한다.
  private evaluateNode = (node: number): void => {
    const changedLeafPositions = this.changedLeafPositionsOf(node);
    const previous = this.values[node];
    const isFirstEvaluation = this.leafIncoming[node] === undefined;
    this.stale[node] = false;
    this.changedLeafPositions[node] = 0;
    let value: unknown;
    if (this.kinds[node] === NODE_TERNARY) {
      value = this.chooseBranch(node);
    } else if (isFirstEvaluation) {
      value = this.evaluateCalc(node);
    } else {
      value = this.reevaluateCalc(node, changedLeafPositions, previous);
    }
    this.values[node] = value;
    if (!isFirstEvaluation && !Object.is(value, previous)) {
      this.exprs.writeResult(node, value);
      this.changedNodes.push(node);
    }
  };

  // 계산 식을 처음 평가한다. 입력을 모두 요청해 그 값을 풀에 담고, trigger 수 길이의 leaf 목록을 잡아 풀이 채우게 한 뒤
  // 그 목록으로 leaf 간선을 건다.
  private evaluateCalc = (node: number): unknown => {
    this.requestInputs(node);
    const triggerNumberToLeafIndex: number[] = new Array(this.exprs.triggerCountOf(node)).fill(-1);
    const value = this.exprs.evaluate(node, triggerNumberToLeafIndex);
    this.setLeafEdges(node, triggerNumberToLeafIndex);
    return value;
  };

  // 계산 식을 다시 평가한다. 입력을 모두 요청해 값이 바뀐 입력 자리를 비트로 모으고, 풀이 다시 평가하며 읽은 leaf가
  // 달라진 자리(rereadLeaves)의 leaf 간선을 고친다.
  private reevaluateCalc = (node: number, changedLeafPositions: number, previous: unknown): unknown => {
    const changedInputPositions = this.requestInputs(node);
    // 입력을 요청하다 다른 노드를 평가하며 이 배열을 사용했을 수 있어, 입력을 요청한 뒤에 비운다. length 대입은 V8이
    // 런타임 함수로 처리해 비어 있어도 비용이 든다. READ_LEAF가 없는 식은 배열을 채우지 않아 대개 비어 있으므로 그때는
    // 건너뛴다.
    const rereadLeaves = this.rereadLeaves;
    if (rereadLeaves.length !== 0) {
      rereadLeaves.length = 0;
    }
    const value = this.exprs.reevaluate(node, changedLeafPositions, changedInputPositions, previous, rereadLeaves);
    for (let i = 0; i < rereadLeaves.length; i += 2) {
      this.setLeafEdge(node, rereadLeaves[i], rereadLeaves[i + 1]);
    }
    return value;
  };

  // 계산 식의 입력 노드를 모두 요청해(낡았으면 평가한다) 그 값을 입력 자리마다 풀에 담고(setInputValue), 값이 바뀐 입력
  // 자리를 비트로 돌려준다. 입력이 32개를 넘으면 자리 비트가 겹치지만 0인지는 맞다.
  private requestInputs = (node: number): number => {
    const inputEdges = this.incoming[EDGE_INPUT][node];
    if (inputEdges === undefined) {
      return 0;
    }
    let changedInputPositions = 0;
    for (let i = 0; i < inputEdges.length; i += 2) {
      const inputNode = inputEdges[i];
      const inputPosition = inputEdges[i + 1];
      this.request(inputNode);
      if (this.exprs.setInputValue(node, inputPosition, this.values[inputNode])) {
        changedInputPositions |= 1 << inputPosition;
      }
    }
    return changedInputPositions;
  };

  // 삼항을 평가한다. cond 값으로 갈래를 고르고 고른 갈래의 값을 돌려준다. 고르지 않은 갈래는 꺼내지 않아 평가하지 않는다.
  // leaf 간선은 [cond, 참 갈래, 거짓 갈래] 자리로 두고, 고르지 않은 갈래의 자리는 -1로 지운다.
  //   ok ? price * 2 : row.x 에서 ok가 true면 참 갈래만 꺼내고 leaf 간선 [ok의 leaf, -1, -1]
  private chooseBranch = (node: number): unknown => {
    // leaf 간선이 아직 없으면 처음 평가하는 것이다. 세 자리를 모두 비운 목록으로 시작한다.
    if (this.leafIncoming[node] === undefined) {
      this.setLeafEdges(node, [-1, -1, -1]);
    }
    const cond = this.operandValue(node, COND_POSITION);
    const chosenPosition = cond ? THEN_POSITION : ELSE_POSITION;
    const value = this.operandValue(node, chosenPosition);
    this.setLeafEdge(node, cond ? ELSE_POSITION : THEN_POSITION, -1);
    this.setActiveEdges(node, cond ? THEN_CHOSEN : ELSE_CHOSEN);
    return value;
  };

  // 삼항의 입력 자리 position의 값. 식인 피연산자는 입력 노드를 요청해 그 값을 읽는다. 상수와 잎은 풀에서 값을 꺼내고,
  // 잎이 읽는 leaf로 그 자리의 leaf 간선을 건다. 처음 고른 갈래라 입력 노드를 아직 연결하지 않았으면 먼저 연결하고,
  // 요청하다 throw하면 간선을 지워 반납한다(removeEdge) - 남겨 두면 평가하다 만 노드가 낡음 표시 없이 남아 다시 고를
  // 때 평가하지 않는다.
  private operandValue = (node: number, position: number): unknown => {
    // 자리에 leaf 간선이 있으면 store leaf를 읽는 잎이다. 잎이 읽는 leaf는 scope로 정해져 바뀌지 않아 간선을
    // 그대로 두고, 걸어 둔 leafIndex로 값만 읽는다. 식인 피연산자의 자리는 늘 -1이다.
    const leafIndex = (this.leafIncoming[node] as number[])[position];
    if (leafIndex >= 0) {
      return this.store.get(leafIndex);
    }
    let input = this.inputAt(node, position);
    if (input !== NO_INPUT) {
      this.request(input);
      return this.values[input];
    }
    // 간선도 연결한 입력 노드도 없으면 상수, store leaf가 아닌 잎, 처음 고른 갈래 중 하나다.
    if (!this.exprs.isExprOperand(node, position)) {
      this.setLeafEdge(node, position, this.exprs.operandLeafIndexOf(node, position));
      return this.exprs.operandValue(node, position);
    }
    input = this.linkInput(node, position);
    try {
      this.request(input);
    } catch (error) {
      this.removeEdge(input, node, EDGE_INPUT, position);
      throw error;
    }
    return this.values[input];
  };

  // node의 입력 자리 position에 연결한 입력 노드. 연결하지 않았으면 NO_INPUT이다. 입력은 셋 이하가 대부분이라 값
  // 입력 incoming을 훑는다.
  private inputAt = (node: number, position: number): number => {
    const incoming = this.incoming[EDGE_INPUT][node];
    if (incoming !== undefined) {
      for (let i = 0; i < incoming.length; i += 2) {
        if (incoming[i + 1] === position) {
          return incoming[i];
        }
      }
    }
    return NO_INPUT;
  };

  // incoming은 고르기 간선의 [조건 노드, then/else, ...]다. then은 조건 값이 truthy, else는 falsy일 때 맞는다.
  private someEdgeChooses = (incoming: readonly number[] | undefined): boolean => {
    if (incoming === undefined) {
      return false;
    }
    for (let i = 0; i < incoming.length; i += 2) {
      const startNode = incoming[i];
      if (this.request(startNode) && (incoming[i + 1] === LABEL_THEN) === !!this.values[startNode]) {
        return true;
      }
    }
    return false;
  };

  // incoming은 group 간선의 [행 수 노드, 행 번호 k, ...]다. k < 행 수일 때 맞는다.
  private someRowInCount = (incoming: readonly number[] | undefined): boolean => {
    if (incoming === undefined) {
      return false;
    }
    for (let i = 0; i < incoming.length; i += 2) {
      const startNode = incoming[i];
      if (this.request(startNode) && incoming[i + 1] < Number(this.values[startNode])) {
        return true;
      }
    }
    return false;
  };

  // 설정을 지워 들어오는 간선을 모두 활성으로 되돌린다. 노드 번호를 반납하기 전에 호출해, 번호를 재사용한 노드가 옛
  // 설정을 물려받지 않게 한다.
  resetActiveEdges = (node: number): void => {
    this.activeEdges[node] = ALL_EDGES_ACTIVE;
  };

  clear = (): void => {
    for (let kind = 0; kind < this.incoming.length; kind++) {
      this.incoming[kind].length = 0;
      this.outgoing[kind].length = 0;
    }
    this.stale.length = 0;
    this.activeEdges.length = 0;
    this.values.length = 0;
    this.leafIncoming.length = 0;
    this.leafOutgoing.length = 0;
    this.changedLeafPositions.length = 0;
    this.marked.length = 0;
    this.kinds.length = 0;
    this.conditionOf.length = 0;
    this.changedNodes.length = 0;
  };
}

const addToList = (lists: Array<number[] | undefined>, node: number, otherNode: number, label: number): void => {
  const list = lists[node];
  if (list === undefined) {
    lists[node] = [otherNode, label];
  } else {
    list.push(otherNode, label);
  }
};

// 목록에서 [otherNode, label]을 빼고, 목록이 비면 undefined로 되돌린다. 뒤에서부터 찾는다 - 개수 @for는 행을 꼬리부터
// 지우므로 지울 간선이 늘 목록 끝에 있어, 찾기와 splice가 바로 끝난다.
const removeFromList = (lists: Array<number[] | undefined>, node: number, otherNode: number, label: number): void => {
  const list = lists[node] as number[];
  for (let i = list.length - 2; i >= 0; i -= 2) {
    if (list[i] === otherNode && list[i + 1] === label) {
      list.splice(i, 2);
      if (list.length === 0) {
        lists[node] = undefined;
      }
      return;
    }
  }
};
