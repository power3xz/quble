// quble-ssr(crates/renderer)를 실행해 픽스처의 SSR HTML을 얻는다. 픽스처는 buildFixture로 먼저 빌드돼 있어야 한다.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fixtureQubbPath } from "./build.ts";

const HERE = dirname(fileURLToPath(import.meta.url)); // core/web/test-helpers
const SSR_BIN = join(HERE, "..", "..", "target", "debug", "quble-ssr");

// HTML(stdout)과 LOAD_RES가 만난 리소스 URL(stderr의 `link: <url>` 줄), 그린 lazy def가 받을 청크 번호(stderr의
// `chunk: <n>` 줄)를 돌려준다. manifest에 청크가 있으면 `--chunk`로 모두 넘겨 lazy 자리도 그리게 한다.
export const renderSsr = (name: string, resmap: string[], data: unknown) => {
  const qubbPath = fixtureQubbPath(name);
  const manifest = JSON.parse(readFileSync(qubbPath.replace(/\.qubb$/, ".manifest.json"), "utf8"));
  const chunkArgs = (manifest.chunks ?? []).flatMap((path: string) => ["--chunk", join(dirname(qubbPath), path)]);
  const run = spawnSync(SSR_BIN, [...chunkArgs, qubbPath, "-", ...resmap], {
    input: JSON.stringify(data),
    encoding: "utf8",
    // 기본 1MB를 넘는 픽스처가 있다(perfbig 약 3MB). 넘치면 status가 null로 끝난다.
    maxBuffer: 64 * 1024 * 1024,
  });
  assert.equal(run.status, 0, run.stderr);
  const links = run.stderr
    .split("\n")
    .filter((l) => l.startsWith("link: "))
    .map((l) => l.slice("link: ".length));
  const chunks = run.stderr
    .split("\n")
    .filter((l) => l.startsWith("chunk: "))
    .map((l) => Number(l.slice("chunk: ".length)));
  return { html: run.stdout, links, chunks };
};

// quble-ssr --flat-data가 낸 leaf store 펴진 데이터(JSON)를 객체로 돌려준다. 픽스처는 buildFixture로 먼저 빌드돼 있어야 한다.
export const flatDataSsr = (name: string, data: unknown) => {
  const run = spawnSync(SSR_BIN, ["--flat-data", fixtureQubbPath(name), "-"], {
    input: JSON.stringify(data),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
};

// SSR이 resume용으로 남긴 텍스트 경계 표시 주석인가(`<!---->`, `<!--qb:empty-->`).
export const isTextMark = (node: Node): boolean =>
  node.nodeType === node.COMMENT_NODE && ["", "qb:empty"].includes((node as Comment).data);

// node 아래의 텍스트 경계 표시 주석을 모두 지운다.
export const removeTextMarks = (node: Node) => {
  for (const child of [...node.childNodes]) {
    if (isTextMark(child)) {
      child.remove();
    } else {
      removeTextMarks(child);
    }
  }
};
