// Quble 클라이언트 런타임 진입점 - .qubb를 두 단계로 인스턴스화한다.
//
//   compile(bytes)  -> blueprintOf(compId) => Blueprint  (def를 청사진으로)
//   Blueprint(store, argumentSourcePairs) -> Instance     (청사진 호출 = 인스턴스화. DOM/구독 생성)
//
// 바이트코드를 해석해 DOM과 구독을 만드는 VM은 vm.ts에 있다.

import type { TArrayInfo } from "./array-info.ts";
import { attachBlock } from "./block.ts";
import { decode, decodeChunk, installChunk, type TModule, type TQubleBytecode } from "./decode.ts";
import { createLeafStoreSubject } from "./leaf-store.ts";
import { Pool } from "./pool-allocator.ts";
import { RuntimeInterpreter } from "./runtime-interpreter.ts";
import { nodesOf, plantRoot, type THandlers, type TLoadLazyChunks, VM } from "./vm.ts";

// 다른 파일이 runtime.ts에서 가져다 쓰는 이름들.
export { STORE } from "./scope.ts";
export { leafCountOf, plantRoot, type THandlers } from "./vm.ts";

// 청크 번호를 받아 그 청크 파일 바이트를 돌려준다. 어디서 어떻게 받을지(fetch, 번들, 디스크)는 호출자가 정한다.
export type TFetchChunk = (chunk: number) => Promise<Uint8Array>;

// fetchChunk를 주지 않았을 때. use lazy가 없는 qubb는 부를 일이 없다.
export const noChunks: TFetchChunk = (chunk) => Promise.reject(new Error(`no fetchChunk for chunk ${chunk}`));

// lazy def 하나의 lazyChunks(그 def를 그리는 데 필요한 청크)를 받아 모듈에 설치하는 함수를 만든다. compile(또는
// resume) 하나에 하나라 그 인스턴스가 모두 공유한다.
//
// 이미 설치된 청크는 받지 않는다(resume이 SSR이 사용한 청크를 먼저 설치한다). 같은 청크는 한 번만 받는다. 실패한
// 청크는 chunkFetches에서 지워 다음 요청이 다시 받는다.
//
// 설치는 lazyChunks가 다 도착한 뒤 한꺼번에 한다. 하나씩 설치하면 def의 코드는 들어왔는데 그 def가 바로 호출하는
// 하위 def의 청크(공유 청크)는 아직인 순간이 생기고, 그때 그 def를 RENDER하면 설치 안 된 코드를 해석한다.
export const chunkLoaderOf = (module: TModule, fetchChunk: TFetchChunk): TLoadLazyChunks => {
  const chunkFetches = new Map<number, Promise<Uint8Array>>();
  const fetchChunkOnce = (chunk: number): Promise<Uint8Array> => {
    let chunkCode = chunkFetches.get(chunk);
    if (chunkCode === undefined) {
      chunkCode = fetchChunk(chunk).then(decodeChunk);
      chunkCode.catch(() => chunkFetches.delete(chunk));
      chunkFetches.set(chunk, chunkCode);
    }
    return chunkCode;
  };
  return async (lazyChunks: number[]): Promise<void> => {
    const { installedChunks } = module;
    const chunksToFetch = lazyChunks.filter((chunk) => !installedChunks.has(chunk));
    const fetchedChunkCodes = await Promise.all(chunksToFetch.map(fetchChunkOnce));
    // 기다리는 동안 같은 청크를 기다리던 다른 lazy def가 먼저 설치했을 수 있다.
    chunksToFetch.forEach((chunk, i) => {
      if (!installedChunks.has(chunk)) {
        installChunk(module, chunk, fetchedChunkCodes[i]);
      }
    });
  };
};

// ── 공개 API ─────────────────────────────────────────────────────────
// qubb 바이트를 디코드해 blueprintOf(compId)를 돌려준다.
//
// 사용: const blueprintOf = compile(bytes);
//       const inst = blueprintOf(0)(rootValue, handlers);
//       root.append(...inst.nodes);
//
// @param bytes  qubb 바이트
// @param resources resId -> URL 매핑(LOAD_RES가 <link>로 삽입). manifest.resources. 없으면 로드 생략.
// @param fetchChunk 청크 번호 -> 청크 파일 바이트. use lazy로 나뉜 def를 그릴 때 부른다. 없으면 청크를 못 받는다.
// @returns      blueprintOf: (compId) => Blueprint
export const compile = (bytes: TQubleBytecode, resources: string[] = [], fetchChunk: TFetchChunk = noChunks) => {
  const module = decode(bytes);
  // LOAD_RES dedup 집합은 compile 단위 - 이 compile에서 나온 모든 blueprint/인스턴스가 공유하되,
  // 다른 compile(다른 렌더 세션)은 깨끗한 Set으로 시작한다.
  const loadedHrefs = new Set();
  const loadLazyChunks = chunkLoaderOf(module, fetchChunk);
  return (compId: number) =>
    (rootValue: unknown, handlers: THandlers = {}) => {
      // @for가 순회하는 배열마다 요소 leaf 위치(entries). 요소 추가/제거 시 참조. free는 빈 칸 인덱스(freelist).
      const arrayPool: Pool<TArrayInfo> = new Pool();
      // rootValue를 루트 props 타입대로 store에 펴 심고(고정부 연속 + 배열 요소는 뒤로), 각 루트
      // 슬롯의 base leafIndex를 rootFlat([STORE, base, ...])으로 얻는다. 배열 요소는 arrayPool에 등록된다.
      const planted = plantRoot(module, rootValue, arrayPool);
      return instantiate(module, resources, loadedHrefs, compId, handlers, planted, arrayPool, loadLazyChunks);
    };
};

// store를 심은 뒤 한 인스턴스를 만든다. code는 전체 module.code를 그대로 쓰고 pc는 절대 오프셋으로 다룬다 -
// def/자식 구간마다 subarray 뷰를 새로 할당하지 않는다(자식 RENDER가 많으면 그 할당이 누적된다).
export const instantiate = (
  module: TModule,
  resources: string[],
  loadedHrefs: Set<unknown>,
  compId: number,
  handlers: THandlers,
  { leaves, rootFlat }: { leaves: unknown[]; rootFlat: number[] },
  arrayPool: Pool<TArrayInfo>,
  loadLazyChunks: TLoadLazyChunks,
) => {
  // rootFlat은 plantRoot가 준 [STORE, base, ...] - 루트 슬롯은 정의상 전부 외부 데이터 바인딩이라 STORE.
  const vm = new VM(
    module,
    handlers,
    resources,
    loadedHrefs,
    leaves,
    arrayPool,
    rootFlat,
    new RuntimeInterpreter(),
    loadLazyChunks,
  );
  const { store, graph, blockPool } = vm;
  // 루트 anchor 주석은 인스턴스 노드의 맨 앞에 선다.
  const rootBlockNode = vm.openRootBlock();

  // build: 트리(blockPool/branch.nodes/shownIndex)만 만든다. 루트 직속 노드는 fragment에 모여
  // 루트 가지에 담긴다(자식 블록 노드는 아직 안 붙음 - 부모 nodes 오염 방지). 그 뒤
  // attachBlock이 루트부터 재귀로 노드를 anchor 뒤에 끼우고 구독을 건다.
  const built = vm.interpretRoot(compId, rootBlockNode);
  const rootNodes = nodesOf(built);
  vm.blockOf(vm.rootBranchBlockNodeOf(rootBlockNode)).nodes = rootNodes;
  // anchor를 루트 노드 앞에 - attach가 anchor.after로 채운다
  const fragment = document.createDocumentFragment();
  fragment.append(vm.blockOf(rootBlockNode).anchor as Comment, ...rootNodes);
  attachBlock(store, graph, blockPool, rootBlockNode);
  vm.notifyChangedNodes();
  // fragment 자식 전체(anchor + 붙은 트리)가 이 인스턴스의 루트 노드들(append 시 비워지므로 배열로).
  const nodes = Array.from(fragment.childNodes);
  return vm.instanceOf(rootBlockNode, nodes);
};

// 상태 저장소(store)는 leaf-store.ts가 정의한다. blueprint가 받는 store가 이것 - 편의상 여기서 재공개한다.
export { createLeafStoreSubject };
