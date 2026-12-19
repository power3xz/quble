import type { Pool } from "./pool-allocator.ts";
import {
  EDGE_CHOOSE,
  EDGE_GROUP,
  EDGE_OBSERVE,
  EDGE_OWN,
  LABEL_ELSE,
  LABEL_THEN,
  type RuntimeGraph,
} from "./runtime-graph.ts";
import type { TScopeParentPool } from "./scope-uid.ts";

// 블록 - 노드가 붙었다/떼였다 하는 단위. 블록은 런타임 그래프의 블록 노드이고, 블록 풀의 자리 번호가 곧 블록 노드
// 번호다. 그래프는 블록끼리의 소유 트리(own 간선), 블록을 고르는 조건(고르기, group 간선), 블록이 observe하는 식
// 노드(observer 간선)를 들고, 이 파일은 그래프가 모르는 DOM 쪽 - 노드, 앵커, 통지 구독 - 을 블록 풀에 든다.
//
//   가지 블록 --own--> @if 블록 --own--> [then 가지 블록, else 가지 블록]  (shownIndex 하나만 attach)
//   가지 블록 --own--> @for 블록 --own--> [회차 0 가지 블록, 회차 1 가지 블록, ...]  (전부 attach, 꼬리 grow/truncate)
//
// 자식 목록은 부모 블록 노드의 own 간선 outgoing이고 그 순서가 DOM에 붙이는 순서다.
//
// 왜 lazy build: @if 비활성 가지는 안 보이니 구독 0이어야 한다(안 보이는 노드는 set에 반응 안 함).
// 그래서 비활성 가지는 최초 인스턴스화 때 build하지 않고, 처음 활성화될 때 1회 build한다(built).
// @for 회차는 늘 활성이라 즉시 build한다.
//
// 왜 자식 블록까지 재귀로 떼고/붙이나: anchor가 주석 노드라 자식을 못 가져 DOM이 평평하다 -
// 자식 블록이 swap되면 그 노드는 자식 anchor의 형제로 붙어, 부모 가지 nodes만 떼면 잔류한다.
// 그래서 detach/attach가 자식 블록까지 따라 내려간다(직속 구독은 teardown/restoreBranchSubs가,
// 트리 순회는 detachBlock/attachBlock이 전담).
//
// 떼고 붙일 때 풀고 거는 것은 가지의 통지 구독뿐이다. 식 노드의 leaf 간선은 처음 평가할 때 걸고 반납할 때
// 지우므로, 쉬는 가지의 식 노드도 바뀐 leaf 자리 비트를 그래프에 모은다(runtime-graph.ts markLeafChanged).

// leaf-store.ts가 export하는 LeafStoreSubject와 동일 계약을 여기서 다시 정의한다(순환 import
// 회피). leafIndex가 유일한 접근 축 - path/leafOf는 진입점 plant로 없어졌다.
type Store = {
  get: (leafIndex: number) => unknown;
  set: (leafIndex: number, value: unknown) => void;
  free: (start: number, size: number) => void;
  subscribe: (leafIndex: number, fn: (v: unknown, leafIndex: number) => void) => void;
  unsubscribe: (leafIndex: number, fn: (v: unknown, leafIndex: number) => void) => void;
};

// 런타임 그래프 중 블록이 호출하는 부분. 블록 노드와 간선을 더하고 지우고, 자식 목록과 observe하는 식 노드를 읽고,
// 가지가 다시 붙을 때 식 노드를 요청한다.
type TBlockGraph = Pick<RuntimeGraph, "request" | "addEdge" | "removeBlockNode" | "outgoingOf" | "swapOutgoingOrder">;

// 블록 종류. 가지는 노드와 구독을 담고, @if와 @for는 앵커 뒤에 자식 가지를 붙인다.
const BLOCK_BRANCH = 0;
const BLOCK_IF = 1;
const BLOCK_FOR = 2;
type TBlockKind = typeof BLOCK_BRANCH | typeof BLOCK_IF | typeof BLOCK_FOR;

export type TBlock = {
  kind: TBlockKind;
  // 가지 블록만 사용한다.
  nodes: ChildNode[];
  leafIndices: number[];
  // updateFns[i]는 leafIndices[i]를 구독하는 통지 구독이다. 변수 leaf와 식의 결과 leaf가 든다.
  updateFns: Array<(v: unknown, leafIndex: number) => void>;
  // 이 가지가 연 scope의 scopeUid. @for 회차 가지는 그 회차의 scopeUid, 그리고 가지 안에서 그린 자식 컴포넌트들의
  // scopeUid다(자식 컴포넌트는 가지를 따로 만들지 않는다). 가지를 반납할 때 함께 반납한다. 연 scope가 없는 가지는
  // null이라 배열을 잡지 않는다.
  scopeUids: number[] | null;
  built: boolean;
  // 한 번이라도 DOM에 붙었나. 처음 붙을 때는 build가 방금 현재 값으로 노드를 채웠으므로 놓친 값을
  // 따라잡지 않는다(restoreBranchSubs).
  everAttached: boolean;
  // 가지 블록만 사용한다. 지금 DOM에 붙어 있나. attachBranch가 켜고 detachBlock이 끈다. lazy 컴포넌트 자리가 청크
  // 도착 때 바로 그릴지 정하는 데 쓴다(vm.ts openLazyRender).
  attached: boolean;
  lazyBuild: (() => void) | null;
  // @if와 @for 블록만 사용한다. 자식 가지를 이 주석 노드 뒤에 붙인다. 가지 블록은 null이다.
  anchor: Comment | null;
  // @if 블록만 사용한다. 보이는 가지가 자식 목록의 몇 번째인가(THEN_INDEX, ELSE_INDEX). 아직 정하지 않았으면 -1이다.
  shownIndex: number;
};

// 고르기 간선이나 group 간선의 시작점(조건 식 노드, 행 수 식 노드)이 없다는 뜻. 식 노드 번호는 0 이상이라 겹치지 않는다.
// 조건이 식이 아닌 @if(IF)와 본문에 식이 없는 개수 @for(FOR_COUNT_VAR)다(BYTECODE.md #5.2).
export const NO_EDGE_START = -1;

// 부모 블록 노드가 없다는 뜻. root 블록 노드만 그렇다.
export const NO_PARENT_BLOCK_NODE = -1;

export const THEN_INDEX = 0;
export const ELSE_INDEX = 1;

// 블록 노드의 자식 블록 노드 수. own 간선 outgoing은 [자식, 0, 자식, 0, ...]이다.
export const childCountOf = (graph: TBlockGraph, blockNode: number): number =>
  (graph.outgoingOf(blockNode, EDGE_OWN)?.length ?? 0) / 2;

// 블록 노드의 i번째 자식 블록 노드.
export const childAt = (graph: TBlockGraph, blockNode: number, i: number): number =>
  (graph.outgoingOf(blockNode, EDGE_OWN) as readonly number[])[2 * i];

// 블록 풀에 빈 블록을 alloc하고 그 블록 노드 번호를 돌려준다. 부모가 있으면 부모에서 own 간선을 건다 - 부모의 자식
// 목록 끝에 붙는다. 앵커가 있으면 블록 노드 번호로 이름을 붙인다. SSR 렌더러도 처음 그릴 때 같은 번호를 낸다.
const appendBlock = (
  blockPool: Pool<TBlock>,
  graph: TBlockGraph,
  kind: TBlockKind,
  parentBlockNode: number,
  anchor: Comment | null,
): number => {
  const blockNode = blockPool.alloc({
    kind,
    nodes: [],
    leafIndices: [],
    updateFns: [],
    scopeUids: null,
    built: false,
    everAttached: false,
    attached: false,
    lazyBuild: null, // runtime.ts가 비활성 가지에 심는다. 첫 활성화 때 1회 호출.
    anchor,
    shownIndex: -1,
  });
  if (parentBlockNode !== NO_PARENT_BLOCK_NODE) {
    graph.addEdge(parentBlockNode, blockNode, EDGE_OWN, 0);
  }
  if (anchor !== null) {
    anchor.data = `qb:block#${blockNode}`;
  }
  return blockNode;
};

// 가지가 연 scope의 scopeUid를 가지의 목록에 더한다. 목록은 처음 더할 때 만든다.
export const addScopeUidToBranch = (branch: TBlock, scopeUid: number): void => {
  branch.scopeUids ??= [];
  branch.scopeUids.push(scopeUid);
};

// 한 가지의 직속 통지 구독만 끊는다(잎 작업). 자식 블록 재귀는 detachBlock이 전담.
const teardownBranchSubs = (store: Store, branch: TBlock): void => {
  const { leafIndices, updateFns } = branch;
  for (let i = 0; i < leafIndices.length; i++) {
    store.unsubscribe(leafIndices[i], updateFns[i]);
  }
};

// 한 가지의 직속 구독만 복원(현재값 갱신 + 재구독)한다(잎 작업). 자식 재귀는 attachBranch 전담.
//
// 현재값 갱신은 다시 붙을 때만 한다. `@if (show) { p() { ${count} } }`에서 show가 꺼진 동안 count가
// 1 -> 5로 바뀌면 떼어 둔 <p>에는 1이 남아 있어, 다시 붙일 때 구독 함수를 5로 불러 고친다. 처음
// 붙을 때는 build가 방금 현재 값으로 채웠으니 부르지 않는다 - 부르면 같은 값을 두 번 쓴다.
//
// 통지 구독을 걸고 놓친 값을 따라잡은 뒤에 가지 블록 노드가 observe하는 식 노드를 요청한다(graph.request). 쉬는 동안
// 입력이 바뀌어 낡은 식 노드만 평가한다. 평가할지는 가지가 아니라 식 노드의 낡음 표시가 정한다 - 공유한 식 노드는
// 처음 붙는 가지에도 낡은 값을 줄 수 있다. 다시 평가한 값이 바뀌면 그래프가 결과 leaf에 기록하고, 통지는 attach를
// 호출한 VM이 attach가 끝난 뒤에 한다. `${rows[cursor].title}`에서 꺼진 동안 cursor가 바뀌었으면 평가하는 동안
// READ_LEAF가 읽는 leafIndex가 바뀌어 그래프가 leaf 간선을 고친다.
const restoreBranchSubs = (store: Store, graph: TBlockGraph, branchBlockNode: number, branch: TBlock): void => {
  const { leafIndices, updateFns } = branch;
  for (let i = 0; i < leafIndices.length; i++) {
    store.subscribe(leafIndices[i], updateFns[i]);
  }
  if (!branch.everAttached) {
    // build 중 push로 커진 배열은 V8이 늘어날 몫까지 잡아 둔다. 용량이 모자라면 원소 n + n/2 + 16개
    // 분으로 늘린다(n은 필요한 길이). 다 채운 뒤라 길이만큼의 사본으로 바꾼다.
    //   [] 에 1개째 push   용량 1 + 0 + 16  = 17
    //   18개째 push        용량 18 + 9 + 16 = 43 (길이 18)
    //   slice()            용량 18
    // https://chromium.googlesource.com/v8/v8/+/4b215c76384844d8ec20114bf116ced0088047b3/src/objects/js-objects.h#687
    branch.leafIndices = leafIndices.slice();
    branch.updateFns = updateFns.slice();
  }
  if (branch.everAttached) {
    const leaves = [...leafIndices];
    const fns = [...updateFns];
    for (let i = 0; i < leaves.length; i++) {
      fns[i](store.get(leaves[i]), leaves[i]); // 비활성 동안 놓친 값 따라잡기
    }
  }
  // observer 간선 outgoing은 [식 노드, 0, 식 노드, 0, ...]이다.
  const observed = graph.outgoingOf(branchBlockNode, EDGE_OBSERVE);
  if (observed !== undefined) {
    for (let i = 0; i < observed.length; i += 2) {
      graph.request(observed[i]);
    }
  }
  branch.everAttached = true;
};

// 블록을 떼어낸다. 가지는 자기 노드를 떼고 구독을 끊은 뒤 자식 블록을, @if는 보이는 가지를, @for는 회차 전부를
// 뗀다. anchor가 평평한 형제라 자식 swap 노드가 잔류하므로 자식 블록까지 재귀로 뗀다.
export const detachBlock = (store: Store, graph: TBlockGraph, blockPool: Pool<TBlock>, blockNode: number): void => {
  const block = blockPool.entries[blockNode];
  if (block.kind === BLOCK_IF) {
    detachBlock(store, graph, blockPool, childAt(graph, blockNode, block.shownIndex));
    return;
  }
  if (block.kind === BLOCK_BRANCH) {
    for (const node of block.nodes) {
      node.remove();
    }
    teardownBranchSubs(store, block);
    block.attached = false;
  }
  const children = graph.outgoingOf(blockNode, EDGE_OWN);
  if (children !== undefined) {
    for (let i = 0; i < children.length; i += 2) {
      detachBlock(store, graph, blockPool, children[i]);
    }
  }
};

// 가지 하나를 after 뒤에 붙이고 실제로 삽입한 마지막 DOM 노드를 돌려준다. 부모 노드를 먼저 붙여야
// (자식 anchor가 그 안에 들어가) 자식 노드가 위치를 가지므로, 부모 부착 후 자식 블록까지 재귀로
// 붙인다. 끝 노드가 필요한 이유: branch.nodes가 자식 블록 anchor로 끝나면 실제 끝은 그 anchor가
// 아니라 자식이 anchor 뒤에 붙인 노드다 - 이걸 모르고 @for 다음 회차를 anchor 뒤에 넣으면 자식
// 컨텐츠 앞에 끼어들어 역순이 된다(회차 안 @if 버그).
const attachBranch = (
  store: Store,
  graph: TBlockGraph,
  blockPool: Pool<TBlock>,
  after: ChildNode,
  branchBlockNode: number,
): ChildNode => {
  const branch = blockPool.entries[branchBlockNode];
  // lazy 컴포넌트 자리는 부모가 떼어진 동안 청크가 도착하면 then 가지를 만들지 않고 shownIndex만 바꿔 둔다
  // (vm.ts openLazyRender). 다시 붙는 지금 만든다. @for 회차 가지는 lazyBuild 없이 바로 만들어져 built를 안 켠다.
  if (!branch.built && branch.lazyBuild !== null) {
    (branch.lazyBuild as () => void)();
    branch.built = true;
  }
  branch.attached = true;
  // resume이 낸 노드는 SSR이 이미 앵커 뒤에 놓았다. 다시 삽입하면 DOM에서 떼었다 붙이는 비용만 든다.
  if (branch.nodes.length === 0 || after.nextSibling !== branch.nodes[0]) {
    after.after(...branch.nodes);
  }
  restoreBranchSubs(store, graph, branchBlockNode, branch);
  // branch.nodes 마지막 노드(없으면 after 자신)가 이 가지의 끝 - 단 그게 자식 블록 anchor면
  // 그 자식이 붙인 노드가 진짜 끝이다.
  let last: ChildNode = branch.nodes.length ? (branch.nodes[branch.nodes.length - 1] as ChildNode) : after;
  const children = graph.outgoingOf(branchBlockNode, EDGE_OWN);
  if (children !== undefined) {
    for (let i = 0; i < children.length; i += 2) {
      const childLast = attachBlock(store, graph, blockPool, children[i]);
      if (blockPool.entries[children[i]].anchor === last) {
        last = childLast; // 마지막 노드가 이 자식 anchor였으면 자식 끝으로 확장
      }
    }
  }
  return last;
};

// @if나 @for 블록을 자기 anchor 뒤에 붙이고 실제로 삽입한 마지막 DOM 노드를 돌려준다. @if는 보이는 가지를,
// @for는 회차 전부를 붙인다. 최초 인스턴스화의 부착도 이 함수로 한다(runtime.ts가 build로 트리만 만든 뒤 root
// 블록부터 호출). root도 anchor를 가진 @if 블록이라 자식과 균일 처리된다.
//
// @for의 각 회차는 직전 회차가 실제로 삽입한 마지막 노드 뒤에 이어 붙인다(전부 anchor 바로 뒤에 넣으면 나중
// 회차가 앞서 들어가 역순이 된다). 첫 회차는 anchor 뒤.
export const attachBlock = (
  store: Store,
  graph: TBlockGraph,
  blockPool: Pool<TBlock>,
  blockNode: number,
): ChildNode => {
  const block = blockPool.entries[blockNode];
  const anchor = block.anchor as Comment;
  if (block.kind === BLOCK_IF) {
    return attachBranch(store, graph, blockPool, anchor, childAt(graph, blockNode, block.shownIndex));
  }
  let after: ChildNode = anchor;
  const children = graph.outgoingOf(blockNode, EDGE_OWN);
  if (children !== undefined) {
    for (let i = 0; i < children.length; i += 2) {
      after = attachBranch(store, graph, blockPool, after, children[i]);
    }
  }
  return after;
};

// @if나 @for 블록이 DOM에 남긴 끝 노드를 든 가지 블록 노드. @if는 보이는 가지, @for는 마지막 회차다. @for 회차가
// 0개면 undefined다 - 이때 끝은 블록의 anchor다.
const tailBranchOf = (graph: TBlockGraph, block: TBlock, blockNode: number): number | undefined => {
  if (block.kind === BLOCK_IF) {
    return childAt(graph, blockNode, block.shownIndex);
  }
  const count = childCountOf(graph, blockNode);
  return count > 0 ? childAt(graph, blockNode, count - 1) : undefined;
};

// 이미 붙어 있는 가지가 DOM에 남긴 실제 마지막 노드를 구한다(자식 블록 끝까지). attachBranch가 돌려주는 것과
// 대칭 - branch.nodes 마지막이 자식 블록 anchor면 그 자식 컨텐츠가 진짜 끝이다. @for grow가 직전 회차의 끝을
// 기준점으로 삼을 때 쓴다(반환값을 저장 안 해둔 회차라 재계산).
const branchTailNode = (
  graph: TBlockGraph,
  blockPool: Pool<TBlock>,
  branchBlockNode: number,
  fallback: ChildNode,
): ChildNode => {
  const branch = blockPool.entries[branchBlockNode];
  if (!branch.nodes.length) {
    return fallback;
  }
  let last = branch.nodes[branch.nodes.length - 1] as ChildNode;
  const children = graph.outgoingOf(branchBlockNode, EDGE_OWN);
  if (children !== undefined) {
    for (let i = 0; i < children.length; i += 2) {
      const child = blockPool.entries[children[i]];
      if (child.anchor === last) {
        const tailBranchBlockNode = tailBranchOf(graph, child, children[i]);
        if (tailBranchBlockNode !== undefined) {
          last = branchTailNode(graph, blockPool, tailBranchBlockNode, child.anchor);
        }
      }
    }
  }
  return last;
};

// ── @if: then/else 둘 중 shownIndex 하나만 보인다 ──────────────────────────────

// @if 블록과 빈 then/else 가지 블록을 만들고 @if 블록 노드를 돌려준다. 부모 가지 블록 노드에서 own 간선을 건다(root는
// NO_PARENT_BLOCK_NODE). 조건 식 노드(condNode)가 있으면 then/else 가지 블록 노드로 고르기 간선을 건다. anchor를
// DOM 트리 어디에 붙일지는 호출자 몫(IF는 nodeTop, 루트는 fragment). anchor는 resume이 SSR DOM의 앵커를 넘길 때만
// 받는다. 안 받으면 새로 만든다.
export const appendIfBlock = (
  blockPool: Pool<TBlock>,
  graph: TBlockGraph,
  parentBlockNode: number,
  condNode: number,
  anchor: Comment = document.createComment(""),
): number => {
  const ifBlockNode = appendBlock(blockPool, graph, BLOCK_IF, parentBlockNode, anchor);
  const thenBlockNode = appendBlock(blockPool, graph, BLOCK_BRANCH, ifBlockNode, null);
  const elseBlockNode = appendBlock(blockPool, graph, BLOCK_BRANCH, ifBlockNode, null);
  if (condNode !== NO_EDGE_START) {
    graph.addEdge(condNode, thenBlockNode, EDGE_CHOOSE, LABEL_THEN);
    graph.addEdge(condNode, elseBlockNode, EDGE_CHOOSE, LABEL_ELSE);
  }
  return ifBlockNode;
};

// @if 블록에서 지정 가지를 활성화한다. 현재 가지는 끄고(노드/구독 자식까지 재귀 detach),
// 다음 가지를 켠다(노드/구독 자식까지 재귀 attach). 이미 그 가지면 무동작.
// shownIndex: @if 블록의 자식 목록 안의 자리(THEN=0/ELSE=1)이지 블록 노드 번호가 아니다.
export const activateIf = (
  store: Store,
  graph: TBlockGraph,
  blockPool: Pool<TBlock>,
  ifBlockNode: number,
  shownIndex: number,
): void => {
  const ifBlock = blockPool.entries[ifBlockNode];
  if (shownIndex === ifBlock.shownIndex) {
    return;
  }
  if (ifBlock.shownIndex !== -1) {
    detachBlock(store, graph, blockPool, ifBlockNode); // 이전 shownIndex 기준으로 끈다
  }
  const nextBranch = blockPool.entries[childAt(graph, ifBlockNode, shownIndex)];
  if (!nextBranch.built) {
    // 생애 첫 활성화 - 지금(런타임) 처음 build해 nodes/구독을 채운다. 이후엔 detach/attach만.
    (nextBranch.lazyBuild as () => void)();
    nextBranch.built = true;
    // 방금 build하며 구독은 현재 가지에 모인 채다(즉시 구독 안 함, attachBlock이 켠다).
  }
  ifBlock.shownIndex = shownIndex; // attachBlock이 shownIndex로 가지를 찾으므로 먼저 갱신
  attachBlock(store, graph, blockPool, ifBlockNode);
};

// ── @for: 자식이 회차 리스트, 전부 동시에 보인다 ──────────────────────────

// @for 블록을 만들고 그 블록 노드를 돌려준다. 회차는 0개다(회차는 appendIterationBlock이 하나씩 더한다). anchor는
// appendIfBlock과 같다.
export const appendForBlock = (
  blockPool: Pool<TBlock>,
  graph: TBlockGraph,
  parentBlockNode: number,
  anchor: Comment = document.createComment(""),
): number => appendBlock(blockPool, graph, BLOCK_FOR, parentBlockNode, anchor);

// @for 블록에 회차 가지 블록 하나를 더하고 그 블록 노드를 돌려준다. 행 수 식 노드(countNode)가 있으면(개수 @for)
// 회차 번호 k를 label로 group 간선을 건다. 배열 @for는 NO_EDGE_START라 간선이 없고, 회차는 own 간선으로 부모를 따른다.
export const appendIterationBlock = (
  blockPool: Pool<TBlock>,
  graph: TBlockGraph,
  forBlockNode: number,
  countNode: number,
): number => {
  const k = childCountOf(graph, forBlockNode);
  const rowBlockNode = appendBlock(blockPool, graph, BLOCK_BRANCH, forBlockNode, null);
  if (countNode !== NO_EDGE_START) {
    graph.addEdge(countNode, rowBlockNode, EDGE_GROUP, k);
  }
  return rowBlockNode;
};

// @for grow로 늘어난 회차들을 붙인다. 앞의 alreadyAttachedCount개는 이미 DOM에 있고 그 뒤가 새 회차다.
//   회차 [b0, b1, b2], alreadyAttachedCount 1이면 b1, b2를 붙인다.
// 첫 새 회차는 마지막으로 붙어 있던 회차의 실제 끝 노드 뒤에(붙은 회차가 없으면 anchor 뒤), 그다음부터는
// attachBlock처럼 직전 회차가 실제로 남긴 끝 뒤에 잇는다(회차 안 @if 컨텐츠까지 - branch.nodes만 보면 역순).
export const attachGrownIterations = (
  store: Store,
  graph: TBlockGraph,
  blockPool: Pool<TBlock>,
  forBlockNode: number,
  alreadyAttachedCount: number,
): void => {
  const anchor = blockPool.entries[forBlockNode].anchor as Comment;
  let tail: ChildNode =
    alreadyAttachedCount > 0
      ? branchTailNode(graph, blockPool, childAt(graph, forBlockNode, alreadyAttachedCount - 1), anchor)
      : anchor;
  const count = childCountOf(graph, forBlockNode);
  for (let i = alreadyAttachedCount; i < count; i++) {
    tail = attachBranch(store, graph, blockPool, tail, childAt(graph, forBlockNode, i));
  }
};

// 블록과 그 자식 블록들을 리프까지 재귀로 반납한다. detach(DOM/구독 떼기)와는 별개 - detach는 @if swap에서도
// 쓰여 반납하면 안 되므로 안 섞는다. 호출 전 detach가 이미 끝난 상태를 가정한다(truncateFor가 detachBlock 후
// 부른다). 자식 먼저, 자기 나중(리프부터).
//
// 블록 노드는 graph.removeBlockNode로 지운다. 블록 노드가 observe하던 식 노드(보간 식, IF_EXPR 조건)는 다른 observer도
// 값 입력으로 읽는 노드도 없으면 이때 반납된다. 자식 블록을 먼저 반납하므로, 이 블록이 observe하던 식 노드가
// 시작점인 간선(자식 @if의 조건 식 노드, 자식 개수 @for의 행 수 식 노드에서 나가는 간선)은 그 식 노드를 반납할 때
// 이미 지워져 있다. 블록 노드 번호를 풀에 반납하기 전에 그래프에서 지운다 - 반대면 번호를 다시 받은 블록이 옛 간선을
// 물려받는다. 가지가 연 scope의 scopeUid도 여기서 반납한다.
const freeBlockTree = (
  graph: TBlockGraph,
  scopeParentPool: TScopeParentPool,
  blockPool: Pool<TBlock>,
  blockNode: number,
): void => {
  // 자식을 반납하면 removeBlockNode가 이 목록에서 그 own 간선을 빼므로, 반납할 때마다 목록을 다시 읽어 끝 자식부터
  // 반납한다.
  let children = graph.outgoingOf(blockNode, EDGE_OWN);
  while (children !== undefined) {
    freeBlockTree(graph, scopeParentPool, blockPool, children[children.length - 2]);
    children = graph.outgoingOf(blockNode, EDGE_OWN);
  }
  graph.removeBlockNode(blockNode);
  const { scopeUids } = blockPool.entries[blockNode];
  if (scopeUids !== null) {
    for (const scopeUid of scopeUids) {
      scopeParentPool.release(scopeUid);
    }
  }
  blockPool.release(blockNode);
};

// @for 블록의 꼬리 회차를 count개만 남기고 떼어낸다(count 줄 때). 회차마다 detachBlock(떼기) 후
// freeBlockTree(반납)를 부른다 - 둘이 별개인 이유는 freeBlockTree 주석 참고.
export const truncateFor = (
  store: Store,
  graph: TBlockGraph,
  scopeParentPool: TScopeParentPool,
  blockPool: Pool<TBlock>,
  forBlockNode: number,
  count: number,
): void => {
  const total = childCountOf(graph, forBlockNode);
  // 전부 떼는데 anchor와 회차가 부모의 전부면 부모를 한 번에 비운다 - 노드마다 remove()하는 것보다 빠르다. 그러면
  // 아래 detachBlock의 remove()는 이미 빠진 노드라 할 일이 없고 구독 해제만 남는다.
  if (count === 0 && total > 0) {
    const anchor = blockPool.entries[forBlockNode].anchor as Comment;
    const parent = anchor.parentNode;
    const tail = branchTailNode(graph, blockPool, childAt(graph, forBlockNode, total - 1), anchor);
    if (parent !== null && parent.firstChild === anchor && parent.lastChild === tail) {
      parent.textContent = "";
      parent.appendChild(anchor);
    }
  }
  for (let i = total - 1; i >= count; i--) {
    const rowBlockNode = childAt(graph, forBlockNode, i);
    detachBlock(store, graph, blockPool, rowBlockNode);
    freeBlockTree(graph, scopeParentPool, blockPool, rowBlockNode);
  }
};

// @for 블록의 i번째와 j번째 회차의 DOM 위치와 자식 순서를 맞바꾼다(i < j). 회차는 자기 요소 leaf와 구독을 그대로
// 들고 옮겨 간다. 회차가 떼어져 있으면(@for를 감싼 가지가 꺼져 있으면) DOM은 두고 순서만 바꾼다 - 다시 붙일 때
// 자식 순서대로 붙는다.
export const swapIterationBlocks = (
  graph: TBlockGraph,
  blockPool: Pool<TBlock>,
  forBlockNode: number,
  i: number,
  j: number,
): void => {
  const rowI = childAt(graph, forBlockNode, i);
  const rowJ = childAt(graph, forBlockNode, j);
  const firstI = blockPool.entries[rowI].nodes[0];
  const firstJ = blockPool.entries[rowJ].nodes[0];
  const parent = firstI?.parentNode;
  if (parent && firstJ) {
    const focused = captureFocus();
    // j 회차를 i 회차 앞으로, i 회차를 j 회차가 있던 자리로 옮긴다. 이웃한 회차면 j 회차를 옮기는 것으로 끝난다.
    const afterJ = branchTailNode(graph, blockPool, rowJ, firstJ).nextSibling;
    moveRowBefore(graph, blockPool, rowJ, parent, firstI);
    if (j !== i + 1) {
      moveRowBefore(graph, blockPool, rowI, parent, afterJ);
    }
    restoreFocus(focused);
  }
  graph.swapOutgoingOrder(forBlockNode, EDGE_OWN, i, j);
};

// moveBefore는 노드를 떼었다 붙이지 않고 옮겨 포커스, iframe 문서, 재생 상태를 지킨다(Chrome 133부터). 없으면
// insertBefore로 옮기고 포커스만 되살린다.
type TMovableParent = ParentNode & { moveBefore?: (node: Node, before: Node | null) => void };

// 회차가 DOM에 남긴 노드를 첫 노드부터 끝 노드(자식 블록이 붙인 노드까지)까지 차례대로 before 앞으로 옮긴다.
const moveRowBefore = (
  graph: TBlockGraph,
  blockPool: Pool<TBlock>,
  rowBlockNode: number,
  parent: TMovableParent,
  before: ChildNode | null,
): void => {
  const first = blockPool.entries[rowBlockNode].nodes[0] as ChildNode;
  const last = branchTailNode(graph, blockPool, rowBlockNode, first);
  let node = first;
  while (true) {
    const next = node.nextSibling;
    if (parent.moveBefore) {
      parent.moveBefore(node, before);
    } else {
      parent.insertBefore(node, before);
    }
    if (node === last) {
      return;
    }
    node = next as ChildNode;
  }
};

// insertBefore로 옮긴 노드는 떼었다 붙인 것이라 그 안의 포커스가 풀린다. 옮기기 전의 포커스와 입력란의 선택 범위를
// 기억해 두었다가 옮긴 뒤 되살린다. moveBefore가 있으면 포커스가 풀리지 않아 되살릴 것이 없다.
// 선택 범위는 input과 textarea에만 있다. 다른 요소는 selectionStart가 undefined다.
type TFocusable = Element & {
  focus: () => void;
  selectionStart?: number | null;
  selectionEnd?: number | null;
  setSelectionRange?: (start: number, end: number) => void;
};
type TFocus = { element: TFocusable; selectionStart: number | null; selectionEnd: number | null } | null;

const captureFocus = (): TFocus => {
  const element = document.activeElement as TFocusable | null;
  if (element === null || element === document.body) {
    return null;
  }
  return { element, selectionStart: element.selectionStart ?? null, selectionEnd: element.selectionEnd ?? null };
};

const restoreFocus = (focused: TFocus): void => {
  if (focused === null || document.activeElement === focused.element || !focused.element.isConnected) {
    return;
  }
  const { element, selectionStart, selectionEnd } = focused;
  element.focus();
  if (element.setSelectionRange && selectionStart !== null && selectionEnd !== null) {
    element.setSelectionRange(selectionStart, selectionEnd);
  }
};

// @for 블록의 i번째 회차만 떼어낸다(배열 요소 중간 제거). truncateFor가 꼬리에 하던 detach+반납을 임의 i 하나에
// 한다. 반납하며 own 간선이 빠져 뒤 회차가 한 자리씩 당겨진다. 나머지 회차는 자기 요소 leaf를 그대로 보므로
// 무손상이다(요소는 store에서 안 움직이고 목록만 당겨진다) - 재빌드/재바인딩 없음.
export const removeBranchAt = (
  store: Store,
  graph: TBlockGraph,
  scopeParentPool: TScopeParentPool,
  blockPool: Pool<TBlock>,
  forBlockNode: number,
  i: number,
): void => {
  const rowBlockNode = childAt(graph, forBlockNode, i);
  detachBlock(store, graph, blockPool, rowBlockNode);
  freeBlockTree(graph, scopeParentPool, blockPool, rowBlockNode);
};
