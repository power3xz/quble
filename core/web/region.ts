import type { Pool } from "./pool-allocator.ts";
import { EDGE_CHOOSE, type TEdgeKind } from "./runtime-graph.ts";
import type { TScopeParentPool } from "./scope-uid.ts";

// Region - 노드가 붙었다/떼였다 하는 경계. @if(then/else 중 하나만 보임)와 @for(회차 전부 보임)
// 두 종류. 모든 관계는 인덱스 기반 - 객체는 regionPool/branchPool 두 배열에만 살고 나머지는 숫자로
// 든다(숫자를 끝까지 들고, 객체는 최말단에서만 pool.entries[i]로 푼다).
//
//   Region --branchIndices[]--> Branch --childRegionIndices[]--> Region --> ... (인덱스로 교차 재귀)
//   @if Region:  branchIndices = [then, else]  (shownIndex 하나만 attach)
//   @for Region: branchIndices = [회차0, 회차1, ...]  (전부 attach, 꼬리 grow/truncate)
//
// 왜 lazy build: @if 비활성 가지는 안 보이니 구독 0이어야 한다(안 보이는 노드는 set에 반응 안 함).
// 그래서 비활성 가지는 최초 인스턴스화 때 build하지 않고, 처음 활성화될 때 1회 build한다(built).
// @for 회차는 늘 활성이라 즉시 build한다.
//
// 왜 자식 Region까지 재귀로 떼고/붙이나: anchor가 주석 노드라 자식을 못 가져 DOM이 평평하다 -
// 자식 Region이 swap되면 그 노드는 자식 anchor의 형제로 붙어, 부모 가지 nodes만 떼면 잔류한다.
// 그래서 detach/attach가 자식 Region까지 따라 내려간다(직속 구독은 teardown/restoreBranchSubs가,
// 트리 순회는 detach/attach가 전담).
//
// 떼고 붙일 때 풀고 거는 것은 가지의 통지 구독뿐이다. 식 인스턴스의 파생 구독은 인스턴스를 만들 때 걸고 반납할
// 때 풀므로, 쉬는 가지의 식 인스턴스도 바뀐 입력을 pendingTriggerMask에 모은다(expr-layer.ts).

// leaf-store.ts가 export하는 LeafStoreSubject와 동일 계약을 여기서 다시 정의한다(순환 import
// 회피). leafIndex가 유일한 접근 축 - path/leafOf는 진입점 plant로 없어졌다.
export type Store = {
  get: (leafIndex: number) => unknown;
  set: (leafIndex: number, value: unknown) => void;
  free: (start: number, size: number) => void;
  subscribe: (leafIndex: number, fn: (v: unknown, leafIndex: number) => void) => void;
  unsubscribe: (leafIndex: number, fn: (v: unknown, leafIndex: number) => void) => void;
};

// expr-layer.ts의 ExprInstancePool 중 가지가 부르는 부분(Store 타입과 같은 이유로 다시 정의한다).
export type TExprInstanceLayer = {
  recountPending: (exprInstanceIndex: number) => void;
  releaseByBranch: (exprInstanceIndex: number) => void;
  graph: { removeEdge: (startNode: number, endNode: number, kind: TEdgeKind, value: number) => void };
};

export type TBranch = {
  nodes: ChildNode[];
  leafIndices: number[];
  // updateFns[i]는 leafIndices[i]를 구독하는 통지 구독이다. 변수 leaf와 식의 결과 leaf가 든다.
  updateFns: Array<(v: unknown, leafIndex: number) => void>;
  // 이 가지가 든 식 인스턴스 번호(표현식 층의 풀). 가지가 다시 붙을 때 쉬는 동안 바뀐 입력으로 세고, 가지가 없어질
  // 때 반납한다. 식이 없는 가지는 null이라 배열을 잡지 않는다.
  exprInstanceIndices: number[] | null;
  // 이 가지가 실은 식 인스턴스마다 거는 incoming edge의 시작점(식 인스턴스 번호), 종류, label(runtime-graph.ts).
  // @if 가지는 조건 식 인스턴스와 EDGE_CHOOSE, then/else, 개수 @for의 행 k는 행 수 식 인스턴스와 EDGE_GROUP, k,
  // 배열 @for의 행은 부모 가지의 세 값이다. 시작점이 없으면 NO_EDGE_START라 간선을 걸지 않는다 - root, 그리고 본문에
  // 식 인스턴스가 없어 IF나 FOR_COUNT_VAR로 컴파일된 가지다(BYTECODE.md #5.2).
  edgeStartNode: number;
  edgeKind: TEdgeKind;
  edgeLabel: number;
  // 이 가지가 연 scope의 scopeUid. @for 회차 가지는 그 회차의 scopeUid, 그리고 가지 안에서 그린 자식 컴포넌트들의
  // scopeUid다(자식 컴포넌트는 가지를 따로 만들지 않는다). 가지를 반납할 때 함께 반납한다. 연 scope가 없는 가지는
  // null이라 배열을 잡지 않는다.
  scopeUids: number[] | null;
  childRegionIndices: number[];
  built: boolean;
  // 한 번이라도 DOM에 붙었나. 처음 붙을 때는 build가 방금 현재 값으로 노드를 채웠으므로 놓친 값을
  // 따라잡지 않는다(restoreBranchSubs).
  everAttached: boolean;
  lazyBuild: (() => void) | null;
};

export type TRegion = {
  branchIndices: number[];
  condLeafIndex: number;
  anchor: Comment;
  shownIndex: number;
  detach: (store: Store, regionPool: Pool<TRegion>, branchPool: Pool<TBranch>, region: TRegion) => void;
  // 실제로 삽입한 마지막 DOM 노드를 돌려준다 - @for가 다음 회차를 이 노드 뒤에 이어 붙일 때 쓴다.
  attach: (
    store: Store,
    exprs: TExprInstanceLayer,
    regionPool: Pool<TRegion>,
    branchPool: Pool<TBranch>,
    region: TRegion,
  ) => ChildNode;
  // 이 region이 DOM에 남긴 끝 노드를 든 가지의 branchIndex. @if는 보이는 가지, @for는 마지막 회차다.
  // 가지가 없으면(@for 회차 0개) undefined - 이때 끝은 region의 anchor다.
  tail: (region: TRegion) => number | undefined;
};

// TBranch.edgeStartNode에서 간선의 시작점이 없다는 뜻. 식 인스턴스 번호는 0 이상이라 겹치지 않는다.
export const NO_EDGE_START = -1;

export const THEN_INDEX = 0;
export const ELSE_INDEX = 1;

// branchPool에 빈 Branch를 alloc(빈 칸 재사용 or append)하고 그 branchIndex를 돌려준다.
const appendBranch = (branchPool: Pool<TBranch>): number =>
  branchPool.alloc({
    nodes: [],
    leafIndices: [],
    updateFns: [],
    exprInstanceIndices: null,
    edgeStartNode: NO_EDGE_START,
    edgeKind: EDGE_CHOOSE,
    edgeLabel: 0,
    scopeUids: null,
    childRegionIndices: [],
    built: false,
    everAttached: false,
    lazyBuild: null, // runtime.ts가 비활성 가지에 심는다. 첫 활성화 때 1회 호출.
  });

// 식 인스턴스를 가지의 목록에 더한다. 목록은 처음 더할 때 만든다 - 식이 없는 가지는 배열을 잡지 않는다.
export const addExprInstanceToBranch = (branch: TBranch, exprInstanceIndex: number): void => {
  branch.exprInstanceIndices ??= [];
  branch.exprInstanceIndices.push(exprInstanceIndex);
};

// 가지가 연 scope의 scopeUid를 가지의 목록에 더한다. 목록은 처음 더할 때 만든다.
export const addScopeUidToBranch = (branch: TBranch, scopeUid: number): void => {
  branch.scopeUids ??= [];
  branch.scopeUids.push(scopeUid);
};

// 한 가지의 직속 통지 구독만 끊는다(잎 작업). 자식 Region 재귀는 detach 함수가 전담.
const teardownBranchSubs = (store: Store, branch: TBranch): void => {
  const { leafIndices, updateFns } = branch;
  for (let i = 0; i < leafIndices.length; i++) {
    store.unsubscribe(leafIndices[i], updateFns[i]);
  }
};

// 한 가지의 직속 구독만 복원(현재값 갱신 + 재구독)한다(잎 작업). 자식 재귀는 attach 함수 전담.
//
// 현재값 갱신은 다시 붙을 때만 한다. `@if (show) { p() { ${count} } }`에서 show가 꺼진 동안 count가
// 1 -> 5로 바뀌면 떼어 둔 <p>에는 1이 남아 있어, 다시 붙일 때 구독 함수를 5로 불러 고친다. 처음
// 붙을 때는 build가 방금 현재 값으로 채웠으니 부르지 않는다 - 부르면 같은 값을 두 번 쓴다.
//
// 통지 구독을 걸고 놓친 값을 따라잡은 뒤에 식 인스턴스를 센다(exprs.recountPending). 쉬는 동안 입력이 바뀐 식
// 인스턴스만 세어 결과 leaf를 맞추고 통지한다. 셀지는 가지가 아니라 식 인스턴스의 pendingTriggerMask가 정한다 - 공유한
// 인스턴스는 처음 붙는 가지에도 낡은 결과 leaf를 줄 수 있다. `${rows[cursor].title}`에서 꺼진 동안 cursor가
// 바뀌었으면 세는 동안 READ_LEAF가 읽는 leafIndex가 바뀐 것을 보고 구독을 풀고 다시 건다.
const restoreBranchSubs = (store: Store, exprs: TExprInstanceLayer, branch: TBranch): void => {
  const { leafIndices, updateFns, exprInstanceIndices } = branch;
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
    // 식 인스턴스 목록도 push로 용량이 커져 있어 같은 이유로 길이만큼의 사본으로 바꾼다.
    if (exprInstanceIndices !== null) {
      branch.exprInstanceIndices = exprInstanceIndices.slice();
    }
  }
  if (branch.everAttached) {
    const leaves = [...leafIndices];
    const fns = [...updateFns];
    for (let i = 0; i < leaves.length; i++) {
      fns[i](store.get(leaves[i]), leaves[i]); // 비활성 동안 놓친 값 따라잡기
    }
  }
  if (exprInstanceIndices !== null) {
    for (let i = 0; i < exprInstanceIndices.length; i++) {
      exprs.recountPending(exprInstanceIndices[i]);
    }
  }
  branch.everAttached = true;
};

// 한 가지를 떼어낸다. anchor가 평평한 형제라 자식 swap 노드가 잔류하므로 자식 Region까지 재귀로 뗀다.
const detachOneBranch = (
  store: Store,
  regionPool: Pool<TRegion>,
  branchPool: Pool<TBranch>,
  branchIndex: number,
): void => {
  const branch = branchPool.entries[branchIndex];
  for (const node of branch.nodes) {
    node.remove();
  }
  teardownBranchSubs(store, branch);
  for (const childRegionIndex of branch.childRegionIndices) {
    const child = regionPool.entries[childRegionIndex];
    child.detach(store, regionPool, branchPool, child);
  }
};

// 한 가지를 붙이고 실제로 삽입한 마지막 DOM 노드를 돌려준다. 부모 노드를 먼저 anchor 뒤에 붙여야
// (자식 anchor가 그 안에 들어가) 자식 노드가 위치를 가지므로, 부모 부착 후 자식 Region까지 재귀로
// 붙인다. 끝 노드가 필요한 이유: branch.nodes가 자식 region anchor로 끝나면 실제 끝은 그 anchor가
// 아니라 자식이 anchor 뒤에 붙인 노드다 - 이걸 모르고 @for 다음 회차를 anchor 뒤에 넣으면 자식
// 컨텐츠 앞에 끼어들어 역순이 된다(회차 안 @if 버그).
const attachOneBranch = (
  store: Store,
  exprs: TExprInstanceLayer,
  regionPool: Pool<TRegion>,
  branchPool: Pool<TBranch>,
  anchor: ChildNode,
  branchIndex: number,
): ChildNode => {
  const branch = branchPool.entries[branchIndex];
  // resume이 낸 노드는 SSR이 이미 앵커 뒤에 놓았다. 다시 삽입하면 DOM에서 떼었다 붙이는 비용만 든다.
  if (branch.nodes.length === 0 || anchor.nextSibling !== branch.nodes[0]) {
    anchor.after(...branch.nodes);
  }
  restoreBranchSubs(store, exprs, branch);
  // branch.nodes 마지막 노드(없으면 anchor 자신)가 이 가지의 끝 - 단 그게 자식 region anchor면
  // 그 자식이 붙인 노드가 진짜 끝이다.
  let last: ChildNode = branch.nodes.length ? (branch.nodes[branch.nodes.length - 1] as ChildNode) : anchor;
  for (const childRegionIndex of branch.childRegionIndices) {
    const child = regionPool.entries[childRegionIndex];
    const childLast = child.attach(store, exprs, regionPool, branchPool, child);
    if (child.anchor === last) {
      last = childLast; // 마지막 노드가 이 자식 anchor였으면 자식 끝으로 확장
    }
  }
  return last;
};

// ── @if: then/else 둘 중 shownIndex 하나만 보인다 ──────────────────────────────

// region을 받아 그 활성(shownIndex) 가지를 끈다.
const detachIf = (store: Store, regionPool: Pool<TRegion>, branchPool: Pool<TBranch>, region: TRegion): void => {
  detachOneBranch(store, regionPool, branchPool, region.branchIndices[region.shownIndex]);
};

// region을 받아 그 활성(shownIndex) 가지를 켠다. 최초 인스턴스화의 부착도 이 함수로 한다
// (runtime.ts가 build로 트리만 만든 뒤 루트 Region부터 호출). 루트도 anchor를 가져 자식과
// 균일 처리된다(분기 없음).
const attachIf = (
  store: Store,
  exprs: TExprInstanceLayer,
  regionPool: Pool<TRegion>,
  branchPool: Pool<TBranch>,
  region: TRegion,
): ChildNode => {
  return attachOneBranch(store, exprs, regionPool, branchPool, region.anchor, region.branchIndices[region.shownIndex]);
};

const tailIf = (region: TRegion): number | undefined => region.branchIndices[region.shownIndex];

// regionPool에 @if Region을 스폰한다 - anchor(주석 노드) 생성 + 빈 then/else Branch까지 갖춰 alloc하고
// 그 인덱스를 돌려준다. anchor를 DOM 트리 어디에 붙일지는 호출자 몫(IF는 nodeTop, 루트는 fragment).
// 인덱스는 alloc이 정한다(빈 칸 재사용 시 length와 다름) - 그래서 anchor 라벨은 alloc 후 채운다.
// anchor는 resume이 SSR DOM의 앵커를 넘길 때만 받는다. 안 받으면 새로 만든다.
export const appendIfRegion = (
  regionPool: Pool<TRegion>,
  branchPool: Pool<TBranch>,
  condLeafIndex: number,
  anchor: Comment = document.createComment(""),
): number => {
  const regionIndex = regionPool.alloc({
    branchIndices: [appendBranch(branchPool), appendBranch(branchPool)],
    condLeafIndex,
    anchor,
    shownIndex: -1,
    detach: detachIf,
    attach: attachIf,
    tail: tailIf,
  });
  anchor.data = `qb:region#${regionIndex}`;
  return regionIndex;
};

// region에서 지정 가지를 활성화한다. 현재 가지는 끄고(노드/구독 자식까지 재귀 detach),
// 다음 가지를 켠다(노드/구독 자식까지 재귀 attach). 이미 그 가지면 무동작.
// shownIndex: region.branchIndices 안의 슬롯(THEN=0/ELSE=1)이지 전역 branchPool 인덱스가 아니다.
// 전역 branchIndex는 region.branchIndices[shownIndex]로 한 번 더 푼다.
export const activateIf = (
  store: Store,
  exprs: TExprInstanceLayer,
  regionPool: Pool<TRegion>,
  branchPool: Pool<TBranch>,
  regionIndex: number,
  shownIndex: number,
): void => {
  const region = regionPool.entries[regionIndex];
  if (shownIndex === region.shownIndex) {
    return;
  }
  if (region.shownIndex !== -1) {
    detachIf(store, regionPool, branchPool, region); // 이전 shownIndex 기준으로 끈다
  }
  const nextBranch = branchPool.entries[region.branchIndices[shownIndex]];
  if (!nextBranch.built) {
    // 생애 첫 활성화 - 지금(런타임) 처음 build해 nodes/구독을 채운다. 이후엔 detach/attach만.
    (nextBranch.lazyBuild as () => void)();
    nextBranch.built = true;
    // 방금 build하며 구독은 현재 가지에 모인 채다(즉시 구독 안 함, attachIf가 켠다).
  }
  region.shownIndex = shownIndex; // attach가 shownIndex로 가지를 찾으므로 먼저 갱신
  attachIf(store, exprs, regionPool, branchPool, region);
};

// ── @for: 가지가 회차 리스트, 전부 동시에 보인다 ──────────────────────────

// region을 받아 회차 전부를 떼어낸다.
const detachFor = (store: Store, regionPool: Pool<TRegion>, branchPool: Pool<TBranch>, region: TRegion): void => {
  for (const branchIndex of region.branchIndices) {
    detachOneBranch(store, regionPool, branchPool, branchIndex);
  }
};

// region을 받아 회차 전부를 붙인다. 각 회차는 직전 회차가 실제로 삽입한 마지막 노드 뒤에 이어 붙인다
// (전부 anchor 바로 뒤에 넣으면 나중 회차가 앞서 들어가 역순이 된다). 첫 회차는 anchor 뒤. 회차 안
// @if가 있으면 그 실제 끝(자식 컨텐츠)이 attachOneBranch 반환값이라, branch.nodes만 보던 옛 방식의
// 역순 버그가 없다.
const attachFor = (
  store: Store,
  exprs: TExprInstanceLayer,
  regionPool: Pool<TRegion>,
  branchPool: Pool<TBranch>,
  region: TRegion,
): ChildNode => {
  let after: ChildNode = region.anchor;
  for (const branchIndex of region.branchIndices) {
    after = attachOneBranch(store, exprs, regionPool, branchPool, after, branchIndex);
  }
  return after;
};

const tailFor = (region: TRegion): number | undefined => region.branchIndices[region.branchIndices.length - 1];

// regionPool에 @for Region을 스폰한다 - anchor만 만들고 회차는 0개(회차는 appendBranchOfForRegion이
// 하나씩 더한다). countLeafIndex = 반복 횟수를 읽는 leaf(구독 대상). anchor는 appendIfRegion과 같다.
export const appendForRegion = (
  regionPool: Pool<TRegion>,
  countLeafIndex: number,
  anchor: Comment = document.createComment(""),
): number => {
  const regionIndex = regionPool.alloc({
    branchIndices: [],
    condLeafIndex: countLeafIndex,
    anchor,
    shownIndex: -1,
    detach: detachFor,
    attach: attachFor,
    tail: tailFor,
  });
  anchor.data = `qb:region#${regionIndex}`;
  return regionIndex;
};

// @for region에 회차 Branch 하나를 더하고 그 branchIndex(전역)를 돌려준다. runtime.ts가 그 인덱스를
// startBranchIndex로 interpret해 노드/구독/자식region을 이 회차에 격리한다.
export const appendBranchOfForRegion = (
  regionPool: Pool<TRegion>,
  branchPool: Pool<TBranch>,
  regionIndex: number,
): number => {
  const branchIndex = appendBranch(branchPool);
  regionPool.entries[regionIndex].branchIndices.push(branchIndex);
  return branchIndex;
};

// @for region에 회차 하나(branchIndex)를 붙인다(count 늘 때 새 회차만). anchor 뒤에 노드가 붙는데,
// 한 가지가 DOM에 남긴 실제 마지막 노드를 구한다(자식 region 끝까지). attachOneBranch가 붙이는
// 것과 대칭 - branch.nodes 마지막이 자식 region anchor면 그 자식 컨텐츠가 진짜 끝이다. 이미 붙어
// 있는 직전 회차의 끝을 @for grow가 기준점으로 삼을 때 쓴다(반환값을 저장 안 해둔 회차라 재계산).
const branchTailNode = (
  regionPool: Pool<TRegion>,
  branchPool: Pool<TBranch>,
  branch: TBranch,
  fallback: ChildNode,
): ChildNode => {
  if (!branch.nodes.length) {
    return fallback;
  }
  let last = branch.nodes[branch.nodes.length - 1] as ChildNode;
  for (const childRegionIndex of branch.childRegionIndices) {
    const child = regionPool.entries[childRegionIndex];
    if (child.anchor === last) {
      const tailBranchIndex = child.tail(child);
      if (tailBranchIndex !== undefined) {
        last = branchTailNode(regionPool, branchPool, branchPool.entries[tailBranchIndex], child.anchor);
      }
    }
  }
  return last;
};

// @for grow로 늘어난 회차들을 붙인다. 앞의 alreadyAttachedCount개는 이미 DOM에 있고 그 뒤가 새 회차다.
//   branchIndices [b0, b1, b2], alreadyAttachedCount 1이면 b1, b2를 붙인다.
// 첫 새 회차는 마지막으로 붙어 있던 회차의 실제 끝 노드 뒤에(붙은 회차가 없으면 anchor 뒤), 그다음부터는
// attachFor처럼 직전 회차가 실제로 남긴 끝 뒤에 잇는다(회차 안 @if 컨텐츠까지 - branch.nodes만 보면 역순).
export const attachGrownIterations = (
  store: Store,
  exprs: TExprInstanceLayer,
  regionPool: Pool<TRegion>,
  branchPool: Pool<TBranch>,
  regionIndex: number,
  alreadyAttachedCount: number,
): void => {
  const region = regionPool.entries[regionIndex];
  const prev = alreadyAttachedCount > 0 ? branchPool.entries[region.branchIndices[alreadyAttachedCount - 1]] : null;
  let tail = prev ? branchTailNode(regionPool, branchPool, prev, region.anchor) : region.anchor;
  for (let i = alreadyAttachedCount; i < region.branchIndices.length; i++) {
    tail = attachOneBranch(store, exprs, regionPool, branchPool, tail, region.branchIndices[i]);
  }
};

// branch(branchIndex)와 그 자식 region들을 리프까지 재귀로 free해 칸을 반납한다. detach(DOM/구독
// 떼기)와는 별개 - detach는 @if swap에서도 쓰여 free하면 안 되므로 안 섞는다. 호출 전 detach가
// 이미 끝난 상태를 가정한다(truncateFor가 detachOneBranch 후 부른다). 자식 먼저, 자기 나중(리프부터).
//
// 가지가 든 식 인스턴스(보간 식, IF_EXPR 조건)도 여기서 반납한다(exprs.releaseByBranch). 인스턴스의 heldByBranchCount가 0이 되면
// 결과 leaf까지 store에 돌려준다. 반납하기 전에 이 가지가 건 incoming edge를 지운다. 자식 region을 먼저 반납하므로
// 이 가지가 실은 식 인스턴스가 시작점인 간선(자식 @if의 조건 식 인스턴스, 자식 개수 @for의 행 수 식 인스턴스에서
// 나가는 간선)은 그 인스턴스를 반납할 때 이미 지워져 있다. 가지가 연 scope의 scopeUid도 여기서 반납한다.
const freeBranchTree = (
  store: Store,
  exprs: TExprInstanceLayer,
  scopeParentPool: TScopeParentPool,
  regionPool: Pool<TRegion>,
  branchPool: Pool<TBranch>,
  branchIndex: number,
): void => {
  const branch = branchPool.entries[branchIndex];
  for (const childRegionIndex of branch.childRegionIndices) {
    freeRegionTree(store, exprs, scopeParentPool, regionPool, branchPool, childRegionIndex);
  }
  if (branch.exprInstanceIndices !== null) {
    const { edgeStartNode, edgeKind, edgeLabel } = branch;
    for (const exprInstanceIndex of branch.exprInstanceIndices) {
      if (edgeStartNode !== NO_EDGE_START) {
        exprs.graph.removeEdge(edgeStartNode, exprInstanceIndex, edgeKind, edgeLabel);
      }
      exprs.releaseByBranch(exprInstanceIndex);
    }
  }
  if (branch.scopeUids !== null) {
    for (const scopeUid of branch.scopeUids) {
      scopeParentPool.release(scopeUid);
    }
  }
  branchPool.release(branchIndex);
};

// region(regionIndex)이 든 모든 branch를 재귀 free한 뒤 이 region 칸을 반납한다.
const freeRegionTree = (
  store: Store,
  exprs: TExprInstanceLayer,
  scopeParentPool: TScopeParentPool,
  regionPool: Pool<TRegion>,
  branchPool: Pool<TBranch>,
  regionIndex: number,
): void => {
  const region = regionPool.entries[regionIndex];
  for (const branchIndex of region.branchIndices) {
    freeBranchTree(store, exprs, scopeParentPool, regionPool, branchPool, branchIndex);
  }
  regionPool.release(regionIndex);
};

// @for region의 꼬리 회차를 count개만 남기고 떼어낸다(count 줄 때). 회차마다 detach(떼기) 후
// freeBranchTree(칸 반납)를 부른다 - 둘이 별개인 이유는 freeBranchTree 주석 참고.
export const truncateFor = (
  store: Store,
  exprs: TExprInstanceLayer,
  scopeParentPool: TScopeParentPool,
  regionPool: Pool<TRegion>,
  branchPool: Pool<TBranch>,
  regionIndex: number,
  count: number,
): void => {
  const branchIndices = regionPool.entries[regionIndex].branchIndices;
  for (let i = branchIndices.length - 1; i >= count; i--) {
    detachOneBranch(store, regionPool, branchPool, branchIndices[i]);
    freeBranchTree(store, exprs, scopeParentPool, regionPool, branchPool, branchIndices[i]);
  }
  branchIndices.length = count;
};

// @for region(regionIndex)의 i번째 회차만 떼어낸다(배열 요소 중간 제거). truncateFor가 꼬리에 하던
// detach+반납을 임의 i 하나에 하고 branchIndices에서 그 자리를 뺀다. 나머지 회차는 자기 요소 leaf를 그대로
// 보므로 무손상이다(요소는 store에서 안 움직이고 목록만 당겨진다) - 재빌드/재바인딩 없음.
export const removeBranchAt = (
  store: Store,
  exprs: TExprInstanceLayer,
  scopeParentPool: TScopeParentPool,
  regionPool: Pool<TRegion>,
  branchPool: Pool<TBranch>,
  regionIndex: number,
  i: number,
): void => {
  const branchIndices = regionPool.entries[regionIndex].branchIndices;
  detachOneBranch(store, regionPool, branchPool, branchIndices[i]);
  freeBranchTree(store, exprs, scopeParentPool, regionPool, branchPool, branchIndices[i]);
  branchIndices.splice(i, 1);
};
