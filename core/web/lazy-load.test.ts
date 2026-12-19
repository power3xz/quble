// 동적 로드 - use lazy로 나뉜 def를 RENDER하면 빈 자리를 열고 청크를 받아, 도착하면 그 자리에 그리는지 본다
// (docs/lazy-load.draft.md "런타임").
//
// 픽스처(components/lazy_page.fixture.qubc)의 청크는 다섯이다 - LazyCard, LazyPanel, 둘이 공유하는 LazyBadge,
// LazyPanel 안에서 다시 lazy로 쓰는 LazyInner, 슬롯 콘텐츠를 받는 LazyFrame. LazyCard는 바로 그리는 자리와 @for
// 행마다, LazyPanel은 @if (show) 안, LazyFrame은 @if (framed) 안에 있다. LazyInner는 @if (hosted) 안의 LazySlotHost(lazy
// 아님)에 슬롯 콘텐츠로도 넘긴다.
// 청크 응답은 테스트가 release를 부를 때까지 잡아 두어, 도착 전후를 나눠 본다.

import assert from "node:assert/strict";
import { before, test } from "node:test";
import { decode } from "./decode.ts";
import { resume } from "./resume.ts";
import { compile, type THandlers } from "./runtime.ts";
import { buildFixtureWithChunks } from "./test-helpers/build.ts";
import { mount } from "./test-helpers/dom.ts";
import { renderSsr } from "./test-helpers/ssr.ts";

let fixture: { qubb: Uint8Array; resmap: string[]; chunks: Uint8Array[] };
before(() => {
  fixture = buildFixtureWithChunks("lazy_page");
});

// 루트 props의 leafIndex - 선언 순서대로 스칼라가 앞에 놓인다.
const SHOW = 0;
const TITLE = 1;
const COUNT = 2;
const FRAMED = 3;
const HOSTED = 4;

// 청크 요청을 기록하고 응답은 release까지 잡아 둔다. failFirst면 청크마다 첫 응답은 실패한다.
const chunkServer = ({ failFirst = false } = {}) => {
  const requested: number[] = [];
  const failed = new Set<number>();
  const waiting: Array<() => void> = [];
  const fetchChunk = (chunk: number) => {
    requested.push(chunk);
    return new Promise<Uint8Array>((resolve, reject) => {
      waiting.push(() => {
        if (failFirst && !failed.has(chunk)) {
          failed.add(chunk);
          reject(new Error(`chunk ${chunk} 실패`));
          return;
        }
        resolve(fixture.chunks[chunk]);
      });
    });
  };
  // 지금 잡혀 있는 응답을 모두 보내고, 그 응답으로 이어진 일(설치, 그리기)이 끝나기를 기다린다. 그사이에 새로
  // 생긴 요청(중첩 lazy)은 다음 release가 보낸다.
  const release = async () => {
    for (const send of waiting.splice(0)) {
      send();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { fetchChunk, requested, release };
};

type TServer = ReturnType<typeof chunkServer>;

const DATA = { show: false, title: "t", count: 1, framed: false, hosted: false, rows: [] as string[] };

const start = (server: TServer, data: Partial<typeof DATA> = {}, handlers: THandlers = {}) => {
  const blueprint = compile(fixture.qubb, fixture.resmap, server.fetchChunk)(0);
  const inst = blueprint({ ...DATA, ...data }, handlers);
  const host = mount(inst);
  return { blueprint, inst, host };
};

const textsOf = (root: ParentNode, selector: string) =>
  [...root.querySelectorAll(selector)].map((node) => node.textContent);

// console.error를 잠시 가로채 부른 인자를 모은다.
const captureErrors = () => {
  const errors: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args);
  };
  return { errors, restore: () => (console.error = original) };
};

test("처음에는 빈 자리이고, 청크가 도착하면 하위 컴포넌트까지 그려진다", async () => {
  const server = chunkServer();
  const { host } = start(server, { title: "hello" });
  assert.equal(host.querySelector(".card"), null, "도착 전에는 빈 자리");
  assert.equal(new Set(server.requested).size, 2, "LazyCard와 공유 청크(LazyBadge)를 받는다");

  await server.release();
  assert.deepEqual(textsOf(host, ".card"), ["hellocard"]);
  assert.deepEqual(textsOf(host, ".card .badge"), ["card"]);
});

test("비활성 @if 안의 lazy는 켜기 전까지 청크를 요청하지 않는다", async () => {
  const server = chunkServer();
  const { inst, host } = start(server, { show: false });
  await server.release();
  assert.equal(server.requested.length, 2, "LazyCard 쪽만 요청");

  inst.store.set(SHOW, true);
  assert.equal(server.requested.length, 3, "켜면 LazyPanel 청크만 더 요청 - 공유 청크는 이미 받았다");
  assert.equal(host.querySelector(".panel"), null);
  await server.release();
  assert.deepEqual(textsOf(host, ".panel .badge"), ["panel"]);
});

test("중첩 lazy는 바깥 청크가 도착한 뒤 자기 청크를 받는다", async () => {
  const server = chunkServer();
  const { host } = start(server, { show: true, count: 5 });
  await server.release();
  assert.notEqual(host.querySelector(".panel"), null, "바깥(LazyPanel)이 그려졌다");
  assert.equal(host.querySelector(".inner"), null, "안쪽(LazyInner)은 아직");
  assert.equal(new Set(server.requested).size, 4, "안쪽 청크를 이제 요청했다");

  await server.release();
  assert.deepEqual(textsOf(host, ".inner"), ["5"]);
});

test("슬롯 콘텐츠는 청크가 도착해 그릴 때 들어가고, 부모 값을 따라가며, 다시 켜도 남는다", async () => {
  const server = chunkServer();
  const { inst, host } = start(server, { framed: true, title: "slot" });
  assert.equal(host.querySelector(".frame"), null);

  await server.release();
  assert.deepEqual(textsOf(host, ".frame .slotted"), ["slot"]);
  inst.store.set(TITLE, "changed");
  assert.deepEqual(textsOf(host, ".frame .slotted"), ["changed"], "콘텐츠의 구독이 붙어 있다");

  inst.store.set(FRAMED, false);
  assert.equal(host.querySelector(".frame"), null);
  inst.store.set(TITLE, "again");
  inst.store.set(FRAMED, true);
  assert.deepEqual(textsOf(host, ".frame .slotted"), ["again"], "꺼진 동안 바뀐 값");
});

test("슬롯 콘텐츠 안의 lazy 컴포넌트는 그 슬롯을 그릴 때 받는다", async () => {
  const server = chunkServer();
  const { inst, host } = start(server, { hosted: false, count: 3 });
  await server.release();
  assert.equal(server.requested.length, 2, "LazyCard 쪽만 요청 - 슬롯을 안 그려 LazyInner는 아직");

  inst.store.set(HOSTED, true);
  assert.equal(server.requested.length, 3, "슬롯을 그리면 LazyInner 청크를 요청한다");
  assert.equal(host.querySelector(".host .inner"), null);
  await server.release();
  assert.deepEqual(textsOf(host, ".host .inner"), ["3"]);
  inst.store.set(COUNT, 4);
  assert.deepEqual(textsOf(host, ".host .inner"), ["4"]);
});

test("같은 청크는 자리, @for 행, 인스턴스가 여럿이어도 한 번만 요청한다", async () => {
  const server = chunkServer();
  const { blueprint, host } = start(server, { rows: ["a", "b", "c"] });
  const second = blueprint({ ...DATA, title: "second" }, {});
  assert.equal(server.requested.length, 2, "자리 넷, 인스턴스 둘이어도 청크 둘을 한 번씩");

  await server.release();
  assert.deepEqual(textsOf(host, ".row .card"), ["acard", "bcard", "ccard"]);
  const secondHost = document.createElement("div");
  secondHost.append(...second.nodes);
  assert.deepEqual(textsOf(secondHost, ".card"), ["secondcard"], "기다리던 다른 인스턴스도 그려진다");

  // 이미 받은 뒤에 만든 인스턴스는 요청 없이 바로 그린다.
  const third = blueprint({ ...DATA, title: "third" }, {});
  const thirdHost = document.createElement("div");
  thirdHost.append(...third.nodes);
  assert.deepEqual(textsOf(thirdHost, ".card"), ["thirdcard"]);
  assert.equal(server.requested.length, 2);
});

test("받는 동안 바뀐 값으로 그리고, 그린 뒤에도 값을 따라간다", async () => {
  const server = chunkServer();
  const { inst, host } = start(server, { title: "old" });
  inst.store.set(TITLE, "new");
  await server.release();
  assert.deepEqual(textsOf(host, ".card"), ["newcard"]);

  inst.store.set(TITLE, "newer");
  assert.deepEqual(textsOf(host, ".card"), ["newercard"]);
});

test("도착 전에 부모 @if가 꺼지면 그리지 않고, 다시 켜면 그때 값으로 그린다", async () => {
  const server = chunkServer();
  const { inst, host } = start(server, { show: true, count: 1 });
  inst.store.set(SHOW, false);
  await server.release();
  assert.equal(host.querySelector(".panel"), null, "꺼진 동안 도착했다");

  inst.store.set(COUNT, 7);
  inst.store.set(SHOW, true);
  assert.deepEqual(textsOf(host, ".panel .badge"), ["panel"], "켜면 그린다");
  await server.release();
  assert.deepEqual(textsOf(host, ".inner"), ["7"], "꺼진 동안 바뀐 값");
});

test("도착 전에 @for 행이 지워지면 그 자리는 그리지 않는다", async () => {
  const server = chunkServer();
  const handlers: THandlers = {
    DEL: (_payload, ctx) => {
      const removeAt = ctx.removeAt as (array: number, index: number) => void;
      removeAt((ctx.props as Record<string, number>).rows, 0);
    },
  };
  const { host } = start(server, { rows: ["a", "b"] }, handlers);
  (host.querySelector(".del") as HTMLButtonElement).click();
  const { errors, restore } = captureErrors();
  await server.release();
  restore();
  assert.deepEqual(textsOf(host, ".row .card"), ["bcard"]);
  assert.deepEqual(errors, []);
});

test("도착 전에 인스턴스를 해체하면 아무것도 그리지 않는다", async () => {
  const server = chunkServer();
  const { inst } = start(server);
  inst.destroy();
  const { errors, restore } = captureErrors();
  await server.release();
  restore();
  assert.deepEqual(errors, []);
});

test("받기에 실패하면 빈 자리로 두고 console.error를 남기며, 다음 RENDER가 다시 요청한다", async () => {
  const server = chunkServer({ failFirst: true });
  const { blueprint, host } = start(server);
  const { errors, restore } = captureErrors();
  await server.release();
  restore();
  assert.equal(host.querySelector(".card"), null);
  assert.equal(errors.length, 1, "lazy 자리 하나에 한 번");

  const again = blueprint({ ...DATA, title: "again" }, {});
  assert.equal(server.requested.length, 4, "실패한 청크를 다시 요청한다");
  await server.release();
  const againHost = document.createElement("div");
  againHost.append(...again.nodes);
  assert.deepEqual(textsOf(againHost, ".card"), ["againcard"]);
});

test("SSR은 lazy 자리까지 그리고, 그린 lazy 컴포넌트가 받을 청크 번호를 낸다", () => {
  const module = decode(fixture.qubb);
  const lazyChunksOf = (...names: string[]) =>
    [
      ...new Set(
        module.defs
          .filter((def) => names.includes(module.constpool[def.nameConstIndex] as string))
          .flatMap((def) => def.lazyChunks),
      ),
    ].sort((a, b) => a - b);
  const host = document.createElement("div");

  const cardOnly = renderSsr("lazy_page", fixture.resmap, DATA);
  host.innerHTML = cardOnly.html;
  assert.deepEqual(textsOf(host, ".card .badge"), ["card"]);
  assert.deepEqual(cardOnly.chunks, lazyChunksOf("LazyCard"), "꺼진 @if 안의 lazy 청크는 빠진다");

  const shown = renderSsr("lazy_page", fixture.resmap, { ...DATA, show: true, count: 9 });
  host.innerHTML = shown.html;
  assert.deepEqual(textsOf(host, ".inner"), ["9"], "중첩 lazy까지 그린다");
  assert.deepEqual(shown.chunks, lazyChunksOf("LazyCard", "LazyPanel", "LazyInner"));
});

// SSR HTML을 문서에 붙인 호스트와, SSR이 그린 lazy 컴포넌트가 받을 청크 번호를 돌려준다.
const ssrHostOf = (data: typeof DATA) => {
  const ssr = renderSsr("lazy_page", fixture.resmap, data);
  const host = document.createElement("div");
  host.innerHTML = ssr.html;
  document.body.replaceChildren(host);
  return { host, ssrChunkNumbers: ssr.chunks };
};

// 청크 번호 -> 청크 파일 바이트. resume에 넘기는 SSR이 사용한 청크다.
const ssrChunksOf = (chunkNumbers: number[]) => new Map(chunkNumbers.map((chunk) => [chunk, fixture.chunks[chunk]]));

test("SSR이 사용한 청크를 넘겨 resume하면 청크를 다시 요청하지 않고 SSR 노드를 그대로 쓴다", () => {
  const data = { ...DATA, show: true, count: 9 };
  const { host, ssrChunkNumbers } = ssrHostOf(data);
  const ssrCard = host.querySelector(".card");
  const ssrInner = host.querySelector(".inner");
  const server = chunkServer();
  const inst = resume(fixture.qubb, fixture.resmap, server.fetchChunk, ssrChunksOf(ssrChunkNumbers))(0)(
    data,
    {},
    {
      resumeFrom: host,
    },
  );
  assert.equal(server.requested.length, 0);
  assert.equal(host.querySelector(".card"), ssrCard, "lazy 자리의 SSR 노드를 그대로 쓴다");
  assert.equal(host.querySelector(".inner"), ssrInner, "중첩 lazy도");

  inst.store.set(COUNT, 10);
  assert.deepEqual(textsOf(host, ".inner"), ["10"]);
});

test("resume한 뒤 SSR 때 꺼져 있던 lazy 자리는 그릴 때 청크를 받는다", async () => {
  const { host, ssrChunkNumbers } = ssrHostOf(DATA);
  const server = chunkServer();
  const inst = resume(fixture.qubb, fixture.resmap, server.fetchChunk, ssrChunksOf(ssrChunkNumbers))(0)(
    DATA,
    {},
    {
      resumeFrom: host,
    },
  );
  inst.store.set(FRAMED, true);
  assert.equal(server.requested.length, 1, "LazyFrame 청크만");
  await server.release();
  assert.deepEqual(textsOf(host, ".frame .slotted"), ["t"]);
});

test("SSR이 사용한 청크 없이 resume하면 어느 컴포넌트의 청크가 없는지 알리고 throw한다", () => {
  const { host } = ssrHostOf(DATA);
  assert.throws(() => resume(fixture.qubb, fixture.resmap)(0)(DATA, {}, { resumeFrom: host }), /LazyCard/);
});

test("도착한 뒤 그린 컴포넌트의 이벤트는 fullname으로 핸들러를 부르고, CSS는 그때 로드된다", async () => {
  const href = fixture.resmap.find((path) => path.includes("lazy_card")) as string;
  for (const link of document.head.querySelectorAll(`link[href="${href}"]`)) {
    link.remove(); // 앞 테스트가 넣은 같은 CSS
  }
  const server = chunkServer();
  const hits: unknown[] = [];
  const { host } = start(server, { title: "click" }, { "LazyCard.HIT": (payload) => hits.push(payload) });
  assert.equal(document.head.querySelector(`link[href="${href}"]`), null, "도착 전에는 CSS를 로드하지 않는다");

  await server.release();
  assert.notEqual(document.head.querySelector(`link[href="${href}"]`), null);
  (host.querySelector(".card") as HTMLElement).click();
  assert.deepEqual(hits, [{ title: "click" }]);
});
