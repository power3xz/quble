// 식 인스턴스 의존 그래프 - 노드는 식 인스턴스 번호다. 간선 A -> B는 B를 평가하기 전에 A를 먼저 확정해야 한다는
// 뜻이다. 노드마다 간선 종류별로 incoming과 outgoing 목록을 두고, 목록에는 [상대 노드, label]을 나란히 담는다.
//
// label은 간선에 붙은 숫자이고 그 뜻은 간선 종류가 정한다. 고르기 간선과 묶음 간선의 label은 request가 시작점
// 노드의 값과 비교해, 끝점이 평가 대상인지 정한다.

import type { ExprInstancePool } from "./expr-layer.ts";

type TNodeExprs = Pick<ExprInstancePool, "evaluateNode" | "operandValue" | "writeResult" | "free">;

// 고르기 간선. 시작점은 @if의 조건 식이고 label은 LABEL_THEN이나 LABEL_ELSE다. `@if (c) { ${x} }`면
// `[c] --(then)--> [x]`이고, flush의 pull은 c의 값이 then과 맞을 때만 x를 평가한다.
export const EDGE_CHOOSE = 0;
// 값 입력 간선. label은 끝점 식에서 이 입력이 들어가는 입력 자리다.
export const EDGE_INPUT = 1;
// 묶음 간선. 시작점은 개수 @for의 행 수 식이고 label은 행 번호 k다. flush의 pull은 k < 행 수일 때만 끝점을 평가한다.
export const EDGE_GROUP = 2;
export type TEdgeKind = typeof EDGE_CHOOSE | typeof EDGE_INPUT | typeof EDGE_GROUP;

// 고르기 간선의 label. then은 조건이 truthy일 때, else는 falsy일 때 끝점을 평가한다.
export const LABEL_THEN = 0;
export const LABEL_ELSE = 1;

// 노드 종류. 그래프가 종류로 노드를 세는 방법을 고른다(recount).
//   - 계산 식: 식 층의 evaluateNode가 센다.
//   - 삼항: 그래프가 cond로 갈래를 고르고(chooseBranch), 피연산자 값만 식 층에서 꺼낸다(operandValue).
export const NODE_CALC = 0;
export const NODE_TERNARY = 1;
export type TNodeKind = typeof NODE_CALC | typeof NODE_TERNARY;

// 삼항의 입력 자리. 값 입력 간선의 label과 leaf 간선의 자리가 이 자리다.
export const COND_POSITION = 0;
export const THEN_POSITION = 1;
export const ELSE_POSITION = 2;
// 삼항이 고른 갈래에 따라 설정하는 활성 간선. cond는 늘 활성이다.
const THEN_CHOSEN = (1 << COND_POSITION) | (1 << THEN_POSITION);
const ELSE_CHOSEN = (1 << COND_POSITION) | (1 << ELSE_POSITION);

// 들어오는 값 입력 간선이 모두 활성이다. 비트가 모두 켜진 값이다. 바깥에 내놓지 않는다 - "모두 활성"은 이 값과 노드의
// 입력 자리를 모두 켠 비트(입력 자리 0, 1이면 0b11) 두 가지로 나타날 수 있어, 값을 비교하면 틀린다. 판정은 isEdgeActive로만
// 한다.
const ALL_EDGES_ACTIVE = -1;

// 노드 평가가 입력 값을 꺼내는 통로. 그래프가 구현한다. 노드 평가는 필요한 자리만 꺼내므로, 꺼내지 않은 자리의
// 시작점은 세지 않는다(삼항이 고르지 않은 갈래).
export interface TInputReader {
  // node의 입력 자리 position으로 들어오는 값 입력 간선의 시작점을 요청해(평가 대상이고 낡았으면 센다) 그 값을
  // 돌려준다. 그 자리에 간선이 없으면 undefined다.
  inputValueAt(node: number, position: number): unknown;
}

export class RuntimeGraph implements TInputReader {
  // incoming[kind][node]은 [시작점, label, 시작점, label, ...], outgoing[kind][node]은 [끝점, label, 끝점, label, ...]이다.
  // 간선이 없는 노드는 undefined다.
  //   0 -> 1 (label 7), 2 -> 1 (label 8)이면 incoming[kind][1] = [0, 7, 2, 8], outgoing[kind][0] = [1, 7]
  private incoming: Array<Array<number[] | undefined>> = [[], [], []];
  private outgoing: Array<Array<number[] | undefined>> = [[], [], []];
  // 노드 번호로 인덱싱한다. 한 번도 표시하지 않은 노드는 undefined다.
  private stale: boolean[] = [];
  // 노드 번호로 인덱싱한다. 설정하지 않은 노드는 undefined다.
  private activeEdges: number[] = [];
  // 노드 번호로 인덱싱한다. 한 번도 설정하지 않은 노드는 undefined다.
  private values: unknown[] = [];
  // 노드 번호로 인덱싱한다. 노드의 값을 그래프 밖으로 꺼내 쓰는 쪽(observer) 수다. 지금 observer는 식 인스턴스를 든
  // 가지(DOM)다. 한 번도 더하지 않은 노드는 undefined다.
  private observerCounts: number[] = [];
  // leaf 간선. 시작점은 그래프 노드가 아니라 store의 leafIndex다. leafIncoming[node]은 자리 순서의 leafIndex이고 -1인
  // 자리는 간선이 없다. 한 번도 설정하지 않은 노드는 undefined다. leafOutgoing[leafIndex]은 그 leaf를 읽는 노드다 -
  // 읽는 노드가 하나뿐인 leaf가 대부분이라 하나면 번호 그대로, 둘째가 들어오면 Set으로 바꾼다. 한 노드가 같은 leaf를
  // 여러 자리에서 읽어도 한 번만 든다.
  //   (a + b) * a 에서 trigger 자리가 [a, b, a]면 leafIncoming[node] = [a, b, a], leafOutgoing[a] = node
  private leafIncoming: Array<number[] | undefined> = [];
  private leafOutgoing: Array<number | Set<number> | undefined> = [];
  // 노드 번호로 인덱싱한다. 마지막으로 센 뒤 leaf가 바뀐 leaf 간선 자리의 비트다. 자리 n의 leaf가 바뀌면 n번 비트를
  // 켠다(markLeafChanged). 셀 때 꺼내 0으로 지우고 노드 평가에 넘긴다. 평가 대상이 아니라 세지 않은 노드는 비트가
  // 다음에 셀 때까지 남는다. 한 번도 켜지 않은 노드는 undefined다.
  private changedLeafPositions: number[] = [];
  // markLeafChanged가 낡음 표시를 켠 노드. recountMarked가 세고 비운다. 배열을 만들지 않고 비우며 재사용한다.
  private marked: number[] = [];
  // 노드 번호로 인덱싱한다. 노드 종류(NODE_CALC, NODE_TERNARY)다. addNode가 기록한다.
  private kinds: TNodeKind[] = [];
  // 노드가 가리키는 식 인스턴스. 그래프는 낡은 노드를 다시 셀 때 계산 식이면 evaluateNode를, 삼항이면 operandValue를
  // 호출하고, 값이 바뀌었으면 writeResult를 호출한다. 노드를 반납할 때 free를 호출한다.
  private exprs: TNodeExprs;

  constructor(exprs: TNodeExprs) {
    this.exprs = exprs;
  }

  // 노드 종류를 기록하고 낡음 표시를 켠다. 처음 요청할 때 센다.
  addNode = (node: number, kind: TNodeKind): void => {
    this.kinds[node] = kind;
    this.stale[node] = true;
  };

  addEdge = (startNode: number, endNode: number, kind: TEdgeKind, label: number): void => {
    addToList(this.outgoing[kind], startNode, endNode, label);
    addToList(this.incoming[kind], endNode, startNode, label);
  };

  // 양 끝, 종류, label이 같은 간선 하나를 지운다. 값 입력 간선이면 시작점을 읽는 쪽이 하나 줄었으므로 시작점을
  // freeIfUnheld로 반납한다.
  removeEdge = (startNode: number, endNode: number, kind: TEdgeKind, label: number): void => {
    removeFromList(this.incoming[kind], endNode, startNode, label);
    removeFromList(this.outgoing[kind], startNode, endNode, label);
    if (kind === EDGE_INPUT) {
      this.freeIfUnheld(startNode);
    }
  };

  // leaf 간선이 아직 없는 node에 자리 순서의 leafIndex 목록으로 간선을 건다. 목록은 복사하지 않고 그래프가 가진다.
  setLeafEdges = (node: number, leaves: number[]): void => {
    this.leafIncoming[node] = leaves;
    for (const leafIndex of leaves) {
      if (leafIndex >= 0) {
        this.addLeafReader(leafIndex, node);
      }
    }
  };

  // node의 자리 position의 leaf를 leafIndex로 바꾼다. 목록 끝 다음 자리면 더하고, -1이면 지운다. 옛 leaf는 node의 다른
  // 자리도 읽지 않을 때만 읽는 노드에서 뺀다.
  //   rows[pivot].price 에서 pivot이 0 -> 1이면 그 trigger 자리의 leaf가 40에서 43이 되어 40에서 빼고 43에 더한다.
  setLeafEdge = (node: number, position: number, leafIndex: number): void => {
    const leaves = this.leafIncoming[node] as number[];
    const previous = position < leaves.length ? leaves[position] : -1;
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
  // 입력 노드의 새 값은 아직 몰라 위로는 비트를 켜지 않는다 - 셀 때 입력 값을 비교한다.
  //
  // 비트가 0이 아니던 노드는 이미 marked에 있거나, 앞선 flush에서 평가 대상이 아니라 세지 않고 쉬는 노드다. 둘 다
  // 다시 넣지 않는다 - 쉬는 노드는 다시 붙을 때 센다. 낡음 표시만 켜져 있던 노드는 비트가 0이라 다시 든다. 셀 때
  // 표시를 지우므로 두 번 세지 않는다.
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

  // marked의 노드를 요청해 평가 대상이면 센다. 세고 나면 marked를 비운다. 노드 평가가 throw해도 나머지를 모두 센 뒤
  // 첫 예외를 다시 throw한다 - 이미 바뀐 leaf를 읽는 노드를 세다 말면 화면이 값을 따라오지 못한다.
  //
  // observer가 없는 노드(입력으로만 읽힘)는 요청하지 않는다. 그 값을 읽는 노드가 셀 때 요청하고, 삼항이 고르지 않은
  // 갈래면 세지 않는다. 앞선 요청이 재귀로 이미 센 노드는 낡음 표시가 지워져 다시 세지 않는다.
  recountMarked = (): void => {
    const { marked } = this;
    let failed = false;
    let firstError: unknown;
    for (const node of marked) {
      if (this.observerCountOf(node) === 0) {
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

  // 노드의 값이 낡아 다시 세야 하는가. 노드 번호를 반납하기 전에 clearStale로 지워, 번호를 재사용한 노드가 옛 표시를
  // 물려받지 않게 한다.
  isStale = (node: number): boolean => this.stale[node] === true;

  markStale = (node: number): void => {
    this.stale[node] = true;
  };

  clearStale = (node: number): void => {
    this.stale[node] = false;
  };

  // 노드의 값. 노드(식 인스턴스)가 마지막으로 센 값이다. 노드 번호를 반납하기 전에 setValue(node, undefined)로 지워,
  // 번호를 재사용한 노드가 옛 값을 물려받지 않고 반납한 값을 붙들지도 않게 한다.
  valueOf = (node: number): unknown => this.values[node];

  setValue = (node: number, value: unknown): void => {
    this.values[node] = value;
  };

  // observer가 노드를 볼 때 하나 더하고 놓을 때 하나 뺀다. 노드 번호를 반납할 때는 observer가 모두 놓아 0이라, 번호를
  // 재사용한 노드가 옛 수를 물려받지 않는다.
  addObserver = (node: number): void => {
    this.observerCounts[node] = this.observerCountOf(node) + 1;
  };

  // 하나 빼고, 값 입력으로 읽는 노드도 없으면 반납한다(freeIfUnheld).
  removeObserver = (node: number): void => {
    this.observerCounts[node]--;
    this.freeIfUnheld(node);
  };

  observerCountOf = (node: number): number => this.observerCounts[node] ?? 0;

  // observer도 값 입력으로 읽는 노드도 없으면 노드를 반납한다. 낡음 표시, 바뀐 leaf 자리 비트, 활성 간선, 노드 값,
  // leaf 간선을 지우고 식 인스턴스를 반납한 뒤(free), 들어오는 값 입력 간선을 놓는다. 그 시작점도 읽는 쪽이 없으면 removeEdge가 함께 반납한다. 입력을
  // 연결하던 중 throw한 노드도 그때까지 건 간선이 있어 여기서 놓인다.
  //
  // 쉬는 동안 낡음 표시가 남은 채 반납될 수 있고, 삼항은 활성 간선을 좁혀 두었다. 번호를 재사용한 새 노드가 물려받지
  // 않게 둘 다 되돌린다. 노드 값도 지워 반납한 값을 붙들지 않는다.
  freeIfUnheld = (node: number): void => {
    if (this.observerCountOf(node) > 0 || this.outgoing[EDGE_INPUT][node] !== undefined) {
      return;
    }
    this.clearStale(node);
    this.changedLeafPositions[node] = 0;
    this.resetActiveEdges(node);
    this.setValue(node, undefined);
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

  // 노드가 평가 대상이면 true를 돌려준다. 들어오는 고르기 간선이나 묶음 간선이 있으면 시작점을 먼저 요청하고,
  // 시작점이 평가 대상이면서 그 값이 label과 맞는 간선이 하나라도 있어야 평가 대상이다. 평가 대상이고 낡았으면
  // 다시 센다(recount). 평가 대상이 아니면 낡음 표시를 그대로 둔다 - 나중에 조건이 맞을 때 그 표시로 센다.
  //
  // 시작점이 평가 대상인지까지 보는 이유는 겹친 @if다. `[c1] --(then)--> [c2] --(then)--> [x]`에서 c1이 false면 c2는
  // 세지 않아 노드 값이 낡았다. 그 낡은 값이 then과 맞아도 x를 세면 안 된다.
  //
  // @if 가지나 개수 @for의 행 가지는 노드의 observer가 될 때 간선 하나를 함께 건다. 두 종류의 간선 수를 합해
  // observer 수보다 작으면 조건 없이 보는 observer가 있다는 뜻이라 간선을 보지 않고 평가 대상이다.
  request = (node: number): boolean => {
    const chooseIncoming = this.incoming[EDGE_CHOOSE][node];
    const groupIncoming = this.incoming[EDGE_GROUP][node];
    const edgeCount = ((chooseIncoming?.length ?? 0) + (groupIncoming?.length ?? 0)) / 2;
    if (
      edgeCount > 0 &&
      edgeCount === this.observerCountOf(node) &&
      !this.someEdgeChooses(chooseIncoming) &&
      !this.someRowInCount(groupIncoming)
    ) {
      return false;
    }
    if (this.isStale(node)) {
      this.recount(node);
    }
    return true;
  };

  // 낡음 표시와 바뀐 leaf 자리 비트를 지우고 노드를 평가해 값을 기록한다. 평가 전에 지워, 평가가 throw해도 다음
  // flush로 남지 않는다.
  //
  // 값이 바뀌었으면 writeResult를 호출한다. NaN이 그대로면 바뀌지 않은 것이다 - !==로 비교하면 NaN끼리도 달라 셀
  // 때마다 쓰고 통지한다.
  private recount = (node: number): void => {
    const changedLeafPositions = this.changedLeafPositionsOf(node);
    const previous = this.values[node];
    this.stale[node] = false;
    this.changedLeafPositions[node] = 0;
    const value =
      this.kinds[node] === NODE_TERNARY
        ? this.chooseBranch(node)
        : this.exprs.evaluateNode(node, changedLeafPositions, this);
    this.values[node] = value;
    if (!Object.is(value, previous)) {
      this.exprs.writeResult(node, value);
    }
  };

  // 삼항을 센다. cond 값으로 갈래를 고르고 고른 갈래의 값을 돌려준다. 고르지 않은 갈래는 꺼내지 않아 세지 않는다.
  // leaf 간선은 [cond, 참 갈래, 거짓 갈래] 자리로 두고, 고르지 않은 갈래의 자리는 -1로 지운다. 잎인 피연산자의 leaf
  // 간선은 operandValue가 건다.
  //   ok ? price * 2 : row.x 에서 ok가 true면 참 갈래만 꺼내고 leaf 간선 [ok의 leaf, -1, -1]
  private chooseBranch = (node: number): unknown => {
    if (this.leafIncoming[node] === undefined) {
      this.setLeafEdges(node, [-1, -1, -1]);
    }
    const cond = this.exprs.operandValue(node, COND_POSITION, this);
    const chosenPosition = cond ? THEN_POSITION : ELSE_POSITION;
    const value = this.exprs.operandValue(node, chosenPosition, this);
    this.setLeafEdge(node, cond ? ELSE_POSITION : THEN_POSITION, -1);
    this.setActiveEdges(node, cond ? THEN_CHOSEN : ELSE_CHOSEN);
    return value;
  };

  // 입력은 셋 이하가 대부분이라 값 입력 incoming을 훑어 자리를 찾는다.
  inputValueAt = (node: number, position: number): unknown => {
    const incoming = this.incoming[EDGE_INPUT][node];
    if (incoming === undefined) {
      return undefined;
    }
    for (let i = 0; i < incoming.length; i += 2) {
      if (incoming[i + 1] === position) {
        this.request(incoming[i]);
        return this.values[incoming[i]];
      }
    }
    return undefined;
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

  // incoming은 묶음 간선의 [행 수 노드, 행 번호 k, ...]다. k < 행 수일 때 맞는다.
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
    this.observerCounts.length = 0;
    this.leafIncoming.length = 0;
    this.leafOutgoing.length = 0;
    this.changedLeafPositions.length = 0;
    this.marked.length = 0;
    this.kinds.length = 0;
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
