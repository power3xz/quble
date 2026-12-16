// 식 평가의 LoadInput - 식 층이 입력 식의 값을 먼저 모아 inputValues로 넘기고, LoadInput i는 inputValues[i]를 올린다.

import assert from "node:assert/strict";
import { test } from "node:test";
import { ExprEvaluator, SKIP_NOTHING } from "./expr-eval.ts";
import {
  EXPR_ADD,
  EXPR_CONST_IF,
  EXPR_JOIN,
  EXPR_LOAD_CONST,
  EXPR_LOAD_FALSE,
  EXPR_LOAD_INPUT,
  EXPR_LOAD_TRUE,
  EXPR_LOAD_VAR,
  EXPR_MUL,
  EXPR_SUB,
} from "./expr-opcode.ts";
import { createLeafStoreSubject } from "./leaf-store.ts";
import { Pool } from "./pool-allocator.ts";
import { STORE } from "./scope.ts";

const load = (slot: number) => [EXPR_LOAD_VAR, slot, 0];
const loadInput = (inputPosition: number) => [EXPR_LOAD_INPUT, inputPosition];

// 슬롯 0~2가 leaf 0~2를 읽는다. leaf 값은 a = 10, b = 20, c = 30.
const pairs = [STORE, 0, STORE, 1, STORE, 2];

const evaluatorOf = (exprBytes: Uint8Array[]) =>
  new ExprEvaluator([], exprBytes, createLeafStoreSubject([10, 20, 30]), new Pool());

// 상수풀 번호 0~4: "a", "b", "", " ", "danger"
const CONSTS = ["a", "b", "", " ", "danger"];
const loadConst = (index: number) => [EXPR_LOAD_CONST, index, 0];
const join = [EXPR_JOIN, 3, 0]; // 구분자 " "
const constIf = [EXPR_CONST_IF, 4, 0]; // "danger"

// 식 하나를 상수풀 CONSTS로 평가한다. 슬롯은 읽지 않는다.
const runWithConsts = (parts: number[][]) => {
  const expr = Uint8Array.from(parts.flat());
  const evaluator = new ExprEvaluator(CONSTS, [expr], createLeafStoreSubject([]), new Pool());
  return evaluator.runExpr(expr, [], null, null, SKIP_NOTHING, null, []);
};

test("JOIN은 두 문자열을 구분자로 잇고, 한쪽이 비면 다른 쪽을 그대로 올린다", () => {
  assert.equal(runWithConsts([loadConst(0), loadConst(1), join]), "a b");
  assert.equal(runWithConsts([loadConst(2), loadConst(1), join]), "b");
  assert.equal(runWithConsts([loadConst(0), loadConst(2), join]), "a");
  assert.equal(runWithConsts([loadConst(2), loadConst(2), join]), "");
});

test("JOIN을 이어도 빈 값 사이에 구분자가 겹치지 않는다", () => {
  // ["a", "", "", "b"] -> "a b"
  assert.equal(runWithConsts([loadConst(0), loadConst(2), join, loadConst(2), join, loadConst(1), join]), "a b");
});

test("CONST_IF는 true면 상수를, false면 빈 문자열을 올린다", () => {
  assert.equal(runWithConsts([[EXPR_LOAD_TRUE], constIf]), "danger");
  assert.equal(runWithConsts([[EXPR_LOAD_FALSE], constIf]), "");
});

test("조건이 거짓인 CONST_IF는 JOIN에서 건너뛴다", () => {
  // ["a", "danger": false] -> "a", ["a", "danger": true] -> "a danger"
  assert.equal(runWithConsts([loadConst(0), [EXPR_LOAD_FALSE], constIf, join]), "a");
  assert.equal(runWithConsts([loadConst(0), [EXPR_LOAD_TRUE], constIf, join]), "a danger");
});

test("LoadInput i는 inputValues[i]를 올린다", () => {
  const expr = new Uint8Array([...loadInput(0), ...loadInput(1), EXPR_SUB]); // #0 - #1
  const evaluator = evaluatorOf([expr]);
  assert.equal(evaluator.runExpr(expr, pairs, null, null, SKIP_NOTHING, null, [10, 3]), 7); // 10 - 3
});

test("같은 입력을 두 번 읽으면 두 번 모두 같은 inputValues[i]를 올린다", () => {
  const expr = new Uint8Array([...loadInput(0), ...loadInput(0), EXPR_ADD]); // #0 + #0
  const evaluator = evaluatorOf([expr]);
  assert.equal(evaluator.runExpr(expr, pairs, null, null, SKIP_NOTHING, null, [4]), 8);
});

test("LoadInput은 trigger지만 store 칸을 읽지 않아 그 자리의 leafIndex는 -1이다", () => {
  // (a + b) * (c - #0). trigger는 a, b, c, #0 넷이다.
  const expr = new Uint8Array([...load(0), ...load(1), EXPR_ADD, ...load(2), ...loadInput(0), EXPR_SUB, EXPR_MUL]);
  const evaluator = evaluatorOf([expr]);
  const table = evaluator.skipTable(0);
  const cache = new Array(table.opCount);
  // 호출하는 쪽이 trigger 수 길이로 잡아 -1로 채워 넘긴다(그래프의 evaluateCalc와 같다).
  const triggerNumberToLeafIndex = new Array(table.triggerNumberToInstrPoses.length).fill(-1);
  const value = evaluator.evalExpr(expr, pairs, table, cache, [5], triggerNumberToLeafIndex);
  assert.equal(value, 750); // (10 + 20) * (30 - 5)
  assert.deepEqual(triggerNumberToLeafIndex, [0, 1, 2, -1]); // a, b, c가 읽은 leafIndex와 #0
});
