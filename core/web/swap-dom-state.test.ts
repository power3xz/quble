// swapAt에서 DOM 노드가 가진 상태(사용자가 입력한 값, 포커스)가 데이터를 따라가는지 본다. 회차를 옮기면 노드가
// 요소와 함께 가므로 따라가고, 값만 맞바꾸면 노드가 자리에 남아 다른 요소에 붙는다. removeAt은 처음부터 회차를
// 떼는 방식이라 대조군으로 둔다.
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { compile, type THandlers } from "./runtime.ts";
import { buildFixture } from "./test-helpers/build.ts";
import { mount } from "./test-helpers/dom.ts";

let qubb: Uint8Array;
before(() => {
  qubb = buildFixture("swap_dom_state");
});

type TArrayOp = (array: number, ...rest: number[]) => void;

// ADD 버튼 한 번에 op 한 번. swap은 0번과 2번을 맞바꾸고, remove는 0번을 지운다.
const setup = (op: "swap" | "remove") => {
  const handlers: THandlers = {
    ADD: (_d, ctx) => {
      const props = ctx.props as Record<string, number>;
      if (op === "swap") {
        (ctx.swapAt as TArrayOp)(props.tags, 0, 2);
      } else {
        (ctx.removeAt as TArrayOp)(props.tags, 0);
      }
    },
  };
  const host = mount(compile(qubb)(0)({ tags: ["a", "b", "c"] }, handlers));
  const rows = () =>
    [...host.querySelectorAll(".tag")].map((li) => ({
      label: li.querySelector(".val")?.textContent,
      input: (li.querySelector(".inp") as HTMLInputElement).value,
    }));
  const inputs = () => [...host.querySelectorAll(".inp")] as HTMLInputElement[];
  const click = () => (host.querySelector(".add") as HTMLButtonElement).click();
  return { host, rows, inputs, click };
};

test("swap: 사용자가 'a' 행에 입력한 값이 'a'를 따라간다", () => {
  const { rows, inputs, click } = setup("swap");
  inputs()[0].value = "edited-a";
  click();
  assert.deepEqual(rows(), [
    { label: "c", input: "c" },
    { label: "b", input: "b" },
    { label: "a", input: "edited-a" },
  ]);
});

test("swap: 포커스가 'a' 행을 따라간다", () => {
  const { host, inputs, click } = setup("swap");
  inputs()[0].focus();
  click();
  const focused = host.ownerDocument.activeElement as HTMLElement;
  assert.equal(focused.closest(".tag")?.querySelector(".val")?.textContent, "a");
});

test("removeAt: 'b' 행에 입력한 값이 'b'에 남는다(대조군)", () => {
  const { rows, inputs, click } = setup("remove");
  inputs()[1].value = "edited-b";
  click();
  assert.deepEqual(rows(), [
    { label: "b", input: "edited-b" },
    { label: "c", input: "c" },
  ]);
});
