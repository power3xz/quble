// 입력 식의 값이 그대로면 그 값을 받는 계산 식을 다시 세지 않는다. 입력 식을 다시 센 뒤 값을 지난번 값과 비교해,
// 바뀐 입력도 바뀐 leaf도 없으면 계산 식은 지난 값을 그대로 둔다.
//
// 식 바이트와 정적 그래프(입력)를 직접 지어 풀만 검증한다(컴파일러 없이).

import assert from "node:assert/strict";
import { test } from "node:test";
import { ExprEvaluator } from "./expr-eval.ts";
import { ExprInstancePool } from "./expr-layer.ts";
import { EXPR_ADD, EXPR_GT, EXPR_LOAD_INPUT, EXPR_LOAD_SMALL_INT, EXPR_LOAD_VAR, EXPR_MUL } from "./expr-opcode.ts";
import { createLeafStoreSubject } from "./leaf-store.ts";
import { Pool } from "./pool-allocator.ts";
import { STORE } from "./scope.ts";

// LOAD_VAR는 opcode, scope_index, offset이다. 이 파일은 scope 하나에 leaf 하나씩 두어 scope_index로 leaf를 고른다.
const load = (scopeIndex: number) => [EXPR_LOAD_VAR, scopeIndex, 0];
// leaf 0 = a, leaf 1 = b, leaf 2 = 계산 식의 결과.
const A = 0;
const B = 1;
const RESULT = 2;
const PAIRS = [STORE, A, STORE, B];
// 이 파일의 식 인스턴스는 모두 scope 하나(root)에 있다.
const SCOPE_UID = 0;

// 입력 식 #0 = a > 100. a가 120에서 130이 되어도 값은 true 그대로다.
const OVER_LIMIT = new Uint8Array([...load(0), EXPR_LOAD_SMALL_INT, 100, EXPR_GT]);
// 계산 식 #1 = #0 + b. 연산이 하나라 건너뛸 부분식이 없어 cache를 두지 않는다(runFromScratch가 센다).
const PLUS_B = new Uint8Array([EXPR_LOAD_INPUT, 0, ...load(1), EXPR_ADD]);
// 계산 식 #1 = b * 2 + #0. #0만 바뀌면 b * 2를 건너뛸 수 있어 cache를 둔다(runPartial이 센다).
const DOUBLE_B_PLUS = new Uint8Array([...load(1), EXPR_LOAD_SMALL_INT, 2, EXPR_MUL, EXPR_LOAD_INPUT, 0, EXPR_ADD]);

// 입력 식 #0과 그 값을 받는 계산 식 #1의 풀을 만들고, #1을 가지 하나가 든 것처럼 세어 결과 leaf에 연결하고 구독을 건다.
// #1을 셀 때 #0의 인스턴스가 연결되고 구독이 걸린다. runs(bytes)는 그 식 바이트를 센 횟수를 돌려준다.
const build = (calc: Uint8Array) => {
  const store = createLeafStoreSubject([120, 1, 0]);
  const exprBytes = [OVER_LIMIT, calc];
  const pool = new ExprInstancePool(
    new ExprEvaluator([], exprBytes, store, new Pool()),
    store,
    [
      { kind: "calc", inputs: [] },
      { kind: "calc", inputs: [0] },
    ],
    [0, 0],
    new Pool<number>(),
  );
  const calcInstance = pool.create(1, PAIRS, SCOPE_UID);
  pool.graph.addObserver(calcInstance);
  store.write(RESULT, pool.evaluate(calcInstance));
  pool.bindResultLeaf(calcInstance, RESULT);
  pool.subscribeInputs(calcInstance);

  // 처음부터 세기(runFromScratch)와 부분 재평가(runPartial의 reevalExpr)가 모두 runExpr를 거친다.
  const counts = new Map<Uint8Array, number>();
  const { runExpr } = pool.evaluator;
  pool.evaluator.runExpr = (...args) => {
    counts.set(args[0], (counts.get(args[0]) ?? 0) + 1);
    return runExpr(...args);
  };
  return { store, runs: (bytes: Uint8Array) => counts.get(bytes) ?? 0 };
};

test("cache가 없는 계산 식은 입력 식의 값이 그대로면 다시 세지 않는다", () => {
  const { store, runs } = build(PLUS_B);
  assert.equal(store.get(RESULT), 2, "true + 1");

  store.set(A, 130);

  assert.equal(runs(OVER_LIMIT), 1, "입력 식은 a가 바뀌어 다시 센다");
  assert.equal(runs(PLUS_B), 0, "입력 식의 값이 true 그대로라 계산 식은 세지 않는다");
  assert.equal(store.get(RESULT), 2);
});

test("cache가 없는 계산 식은 입력 식의 값이 바뀌면 다시 센다", () => {
  const { store, runs } = build(PLUS_B);

  store.set(A, 50);

  assert.equal(runs(PLUS_B), 1);
  assert.equal(store.get(RESULT), 1, "false + 1");
});

test("cache가 있는 계산 식은 입력 식의 값이 그대로면 다시 세지 않는다", () => {
  const { store, runs } = build(DOUBLE_B_PLUS);
  assert.equal(store.get(RESULT), 3, "1 * 2 + true");

  store.set(A, 130);

  assert.equal(runs(OVER_LIMIT), 1, "입력 식은 a가 바뀌어 다시 센다");
  assert.equal(runs(DOUBLE_B_PLUS), 0, "입력 식의 값이 true 그대로라 계산 식은 세지 않는다");
  assert.equal(store.get(RESULT), 3);
});

test("cache가 있는 계산 식은 입력 식의 값이 바뀌면 다시 센다", () => {
  const { store, runs } = build(DOUBLE_B_PLUS);

  store.set(A, 50);

  assert.equal(runs(DOUBLE_B_PLUS), 1);
  assert.equal(store.get(RESULT), 2, "1 * 2 + false");
});

test("cache가 있는 계산 식은 입력 식의 값이 그대로여도 읽는 leaf가 바뀌면 다시 센다", () => {
  const { store, runs } = build(DOUBLE_B_PLUS);

  // a와 b를 함께 바꾼다. 입력 식의 값은 true 그대로지만 b가 바뀌었다.
  store.batch(() => {
    store.set(A, 130);
    store.set(B, 5);
  });

  assert.equal(runs(DOUBLE_B_PLUS), 1);
  assert.equal(store.get(RESULT), 11, "5 * 2 + true");
});
