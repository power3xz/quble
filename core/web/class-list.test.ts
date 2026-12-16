// class 배열에 string 식과 조건부 class를 섞는다(class={["box", extra, "on": on]}).
//
// 확인할 것은 (1) 빈 값은 건너뛰고 공백 하나로 잇는가 (2) 배열이 읽는 칸 어느 것이 바뀌어도 class가
// 따라오는가 (3) @for 안에서 회차마다 자기 값으로 붙는가.

import assert from "node:assert/strict";
import { before, test } from "node:test";
import { compile } from "./runtime.ts";
import { buildFixture } from "./test-helpers/build.ts";
import { mount } from "./test-helpers/dom.ts";

let qubb: Uint8Array;
before(() => {
  qubb = buildFixture("class_list");
});

// props 선언 순서가 곧 leafIndex. rows는 배열이라 칸 하나(arrayInfoIndex).
const LEAF = { extra: 0, on: 1, count: 2, selected: 3 } as const;

const run = () => {
  const props = {
    extra: "",
    on: false,
    count: 0,
    selected: 2,
    rows: [
      { id: 1, cls: "" },
      { id: 2, cls: "odd" },
    ],
  };
  const inst = compile(qubb)(0)(props, {} as never);
  const host = mount(inst);
  return {
    boxClass: () => (host.querySelector("div") as HTMLElement).className,
    itemClasses: () => [...host.querySelectorAll("li")].map((li) => li.className),
    set: (leafIndex: number, v: unknown) => inst.store.set(leafIndex, v),
  };
};

test("빈 값과 거짓인 조건부 class는 건너뛴다", () => {
  const { boxClass } = run();
  assert.equal(boxClass(), "box");
});

test("배열이 읽는 칸이 바뀌면 class가 따라온다", () => {
  const { boxClass, set } = run();
  set(LEAF.on, true);
  assert.equal(boxClass(), "box on");
  set(LEAF.extra, "wide");
  assert.equal(boxClass(), "box wide on");
  set(LEAF.count, 2);
  assert.equal(boxClass(), "box wide on many");
  set(LEAF.on, false);
  set(LEAF.extra, "");
  assert.equal(boxClass(), "box many");
});

test("@for 안에서 회차마다 자기 값으로 붙고, 바깥 칸이 바뀌면 회차 모두 따라온다", () => {
  const { itemClasses, set } = run();
  assert.deepEqual(itemClasses(), ["item", "item odd sel"]);
  set(LEAF.selected, 1);
  assert.deepEqual(itemClasses(), ["item sel", "item odd"]);
});
