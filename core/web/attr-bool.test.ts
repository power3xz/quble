// HTML bool 속성(disabled, checked, hidden)에 bool 값이 오면 false는 속성을 떼고 true는 빈 값으로 붙이는지 본다.
//
// bool 속성은 값과 상관없이 붙어 있으면 켜진 것이라 "false"를 기록하면 켜진다. bool 속성이 아닌
// aria-expanded는 "false" 자체가 뜻을 가져 문자열로 남아야 한다.

import assert from "node:assert/strict";
import { before, test } from "node:test";
import { compile } from "./runtime.ts";
import { buildFixture } from "./test-helpers/build.ts";
import { mount } from "./test-helpers/dom.ts";

let qubb: Uint8Array;
before(() => {
  qubb = buildFixture("attr_bool");
});

const ON_LEAF = 0; // 루트 props의 on

const run = (on: boolean) => {
  const inst = compile(qubb)(0)({ on }, {} as never);
  return { inst, host: mount(inst) };
};

const attrsOf = (host: HTMLElement) => [
  host.querySelector(".btn")?.getAttribute("disabled"),
  host.querySelector(".box")?.getAttribute("checked"),
  host.querySelector(".note")?.getAttribute("hidden"),
  host.querySelector(".menu")?.getAttribute("aria-expanded"),
];

test('false면 bool 속성이 붙지 않고, aria-expanded는 "false"로 붙는다', () => {
  const { host } = run(false);

  assert.deepEqual(attrsOf(host), [null, null, "", "false"]);
});

test('true면 bool 속성이 빈 값으로 붙고, aria-expanded는 "true"로 붙는다', () => {
  const { host } = run(true);

  assert.deepEqual(attrsOf(host), ["", "", null, "true"]);
});

test("false로 갱신하면 붙어 있던 bool 속성이 떨어진다", () => {
  const { inst, host } = run(true);

  inst.store.set(ON_LEAF, false);
  assert.deepEqual(attrsOf(host), [null, null, "", "false"]);
});

test("true로 갱신하면 bool 속성이 다시 붙는다", () => {
  const { inst, host } = run(false);

  inst.store.set(ON_LEAF, true);
  assert.deepEqual(attrsOf(host), ["", "", null, "true"]);
});
