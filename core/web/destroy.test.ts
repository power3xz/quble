// destroy - 인스턴스 해체: 붙은 DOM/구독을 블록 재귀로 떼고(detach), 루트 anchor와 document
// 위임 리스너를 제거한다. 리스너 클로저가 인터프리터(store/pool)를 잡아 살려두므로, destroy 없인
// 인스턴스가 GC되지 않는다. 해제 후 클릭은 핸들러를 부르지 않고, 다른 인스턴스는 무손상(격리).

import assert from "node:assert/strict";
import { before, test } from "node:test";
import { compile, type THandlers } from "./runtime.ts";
import { buildFixture } from "./test-helpers/build.ts";
import { mount } from "./test-helpers/dom.ts";

let qubb: Uint8Array;
before(() => {
  qubb = buildFixture("event_toggle");
});

const instantiate = () => {
  let count = 0;
  const handlers: THandlers = { TOGGLE: () => count++ };
  const inst = compile(qubb)(0)({ label: "t", on: "on" }, handlers);
  const host = mount(inst);
  const button = host.querySelector("button") as HTMLButtonElement;
  return { inst, host, button, fired: () => count };
};

test("destroy 후 클릭은 핸들러를 부르지 않는다(위임 리스너 해제)", () => {
  const { inst, button, fired } = instantiate();
  button.click();
  assert.equal(fired(), 1, "destroy 전엔 발화");
  inst.destroy();
  button.click();
  assert.equal(fired(), 1, "destroy 후엔 발화 없음");
});

test("destroy 후 인스턴스는 떼어진 노드와 블록/배열 풀을 붙들지 않는다", () => {
  const { inst } = instantiate();
  assert.notEqual(inst.nodes.length, 0, "destroy 전엔 루트 노드가 있다");
  assert.notEqual(inst.blockPool.entries.length, 0, "destroy 전엔 블록이 있다");
  assert.notEqual(inst.store.get(0), undefined, "destroy 전엔 store에 값이 있다");
  inst.destroy();
  assert.equal(inst.nodes.length, 0);
  assert.equal(inst.store, null, "destroy 후 인스턴스는 store를 놓는다");
  assert.equal(inst.blockPool, null);
  assert.equal(inst.arrayPool, null);
});

test("destroy를 두 번 불러도 예외를 throw하지 않는다", () => {
  const { inst, host } = instantiate();
  inst.destroy();
  assert.doesNotThrow(() => inst.destroy());
  assert.equal(host.childNodes.length, 0);
});

test("destroy가 인스턴스 DOM을 전부 뗀다(anchor 포함)", () => {
  const { inst, host } = instantiate();
  assert.notEqual(host.querySelector("button"), null, "destroy 전엔 DOM 존재");
  inst.destroy();
  assert.equal(host.childNodes.length, 0, "destroy 후 host가 빈다");
});

test("두 인스턴스가 살아 있으면 클릭은 그 element를 바인딩한 인스턴스만 발화한다(격리)", () => {
  // 위임 리스너는 둘 다 document에 있다 - 각자 자기 키로 심은 바인딩만 읽어야 남의 element를 통과한다.
  const a = instantiate();
  const b = instantiate();
  document.body.append(a.host); // mount가 body를 비워 떨어진 a를 다시 붙인다
  b.button.click();
  assert.equal(b.fired(), 1, "b 발화");
  assert.equal(a.fired(), 0, "a는 b의 element를 통과");
  a.button.click();
  assert.equal(a.fired(), 1, "a 발화");
  assert.equal(b.fired(), 1, "b는 a의 element를 통과");
});

test("한 인스턴스의 destroy는 다른 인스턴스에 영향 없다(격리)", () => {
  const a = instantiate();
  const b = instantiate();
  a.inst.destroy();
  b.button.click();
  assert.equal(b.fired(), 1, "b는 여전히 발화");
  assert.equal(a.fired(), 0, "a는 발화 없음");
});
