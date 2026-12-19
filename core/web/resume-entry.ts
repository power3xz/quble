// Quble 앱 SSR 진입점 - SSR이 그린 DOM을 resume한다. CSR 진입점(runtime-entry.ts)과 서로 의존하지 않는다.
// 이 진입점은 SSR 프리뷰와 playground 번들에 실린다.

import type { TQubleBytecode } from "./decode.ts";
import { resume as resumeBlueprint, type TFlatData } from "./resume.ts";
import type { TFetchChunk, THandlers } from "./runtime.ts";

export type { TQubleBytecode } from "./decode.ts";
export { loadHandlers } from "./load-handlers.ts";
export { fetchChunkFrom, loadManifest } from "./load-manifest.ts";
// playground 핸들러가 runtime.ts에서 가져오는 compile은 빌드가 이 번들로 바꿔 놓는다.
export { compile } from "./runtime.ts";

type TMountOptions = {
  flatData?: TFlatData;
  data?: unknown;
  handlers?: THandlers;
  resources?: string[];
  fetchChunk?: TFetchChunk;
  ssrChunks?: Map<number, Uint8Array>;
};

/**
 * resumeFrom 아래의 SSR 노드를 새로 만들지 않고 resume한다. fetch 없이 동기로 돈다. 루트(comp 0)를
 * 인스턴스화하며, 초기 상태는 flatData(quble-ssr --flat-data가 낸 store)가 있으면 그것으로, 없으면
 * data를 루트 props 타입 구조대로 store에 펴 심어(plant) 시작한다. data는 SSR에 넘긴 것과 같아야 한다.
 * @param bytes       qubb 바이트
 * @param resumeFrom  SSR이 그린 노드들의 부모. 안에 그 노드들만 있어야 한다.
 * @param options     flatData 또는 data 중 하나, handlers 핸들러 맵(없으면 {}), resources LOAD_RES가 <link>로 삽입할 절대 URL(없으면 로드 생략),
 *                    ssrChunks SSR이 사용한 청크 번호 -> 청크 파일 바이트(resume 전에 설치한다),
 *                    fetchChunk 청크 번호 -> 청크 파일 바이트(resume한 뒤 SSR 때 안 그린 lazy 자리를 그릴 때 부른다)
 * @returns           인스턴스({ nodes, store, destroy, ... }) - nodes가 바로 그 SSR 노드들이다.
 */
export const resume = (
  bytes: TQubleBytecode,
  resumeFrom: ParentNode & Node,
  { flatData, data, handlers = {}, resources = [], fetchChunk, ssrChunks }: TMountOptions,
) => {
  const inst = resumeBlueprint(bytes, resources, fetchChunk, ssrChunks)(0)(data, handlers, { resumeFrom, flatData });
  resumeFrom.replaceChildren(...inst.nodes);
  return inst;
};
