// 배열 요소 자리 맞바꾸기(swapAt) - i번째와 j번째 회차를 DOM에서 옮긴다. 값은 옮기지 않는다 - 회차가 자기
// 요소 leaf와 구독을 그대로 들고 가므로, 입력값과 포커스처럼 DOM 노드가 가진 상태도 요소를 따라간다.
//
// 회차는 자기 인덱스 leaf도 들고 가고, 그 leaf에 새 자리 번호를 set한다. 그래서 swap 뒤에도 0번 자리의 회차는
// 0을 표시한다. 요소가 배열을 품으면 안쪽 회차도 행과 함께 옮겨 가 만들거나 지우지 않는다.

import assert from "node:assert/strict";
import { before, test } from "node:test";
import { compile, type THandlers } from "./runtime.ts";
import { buildFixture } from "./test-helpers/build.ts";
import { mount } from "./test-helpers/dom.ts";

let scalarQubb: Uint8Array;
let objQubb: Uint8Array;
let nestedQubb: Uint8Array;
before(() => {
  scalarQubb = buildFixture("for_array_index_del");
  objQubb = buildFixture("for_array_push_obj");
  nestedQubb = buildFixture("for_nested_index_del");
});

type TSwap = (arrayLeafIndex: number, i: number, j: number) => void;

// 두 노드 목록이 같은 노드를 같은 순서로 든다. assert.deepEqual은 노드를 구조로 비교해 다른 노드도 같다고 본다.
const assertSameNodes = (actual: Element[], expected: Element[], message: string) => {
  assert.equal(actual.length, expected.length, message);
  for (let k = 0; k < actual.length; k++) {
    assert.equal(actual[k], expected[k], `${message} - ${k}번`);
  }
};

// ── 스칼라 배열 ──────────────────────────────────────────────────
// for_array_index_del은 각 행에 인덱스(${i})와 값(${tag})을 나란히 표시한다 - 자리 번호는 그대로고
// 요소의 순서만 바뀌는 것을 한 화면에서 본다. ADD 버튼 하나가 유일한 @for 밖 진입점이라 거기에 swap을 매단다.

const rows = (host: ParentNode) =>
  [...host.querySelectorAll(".tag")].map(
    (li) => `${li.querySelector(".idx")?.textContent}:${li.querySelector(".val")?.textContent}`,
  );

// ADD 버튼 한 번에 swap 한 번 - 핸들러 안에서만 배열을 만질 수 있어서다(array-index.test.ts와 같은 결).
const scalarFixture = (tags: string[], i: number, j: number) => {
  const handlers: THandlers = {
    ADD: (_d, ctx) => {
      const swapAt = ctx.swapAt as TSwap;
      const props = ctx.props as Record<string, number>;
      swapAt(props.tags, i, j);
    },
  };
  const inst = compile(scalarQubb)(0)({ tags }, handlers);
  const host = mount(inst);
  return { host, swap: () => (host.querySelector(".add") as HTMLButtonElement).click() };
};

test("스칼라 배열: 두 요소의 자리가 서로 바뀐다", () => {
  const { host, swap } = scalarFixture(["a", "b", "c"], 0, 2);
  swap();
  assert.deepEqual(rows(host), ["0:c", "1:b", "2:a"], "a<->c");
});

// 회차가 들고 간 인덱스 leaf에 새 자리 번호를 set해, 표시는 자리 번호 그대로다.
test("스칼라 배열: 자리 번호(${i})는 swap을 따라가지 않는다", () => {
  const { host, swap } = scalarFixture(["a", "b", "c"], 0, 1);
  swap();
  const indices = [...host.querySelectorAll(".tag")].map((li) => li.querySelector(".idx")?.textContent);
  assert.deepEqual(indices, ["0", "1", "2"], "자리 번호는 그대로");
});

test("스칼라 배열: 이웃 교환", () => {
  const { host, swap } = scalarFixture(["a", "b", "c"], 1, 2);
  swap();
  assert.deepEqual(rows(host), ["0:a", "1:c", "2:b"], "b<->c");
});

// i===j는 같은 칸끼리의 교환이라 값이 제자리에 돌아온다 - 따로 막지 않아도 결과가 같다.
// 걷기가 같은 주소를 두 번 읽고 쓰는 것을 견디는지 본다.
test("스칼라 배열: i===j도 안전하다(같은 칸끼리 교환)", () => {
  const { host, swap } = scalarFixture(["a", "b", "c"], 1, 1);
  swap();
  assert.deepEqual(rows(host), ["0:a", "1:b", "2:c"], "그대로");
});

// 순서를 뒤집어 불러도 같은 결과여야 한다 - swap은 대칭이다.
test("스칼라 배열: 인자 순서를 뒤집어도 같다", () => {
  const { host, swap } = scalarFixture(["a", "b", "c"], 2, 0);
  swap();
  assert.deepEqual(rows(host), ["0:c", "1:b", "2:a"], "swapAt(2,0) == swapAt(0,2)");
});

// 회차를 옮긴다는 것의 직접 확인 - swap 뒤 a와 c의 노드가 자리를 바꾼다. 다시 지었다면 동일성이 깨진다.
test("스칼라 배열: 회차 DOM 노드가 요소를 따라 옮겨 간다(재생성 없음)", () => {
  const { host, swap } = scalarFixture(["a", "b", "c"], 0, 2);
  const [a, b, c] = [...host.querySelectorAll(".tag")];
  swap();
  assertSameNodes([...host.querySelectorAll(".tag")], [c, b, a], "a와 c의 노드가 자리를 바꾼다");
});

// swap 뒤에도 요소 leaf가 살아 있어야 한다 - 두 번 부르면 원래대로 돌아온다.
test("스칼라 배열: 두 번 swap하면 원래대로", () => {
  const { host, swap } = scalarFixture(["a", "b", "c"], 0, 2);
  swap();
  swap();
  assert.deepEqual(rows(host), ["0:a", "1:b", "2:c"], "왕복");
});

// ── 평평한 객체 배열 ─────────────────────────────────────────────
// 요소가 {label,value} 두 칸이라, 한 칸만 옮기는 실수를 잡는다.

const statTexts = (host: ParentNode) => [...host.querySelectorAll(".stat")].map((s) => s.textContent);

const objFixture = (stats: Array<{ label: string; value: string }>, i: number, j: number) => {
  const handlers: THandlers = {
    ADD: (_d, ctx) => {
      const swapAt = ctx.swapAt as TSwap;
      const props = ctx.props as Record<string, number>;
      swapAt(props.stats, i, j);
    },
  };
  const inst = compile(objQubb)(0)({ stats }, handlers);
  const host = mount(inst);
  return { host, swap: () => (host.querySelector(".add") as HTMLButtonElement).click() };
};

test("객체 배열: 요소의 모든 필드가 함께 바뀐다", () => {
  const { host, swap } = objFixture(
    [
      { label: "HP", value: "100" },
      { label: "MP", value: "50" },
    ],
    0,
    1,
  );
  swap();
  assert.deepEqual(statTexts(host), ["MP: 50", "HP: 100"], "label과 value가 짝을 유지한 채 교환");
});

// 필드 하나만 옮기면 여기서 "HP: 50"처럼 섞인 짝이 나온다.
test("객체 배열: 필드가 섞이지 않는다(세 요소 중 양끝 교환)", () => {
  const { host, swap } = objFixture(
    [
      { label: "HP", value: "100" },
      { label: "MP", value: "50" },
      { label: "ATK", value: "12" },
    ],
    0,
    2,
  );
  swap();
  assert.deepEqual(statTexts(host), ["ATK: 12", "MP: 50", "HP: 100"], "가운데는 그대로");
});

// ── 중첩 배열을 품은 요소 ────────────────────────────────────────
// rows: { label, cells: string[] }[] - 요소가 배열을 품는다. 안쪽 @for는 바깥 회차 안에 있어 바깥 회차와 함께
// 옮겨 간다. 안쪽 배열의 길이가 달라도 안쪽 회차를 만들거나 지우지 않는다.

const nestedFixture = (rows: Array<{ label: string; cells: string[] }>, i: number, j: number) => {
  const handlers: THandlers = {
    // 안쪽 @for의 element라 fullname에 두 익명 접미가 붙는다(for-nested-index-del.test.ts와 같은 규칙).
    "[$0][$1].DEL_CELL": (_d, ctx) => {
      const swapAt = ctx.swapAt as TSwap;
      const props = ctx.props as Record<string, number>;
      swapAt(props.rows, i, j);
    },
  };
  const inst = compile(nestedQubb)(0)({ rows }, handlers);
  const host = mount(inst);
  return { host, swap: () => (host.querySelector(".delcell") as HTMLButtonElement).click() };
};

// 각 행을 "라벨[셀들]"로 - 안쪽 인덱스({j})와 값을 함께 본다. 자리 번호가 요소를 따라가지 않는 것을
// 바깥(${i})과 안쪽(${j}) 양쪽에서 확인한다.
const grid = (host: ParentNode) =>
  [...host.querySelectorAll(".row")].map((r) => {
    const cells = [...r.querySelectorAll(".cell")]
      .map((c) => `${c.querySelector(".cellidx")?.textContent}:${c.querySelector(".cellval")?.textContent}`)
      .join(",");
    return `${r.querySelector(".rowidx")?.textContent}:${r.querySelector(".label")?.textContent}[${cells}]`;
  });

test("중첩 배열: 안쪽 길이가 같으면 두 행이 자리를 바꾼다", () => {
  const { host, swap } = nestedFixture(
    [
      { label: "R0", cells: ["a", "b"] },
      { label: "R1", cells: ["c", "d"] },
    ],
    0,
    1,
  );
  swap();
  assert.deepEqual(grid(host), ["0:R1[0:c,1:d]", "1:R0[0:a,1:b]"], "label과 cells가 짝을 유지한 채 교환");
});

// 길이가 다르면 안쪽 @for 회차 수도 따라와야 한다 - 2개짜리 자리가 1개로 줄고, 1개짜리 자리가 2개로 는다.
test("중첩 배열: 안쪽 길이가 다르면 회차 수도 따라온다", () => {
  const { host, swap } = nestedFixture(
    [
      { label: "R0", cells: ["a", "b"] },
      { label: "R1", cells: ["c"] },
    ],
    0,
    1,
  );
  swap();
  assert.deepEqual(grid(host), ["0:R1[0:c]", "1:R0[0:a,1:b]"], "0번은 2->1개, 1번은 1->2개");
});

// 반대 방향(짧은 쪽이 앞) - 꼬리를 옮기는 방향이 뒤집힌다.
test("중첩 배열: 짧은 쪽이 앞에 있어도 된다", () => {
  const { host, swap } = nestedFixture(
    [
      { label: "R0", cells: ["a"] },
      { label: "R1", cells: ["b", "c", "d"] },
    ],
    0,
    1,
  );
  swap();
  assert.deepEqual(grid(host), ["0:R1[0:b,1:c,2:d]", "1:R0[0:a]"], "0번은 1->3개, 1번은 3->1개");
});

// 빈 배열이 끼면 한쪽 회차가 0개가 된다 - 꼬리 전량 이동.
test("중첩 배열: 한쪽이 빈 배열이어도 된다", () => {
  const { host, swap } = nestedFixture(
    [
      { label: "R0", cells: [] },
      { label: "R1", cells: ["a", "b"] },
    ],
    0,
    1,
  );
  swap();
  assert.deepEqual(grid(host), ["0:R1[0:a,1:b]", "1:R0[]"], "0번은 0->2개, 1번은 2->0개");
});

// 두 번 부르면 원래대로 - 꼬리를 옮기는 과정에서 요소를 잃거나 중복하지 않았는지 본다.
test("중첩 배열: 두 번 swap하면 원래대로", () => {
  const { host, swap } = nestedFixture(
    [
      { label: "R0", cells: ["a", "b"] },
      { label: "R1", cells: ["c"] },
    ],
    0,
    1,
  );
  swap();
  swap();
  assert.deepEqual(grid(host), ["0:R0[0:a,1:b]", "1:R1[0:c]"], "왕복");
});

// 바깥 회차 DOM은 다시 만들지 않고 요소를 따라 옮겨 간다.
test("중첩 배열: 바깥 회차 DOM이 재생성 없이 요소를 따라 옮겨 간다", () => {
  const { host, swap } = nestedFixture(
    [
      { label: "R0", cells: ["a", "b"] },
      { label: "R1", cells: ["c"] },
    ],
    0,
    1,
  );
  const [r0, r1] = [...host.querySelectorAll(".row")];
  swap();
  assertSameNodes([...host.querySelectorAll(".row")], [r1, r0], "R0과 R1의 노드가 자리를 바꾼다");
});

// 안쪽 회차 DOM도 재생성 없이 행과 함께 옮겨 간다 - 안쪽 목록의 길이가 달라도 만들거나 지우지 않는다.
test("중첩 배열: 안쪽 회차 DOM이 행과 함께 옮겨 간다", () => {
  const { host, swap } = nestedFixture(
    [
      { label: "R0", cells: ["a", "b"] },
      { label: "R1", cells: ["c"] },
    ],
    0,
    1,
  );
  const cellsOf = (row: number) => [...[...host.querySelectorAll(".row")][row].querySelectorAll(".cell")];
  const r0Cells = cellsOf(0);
  const r1Cells = cellsOf(1);
  swap();
  assertSameNodes(cellsOf(0), r1Cells, "0번 자리에 R1의 셀 노드");
  assertSameNodes(cellsOf(1), r0Cells, "1번 자리에 R0의 셀 노드");
});

// swap 뒤에도 안쪽 배열이 살아 있어야 한다 - 옮겨진 자리에서 제거가 정상 동작하는지.
test("중첩 배열: swap 뒤 안쪽 제거가 정상 동작한다", () => {
  let swapped = false;
  const handlers: THandlers = {
    "[$0][$1].DEL_CELL": (_d, ctx) => {
      const swapAt = ctx.swapAt as TSwap;
      const removeAt = ctx.removeAt as (a: unknown, i: number) => void;
      const props = ctx.props as { rows: Record<number, { cells: unknown }> & number };
      // 첫 클릭은 swap, 그 뒤 클릭은 자기 셀 제거 - 한 이벤트뿐이라 한 핸들러에서 갈라 쓴다.
      if (!swapped) {
        swapped = true;
        swapAt(props.rows, 0, 1);
        return;
      }
      removeAt(props.rows[ctx.$0 as number].cells, ctx.$1 as number);
    },
  };
  const inst = compile(nestedQubb)(0)(
    {
      rows: [
        { label: "R0", cells: ["a", "b"] },
        { label: "R1", cells: ["c"] },
      ],
    },
    handlers,
  );
  const host = mount(inst);
  const cellButton = (row: number, cell: number) =>
    [...[...host.querySelectorAll(".row")][row].querySelectorAll(".cell")][cell].querySelector(
      ".delcell",
    ) as HTMLButtonElement;

  cellButton(0, 0).click(); // swap - 0번 행이 ["c"], 1번 행이 ["a","b"]
  assert.deepEqual(grid(host), ["0:R1[0:c]", "1:R0[0:a,1:b]"], "swap 완료");
  cellButton(1, 0).click(); // 1번 행의 "a" 제거
  assert.deepEqual(grid(host), ["0:R1[0:c]", "1:R0[0:b]"], "옮겨진 자리에서 제거/당김 정상");
});

// ── 회차를 옮길 때의 경계 ────────────────────────────────────────
// swap_node_move의 .main @for는 회차마다 최상위 노드가 여럿(${i}, ${row.title}, @if)이고 끝이 @if라, 회차의 끝
// 노드가 @if가 붙인 노드인 경우를 본다. .copy @for는 같은 배열을 한 번 더 순회한다. .main은 `@if (show)` 안에 있어
// 꺼진 동안 swap할 수 있다. .cur는 @for 밖에서 rows[cursor]로 읽는다.

const ABC = [
  { title: "A", flag: true },
  { title: "B", flag: false },
  { title: "C", flag: true },
];

let moveQubb: Uint8Array;
before(() => {
  moveQubb = buildFixture("swap_node_move");
});

const moveFixture = (i: number, j: number) => {
  const handlers: THandlers = {
    SWAP: (_d, ctx) => {
      const props = ctx.props as Record<string, number>;
      (ctx.swapAt as TSwap)(props.rows, i, j);
    },
  };
  const inst = compile(moveQubb)(0)({ rows: ABC, cursor: 0, show: true }, handlers);
  const host = mount(inst);
  // .main의 자식 요소를 차례대로 "class:글" 하나로 이어 회차 경계와 순서를 함께 본다.
  const main = () =>
    [...(host.querySelector(".main")?.children ?? [])].map((el) => `${el.className}:${el.textContent}`).join(" ");
  const copy = () => [...host.querySelectorAll(".copyrow")];
  return { inst, host, main, copy, swap: () => (host.querySelector(".swap") as HTMLButtonElement).click() };
};

test("회차 이동: 최상위 노드가 여럿이고 끝이 @if인 회차도 통째로 옮겨 간다", () => {
  const { host, main, swap } = moveFixture(0, 2);
  const titleA = host.querySelectorAll(".title")[0];
  swap();
  assert.equal(main(), "idx:0 title:C flag:! idx:1 title:B idx:2 title:A flag:!");
  assert.equal(host.querySelectorAll(".title")[2], titleA, "A의 노드가 2번 자리로 옮겨 간다");
});

test("회차 이동: 이웃한 두 회차", () => {
  const { host, main, swap } = moveFixture(0, 1);
  const [a, b, c] = [...host.querySelectorAll(".title")];
  swap();
  assert.equal(main(), "idx:0 title:B idx:1 title:A flag:! idx:2 title:C flag:!");
  assertSameNodes([...host.querySelectorAll(".title")], [b, a, c], "A와 B의 노드가 자리를 바꾼다");
});

test("회차 이동: 같은 배열을 순회하는 두 번째 @for의 회차도 옮겨 간다", () => {
  const { copy, swap } = moveFixture(0, 2);
  const [a, b, c] = copy();
  swap();
  assertSameNodes(copy(), [c, b, a], "A와 C의 노드가 자리를 바꾼다");
  assert.deepEqual(
    copy().map((li) => li.textContent),
    ["C", "B", "A"],
  );
});

test("회차 이동: @for를 감싼 가지가 꺼진 동안 swap해도 다시 켜면 순서가 맞다", () => {
  const { inst, host, main, swap } = moveFixture(0, 2);
  const [a, b, c] = [...host.querySelectorAll(".title")];
  inst.update({ show: false });
  swap();
  inst.update({ show: true });
  assert.equal(main(), "idx:0 title:C flag:! idx:1 title:B idx:2 title:A flag:!");
  assertSameNodes([...host.querySelectorAll(".title")], [c, b, a], "A와 C의 노드가 자리를 바꾼다");
});

test("회차 이동: @for 밖의 rows[cursor]가 swap 뒤 그 자리의 요소를 읽는다", () => {
  const { host, swap } = moveFixture(0, 2);
  assert.equal(host.querySelector(".cur")?.textContent, "A");
  swap();
  assert.equal(host.querySelector(".cur")?.textContent, "C");
});
