// 인덱스 접근 식이 더 이상 읽지 않는 leaf로 가는 leaf 간선을 실제로 지우는지.
//
// 화면으로는 가릴 수 없다 - 남은 간선은 그 leaf가 바뀔 때 불필요한 평가를 부를 뿐 값은 같다. 그래서 그래프의
// leaf 간선(leafReadersOf)에서 leaf마다 읽는 노드가 있는지 본다. 식이 `${rows[cursor].title}` 하나뿐이라 남은
// 간선이 곧 이 식의 간선이다.

import assert from "node:assert/strict";
import { before, test } from "node:test";
import { resume } from "./resume-entry.ts";
import { compile, type THandlers } from "./runtime.ts";
import { buildFixture } from "./test-helpers/build.ts";
import { mount } from "./test-helpers/dom.ts";
import { renderSsr } from "./test-helpers/ssr.ts";

let qubb: Uint8Array;
before(() => {
  qubb = buildFixture("expr_index_leaf_edge");
});

// props 선언 순서가 곧 고정부 leafIndex. 0=rows 1=cursor 2=show. rows 요소는 {title} 1 leaf라 요소 i = 3 + i.
const ROWS = 0;
const CURSOR = 1;
const SHOW = 2;
const titleLeaf = (i: number) => 3 + i;

const handlers: THandlers = {
  REMOVE_FIRST_ROW: (_d, ctx) => {
    const removeAt = ctx.removeAt as (a: unknown, i: number) => void;
    removeAt((ctx.store as Record<string, unknown>).rows, 0);
  },
};

// hasLeafReader(leafIndex)는 그 leaf에서 나가는 leaf 간선이 있는지 그래프에서 본다. text()는 `@if (show)`
// 본문의 글이다.
const instantiate = () => {
  const inst = compile(qubb)(0)(
    { rows: [{ title: "A" }, { title: "B" }, { title: "C" }], cursor: 0, show: true },
    handlers,
  );
  const host = mount(inst);
  return {
    hasLeafReader: (leafIndex: number) => inst.runtimeGraph.leafReadersOf(leafIndex) !== undefined,
    set: (leafIndex: number, v: unknown) => inst.store.set(leafIndex, v),
    removeFirstRow: () => (host.querySelector(".remove-first-row") as HTMLButtonElement).click(),
    text: () => host.querySelector(".shown")?.textContent,
  };
};

test("인덱스가 바뀌면 전에 읽던 leaf의 leaf 간선을 지우고 새 leaf에 건다", () => {
  const { hasLeafReader, set } = instantiate();
  assert.equal(hasLeafReader(titleLeaf(0)), true, "처음에는 A의 title leaf에 leaf 간선이 있다");

  set(CURSOR, 1);

  assert.equal(hasLeafReader(titleLeaf(0)), false, "A의 title leaf 간선을 지운다");
  assert.equal(hasLeafReader(titleLeaf(1)), true, "B의 title leaf에 건다");
  assert.equal(hasLeafReader(CURSOR), true, "cursor leaf 간선은 그대로다");
});

test("앞 요소가 제거되면 빠진 요소의 leaf 간선을 지우고 당겨진 요소의 leaf에 건다", () => {
  const { hasLeafReader, removeFirstRow } = instantiate();
  removeFirstRow();
  assert.equal(hasLeafReader(titleLeaf(0)), false, "빠진 A의 title leaf 간선을 지운다");
  assert.equal(hasLeafReader(titleLeaf(1)), true, "당겨진 B의 title leaf에 건다");
  assert.equal(hasLeafReader(ROWS), true, "배열 필드 leaf 간선은 그대로다");
});

test("leaf 간선을 옮긴 뒤 가지가 꺼져도 옮긴 leaf 간선은 남는다", () => {
  const { hasLeafReader, set } = instantiate();
  set(CURSOR, 1);
  set(SHOW, false);
  assert.equal(hasLeafReader(titleLeaf(1)), true, "옮긴 B의 title leaf 간선이 남는다");
  assert.equal(hasLeafReader(titleLeaf(0)), false, "A의 title leaf 간선은 지워진 채다");
  assert.equal(hasLeafReader(ROWS), true, "배열 필드 leaf 간선이 남는다");
  assert.equal(hasLeafReader(CURSOR), true, "cursor leaf 간선이 남는다");
});

test("가지가 꺼진 동안 인덱스가 바뀌면 leaf 간선을 옮기지 않고, 다시 켜질 때 옮긴다", () => {
  const { hasLeafReader, set, text } = instantiate();
  set(SHOW, false);
  set(CURSOR, 2);
  assert.equal(hasLeafReader(titleLeaf(0)), true, "식을 평가하지 않아 A의 title leaf 간선이 남는다");
  assert.equal(hasLeafReader(titleLeaf(2)), false);

  set(SHOW, true);

  assert.equal(hasLeafReader(titleLeaf(0)), false, "A의 title leaf 간선을 지운다");
  assert.equal(hasLeafReader(titleLeaf(2)), true, "C의 title leaf에 건다");
  assert.equal(text(), "C");
});

test("SSR에서 resume해도 가지가 꺼진 동안 인덱스가 바뀌면 다시 켜질 때 바뀐 요소의 글을 보인다", () => {
  const data = { rows: [{ title: "A" }, { title: "B" }, { title: "C" }], cursor: 0, show: true };
  const host = document.createElement("div");
  host.innerHTML = renderSsr("expr_index_leaf_edge", [], data).html;
  const inst = resume(qubb, host, { data, handlers });
  inst.update({ show: false });
  inst.update({ cursor: 2 });

  inst.update({ show: true });

  assert.equal(host.querySelector(".shown")?.textContent, "C");
  inst.destroy();
});
