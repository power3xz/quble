// 픽스처 .qubc를 실제 컴파일러로 빌드해 .qubb 바이트를 돌려준다.
// dist/는 gitignore라 산출물을 커밋하지 않는다 - 테스트가 빌드를 트리거해 재현성을 보장한다.
//
// `cargo run`이 아니라 미리 빌드된 바이너리(target/debug/quble)를 직접 실행한다.
// `node --test web/*.test.js`는 테스트 파일마다 별도 프로세스를 띄운다. cargo run은 실행 전
// 빌드가 최신인지 확인하면서 target/ 디렉터리를 잠그는데, 여러 프로세스가 동시에 그 잠금을
// 기다리다 간헐적으로 실패했다(실패하는 파일은 매번 달랐다). 바이너리를 직접 실행하면
// cargo가 관여하지 않아 잠금이 생기지 않는다.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url)); // core/web/test-helpers
const CORE = join(HERE, "..", ".."); // core
const QUBLE_BIN = join(CORE, "target", "debug", "quble");

// 픽스처는 루트 components/에 `<name>.fixture.qubc`로 산다(데모와 접미사로 구분). 호출부는 stem만
// 넘기고(`buildFixture("array_payload")`) 여기서 경로/접미사를 붙인다. 컴파일 산출물 stem은
// `<name>.fixture`라 <OUT_DIR>/<name>.fixture.qubb.
const COMPONENTS = join(CORE, "..", "components");

// 산출물은 용도별 하위 디렉토리에 낸다 - playground/preview 빌드와 섞이지 않게(그쪽은 시작할 때
// 자기 디렉토리를 비운다). cwd가 CORE라 quble에는 상대 경로로 넘긴다.
//
// 그 아래를 프로세스마다 나눈다. node --test는 테스트 파일마다 프로세스를 띄워 병렬로 돌리는데, 같은
// 픽스처를 여러 파일이 빌드하면 한쪽이 다시 쓰는 중인 qubb를 다른 쪽이 읽을 수 있다. 끝날 때 지운다.
const OUT_NAME = join("dist", "fixtures", String(process.pid));
const OUT_DIR = join(CORE, OUT_NAME);
process.on("exit", () => rmSync(OUT_DIR, { recursive: true, force: true }));

// components/<name>.fixture.qubc를 컴파일하고 <OUT_DIR>/<name>.fixture.qubb 바이트를 돌려준다.
export const buildFixture = (name: string): Uint8Array => {
  if (!existsSync(QUBLE_BIN)) {
    throw new Error(`quble 바이너리 없음(${QUBLE_BIN}). 테스트 전에 'cargo build'를 실행하세요.`);
  }
  execFileSync(QUBLE_BIN, [join(COMPONENTS, `${name}.fixture.qubc`), "--out-dir", OUT_NAME], {
    cwd: CORE,
    stdio: ["ignore", "ignore", "inherit"],
  });
  return new Uint8Array(readFileSync(join(OUT_DIR, `${name}.fixture.qubb`)));
};

// buildFixture가 낸 .qubb 파일 경로. 바이트가 아니라 파일을 받는 도구(quble-ssr)에 넘긴다.
export const fixtureQubbPath = (name: string): string => join(OUT_DIR, `${name}.fixture.qubb`);

// 위와 같이 빌드하되 { qubb, resmap, chunks }를 돌려준다. chunks는 manifest의 chunks 경로를 청크 번호 순으로
// 읽은 청크 파일 바이트다(use lazy가 없으면 빈 배열).
export const buildFixtureWithChunks = (name: string) => {
  const qubb = buildFixture(name);
  const manifest = JSON.parse(readFileSync(join(OUT_DIR, `${name}.fixture.manifest.json`), "utf8"));
  const chunks: Uint8Array[] = (manifest.chunks ?? []).map(
    (path: string) => new Uint8Array(readFileSync(join(OUT_DIR, path))),
  );
  return { qubb, resmap: manifest.resources as string[], chunks };
};

// 위와 같이 빌드하되 { qubb, resmap }를 돌려준다. resmap은 manifest의 resources 배열
// (<OUT_DIR>/<name>.fixture.manifest.json). manifest는 항상 생성되고, 리소스 없으면 빈 배열.
export const buildFixtureWithResmap = (name: string) => {
  const qubb = buildFixture(name);
  const manifestPath = join(OUT_DIR, `${name}.fixture.manifest.json`);
  const resmap = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")).resources : [];
  return { qubb, resmap };
};
