// 식 인스턴스 풀 - 식 인스턴스를 만들고 평가한다. 그래프를 모른다 - 평가할 때 필요한 것(입력 값, 바뀐 자리, 지난 값)은
// 인자로 받고, 평가한 값은 반환값으로, 읽은 leaf는 인자로 받은 배열로 돌려준다.
//
// 식 바이트와 스코프를 직접 지어 풀의 함수를 인자와 반환값으로만 검증한다(컴파일러 없이). store는 식이 leaf를 읽고 결과
// leaf에 기록하는 데만 쓴다.

import assert from "node:assert/strict";
import { test } from "node:test";
import { FV_CONST, FV_EXPR, type TExprInputs } from "./decode.ts";
import { ExprEvaluator } from "./expr-eval.ts";
import { EXPR_KIND_CALC, EXPR_KIND_TERNARY, ExprInstancePool, NOT_SHARED } from "./expr-layer.ts";
import { EXPR_ADD, EXPR_LOAD_INPUT, EXPR_LOAD_VAR, EXPR_MUL, EXPR_SUB } from "./expr-opcode.ts";
import { createLeafStoreSubject, type LeafStoreSubject } from "./leaf-store.ts";
import { Pool } from "./pool-allocator.ts";
import { STORE } from "./scope.ts";
import { NO_PARENT_SCOPE_UID, type TScopeParentPool } from "./scope-uid.ts";

const load = (slot: number) => [EXPR_LOAD_VAR, slot, 0];

// 삼항 피연산자의 태그. decode.ts가 내놓지 않는 FV_SCOPE(scope 슬롯을 읽는 피연산자)다.
const FV_SCOPE = 0;

// a + b. 연산이 하나라 건너뛸 부분식이 없다.
const SUM = new Uint8Array([...load(0), ...load(1), EXPR_ADD]);
// (a + b) * (c - d). c나 d만 바뀌면 (a + b)를 건너뛸 수 있다.
const PRODUCT = new Uint8Array([...load(0), ...load(1), EXPR_ADD, ...load(2), ...load(3), EXPR_SUB, EXPR_MUL]);
// 이 파일의 식 인스턴스는 대개 scope 하나(root)에 있다.
const SCOPE_UID = 0;

// 식 바이트로 풀을 만든다. 식의 입력은 exprInputs(없으면 모두 입력이 없는 계산 식), level은 levels(없으면 모두 0)다.
const poolOf = (
  store: LeafStoreSubject,
  exprBytes: Uint8Array[],
  exprInputs: TExprInputs[] = exprBytes.map(() => ({ kind: "calc", inputs: [] })),
  options: { constpool?: (string | number | boolean)[]; levels?: number[]; scopeParentPool?: TScopeParentPool } = {},
) =>
  new ExprInstancePool(
    new ExprEvaluator(options.constpool ?? [], exprBytes, store, new Pool()),
    store,
    exprInputs,
    options.levels ?? exprBytes.map(() => 0),
    options.scopeParentPool ?? new Pool<number>(),
  );

// 식 바이트를 실행한 횟수. 처음부터 평가와 부분 재평가가 모두 runExpr를 거친다.
const countRuns = (pool: ExprInstancePool) => {
  const { runExpr } = pool.evaluator;
  let runs = 0;
  pool.evaluator.runExpr = (...args) => {
    runs++;
    return runExpr(...args);
  };
  return () => runs;
};

// 계산 식 인스턴스를 만들어 처음 평가한다(그래프의 evaluateCalc와 같다). 인스턴스 번호, 평가한 값, 읽은 leaf를 돌려준다.
const evaluated = (pool: ExprInstancePool, globalExprIndex: number, pairs: number[]) => {
  const exprInstanceIndex = pool.create(globalExprIndex, pairs, SCOPE_UID);
  const leaves = new Array(pool.triggerCountOf(exprInstanceIndex)).fill(-1);
  const value = pool.evaluate(exprInstanceIndex, leaves);
  return { exprInstanceIndex, value, leaves };
};

test("create는 인스턴스를 scope와 함께 만들고 평가하지 않는다", () => {
  const pool = poolOf(createLeafStoreSubject([1, 2]), [SUM]);
  const runs = countRuns(pool);

  const exprInstanceIndex = pool.create(0, [STORE, 0, STORE, 1], 7);

  assert.equal(pool.pool.entries[exprInstanceIndex].scopeUid, 7);
  assert.equal(pool.resultLeafOf(exprInstanceIndex), undefined);
  assert.equal(runs(), 0);
});

test("건너뛸 부분식이 없는 계산 식은 cache를 두지 않고, 있는 식은 둔다", () => {
  const pool = poolOf(createLeafStoreSubject([1, 2, 5, 3]), [SUM, PRODUCT]);

  const sum = pool.create(0, [STORE, 0, STORE, 1], SCOPE_UID);
  const product = pool.create(1, [STORE, 0, STORE, 1, STORE, 2, STORE, 3], SCOPE_UID);

  assert.equal(pool.pool.entries[sum].cache, null);
  assert.notEqual(pool.pool.entries[product].cache, null);
});

test("evaluate는 평가한 값을 돌려주고, trigger마다 읽은 leafIndex를 받은 배열의 trigger 번호 자리에 넣는다", () => {
  const pool = poolOf(createLeafStoreSubject([1, 2]), [SUM]);

  const { value, leaves } = evaluated(pool, 0, [STORE, 0, STORE, 1]);

  assert.equal(value, 3);
  assert.deepEqual(leaves, [0, 1]);
});

test("cache가 없는 식도 두 trigger가 같은 leaf를 읽으면 두 자리에 같은 leafIndex를 넣는다", () => {
  // a + b에서 a와 b 슬롯이 모두 leaf 0을 가리킨다(부모가 같은 leaf를 두 prop으로 넘긴 경우).
  const pool = poolOf(createLeafStoreSubject([1]), [SUM]);

  const { exprInstanceIndex, value, leaves } = evaluated(pool, 0, [STORE, 0, STORE, 0]);

  assert.equal(pool.pool.entries[exprInstanceIndex].cache, null, "건너뛸 부분식이 없는 식이다");
  assert.equal(value, 2);
  assert.deepEqual(leaves, [0, 0]);
});

test("reevaluate는 바뀐 leaf 자리도 바뀐 입력 자리도 없으면 평가하지 않고 지난 값을 돌려준다", () => {
  const pool = poolOf(createLeafStoreSubject([1, 2]), [SUM]);
  const { exprInstanceIndex } = evaluated(pool, 0, [STORE, 0, STORE, 1]);
  const runs = countRuns(pool);

  const value = pool.reevaluate(exprInstanceIndex, 0, 0, "지난 값", []);

  assert.equal(value, "지난 값");
  assert.equal(runs(), 0);
});

test("reevaluate는 cache가 없는 식을 처음부터 다시 평가한다", () => {
  const store = createLeafStoreSubject([1, 2]);
  const pool = poolOf(store, [SUM]);
  const { exprInstanceIndex } = evaluated(pool, 0, [STORE, 0, STORE, 1]);
  store.write(0, 10);

  assert.equal(pool.reevaluate(exprInstanceIndex, 0b01, 0, 3, []), 12);
});

test("reevaluate는 cache가 있는 식에서 바뀐 trigger가 든 부분식만 다시 평가한다", () => {
  // c(trigger 2)만 바뀌었다고 넘긴다. 알리지 않고 a도 바꿔, (a + b)를 cache에서 꺼내는지 본다.
  const store = createLeafStoreSubject([1, 2, 5, 3]);
  const pool = poolOf(store, [PRODUCT]);
  const { exprInstanceIndex, value } = evaluated(pool, 0, [STORE, 0, STORE, 1, STORE, 2, STORE, 3]);
  assert.equal(value, 6);
  store.write(2, 7);
  store.write(0, 100);

  assert.equal(pool.reevaluate(exprInstanceIndex, 1 << 2, 0, value, []), 12, "(1 + 2) * (7 - 3)");
});

test("setInputValue는 입력 자리의 값이 지난 값과 다를 때만 true다", () => {
  // 식 #1 = #0 + #0. 입력 자리 0에 식 #0의 값이 들어간다.
  const pool = poolOf(
    createLeafStoreSubject([]),
    [new Uint8Array(load(0)), new Uint8Array([EXPR_LOAD_INPUT, 0, EXPR_LOAD_INPUT, 0, EXPR_ADD])],
    [
      { kind: "calc", inputs: [] },
      { kind: "calc", inputs: [0] },
    ],
  );
  const exprInstanceIndex = pool.create(1, [], SCOPE_UID);

  assert.equal(pool.setInputValue(exprInstanceIndex, 0, 5), true);
  assert.equal(pool.setInputValue(exprInstanceIndex, 0, 5), false);
  assert.equal(pool.setInputValue(exprInstanceIndex, 0, Number.NaN), true);
  assert.equal(pool.setInputValue(exprInstanceIndex, 0, Number.NaN), false, "NaN이 그대로면 같다");
  assert.equal(pool.evaluate(exprInstanceIndex, []), Number.NaN, "담은 입력 값으로 평가한다");
});

test("writeResult는 연결한 결과 leaf에 기록하고 통지하지 않는다", () => {
  const store = createLeafStoreSubject([1, 2, 0]);
  const pool = poolOf(store, [SUM]);
  const exprInstanceIndex = pool.create(0, [STORE, 0, STORE, 1], SCOPE_UID);
  pool.bindResultLeaf(exprInstanceIndex, 2);
  const notified: unknown[] = [];
  store.subscribe(2, (value) => notified.push(value));

  pool.writeResult(exprInstanceIndex, 9);

  assert.equal(store.get(2), 9);
  assert.deepEqual(notified, []);
});

test("writeResult는 결과 leaf를 연결하기 전이면 기록하지 않는다", () => {
  const store = createLeafStoreSubject([1, 2, 0]);
  const pool = poolOf(store, [SUM]);
  const exprInstanceIndex = pool.create(0, [STORE, 0, STORE, 1], SCOPE_UID);

  pool.writeResult(exprInstanceIndex, 9);

  assert.deepEqual([store.get(0), store.get(1), store.get(2)], [1, 2, 0]);
});

test("resultLeafOf는 결과 leaf를 연결하기 전에는 undefined, 연결한 뒤에는 그 leaf를 돌려준다", () => {
  const pool = poolOf(createLeafStoreSubject([1, 2, 0]), [SUM]);
  const exprInstanceIndex = pool.create(0, [STORE, 0, STORE, 1], SCOPE_UID);
  assert.equal(pool.resultLeafOf(exprInstanceIndex), undefined);

  pool.bindResultLeaf(exprInstanceIndex, 2);

  assert.equal(pool.resultLeafOf(exprInstanceIndex), 2);
});

test("free는 풀 번호와 결과 leaf를 반납한다", () => {
  const store = createLeafStoreSubject([1, 2, 0]);
  const pool = poolOf(store, [SUM]);
  const exprInstanceIndex = pool.create(0, [STORE, 0, STORE, 1], SCOPE_UID);
  pool.bindResultLeaf(exprInstanceIndex, 2);

  pool.free(exprInstanceIndex);

  assert.deepEqual(pool.pool.free, [exprInstanceIndex]);
  assert.equal(store.alloc([9]), 2, "결과 leaf가 반납되어 다시 쓰인다");
});

// 같은 풀에서 식 0의 인스턴스 둘을 scope 7과 8에 만든다(공유 조회는 풀 하나 안에서 이뤄진다). 식 1은 식 0과 바이트가
// 같은 다른 식이다.
const twoInstances = () => {
  const pool = poolOf(createLeafStoreSubject([1, 2]), [SUM, SUM]);
  const pairs = [STORE, 0, STORE, 1];
  return { pool, pairs, first: pool.create(0, pairs, 7), second: pool.create(0, pairs, 8) };
};

test("findShared는 올리지 않은 키에는 NOT_SHARED를 돌려준다", () => {
  const { pool } = twoInstances();
  assert.equal(pool.findShared(0, 7), NOT_SHARED);
});

test("markShared는 인스턴스의 (globalExprIndex, scopeUid)로 올리고 그 키로만 찾아진다", () => {
  const { pool, first } = twoInstances();
  pool.markShared(first);

  assert.equal(pool.findShared(0, 7), first);
  assert.equal(pool.findShared(0, 8), NOT_SHARED, "scopeUid가 다르면 다른 스코프의 식이다");
  assert.equal(pool.findShared(1, 7), NOT_SHARED, "globalExprIndex가 다르면 같은 스코프의 다른 식이다");
});

test("공유한 인스턴스를 free하면 공유 맵에서 빠지고, 다른 키의 인스턴스는 그대로 찾아진다", () => {
  const { pool, first, second } = twoInstances();
  pool.markShared(first);
  pool.markShared(second);

  pool.free(first);

  assert.equal(pool.findShared(0, 7), NOT_SHARED);
  assert.equal(pool.findShared(0, 8), second);
});

test("반납한 풀 번호를 새 인스턴스가 다시 써도 옛 키로 찾아지지 않는다", () => {
  const { pool, first, pairs } = twoInstances();
  pool.markShared(first);
  pool.free(first);

  const reused = pool.create(0, pairs, 7);

  assert.equal(reused, first, "풀 번호가 재사용된다");
  assert.equal(pool.findShared(0, 7), NOT_SHARED);
});

// 같은 식을 @for 안(공유)과 밖(공유 안 함)에서 쓰면 두 인스턴스의 (globalExprIndex, scopeUid)가 같다.
test("공유 맵 키가 같아도 공유하지 않은 인스턴스를 free하면 공유한 인스턴스는 그대로 찾아진다", () => {
  const { pool, first, pairs } = twoInstances();
  pool.markShared(first);
  const unshared = pool.create(0, pairs, 7);

  pool.free(unshared);

  assert.equal(pool.findShared(0, 7), first);
});

test("clear하면 공유 맵도 비운다", () => {
  const { pool, first } = twoInstances();
  pool.markShared(first);

  pool.clear();

  assert.equal(pool.findShared(0, 7), NOT_SHARED);
});

// 계산 식 #1 = #0 + #0과, 삼항 #2 = #0 ? "yes" : leaf 0, 삼항 #3 = leaf 0 ? "yes" : #0. 상수풀 0번이 "yes"다.
const withTernaries = () => {
  const exprInputs: TExprInputs[] = [
    { kind: "calc", inputs: [] },
    { kind: "calc", inputs: [0] },
    {
      kind: "ternary",
      cond: { tag: FV_EXPR, ref: 0, offset: 0 },
      thenBranch: { tag: FV_CONST, ref: 0, offset: 0 },
      elseBranch: { tag: FV_SCOPE, ref: 0, offset: 0 },
    },
    {
      kind: "ternary",
      cond: { tag: FV_SCOPE, ref: 0, offset: 0 },
      thenBranch: { tag: FV_CONST, ref: 0, offset: 0 },
      elseBranch: { tag: FV_EXPR, ref: 0, offset: 0 },
    },
  ];
  const leafExpr = new Uint8Array(load(0));
  const twice = new Uint8Array([EXPR_LOAD_INPUT, 0, EXPR_LOAD_INPUT, 0, EXPR_ADD]);
  const pool = poolOf(createLeafStoreSubject([4]), [leafExpr, twice, new Uint8Array(), new Uint8Array()], exprInputs, {
    constpool: ["yes"],
  });
  const pairs = [STORE, 0];
  return {
    pool,
    calc: pool.create(1, pairs, SCOPE_UID),
    exprCond: pool.create(2, pairs, SCOPE_UID),
    leafCond: pool.create(3, pairs, SCOPE_UID),
  };
};

test("kindOf는 삼항이면 EXPR_KIND_TERNARY, 아니면 EXPR_KIND_CALC다", () => {
  const { pool, calc, exprCond } = withTernaries();

  assert.equal(pool.kindOf(calc), EXPR_KIND_CALC);
  assert.equal(pool.kindOf(exprCond), EXPR_KIND_TERNARY);
});

test("eagerInputCountOf는 계산 식이면 입력 수, 삼항이면 cond가 식일 때만 1이다", () => {
  const { pool, calc, exprCond, leafCond } = withTernaries();

  assert.equal(pool.eagerInputCountOf(calc), 1);
  assert.equal(pool.eagerInputCountOf(exprCond), 1);
  assert.equal(pool.eagerInputCountOf(leafCond), 0, "갈래는 고를 때 연결하므로 수에 들지 않는다");
});

test("inputGlobalExprIndexAt은 계산 식이면 inputs의 그 자리, 삼항이면 그 자리 피연산자의 식이다", () => {
  const { pool, calc, exprCond, leafCond } = withTernaries();

  assert.equal(pool.inputGlobalExprIndexAt(calc, 0), 0);
  assert.equal(pool.inputGlobalExprIndexAt(exprCond, 0), 0);
  assert.equal(pool.inputGlobalExprIndexAt(leafCond, 2), 0);
});

test("삼항 피연산자는 상수면 상수풀의 값과 leafIndex -1, 잎이면 슬롯의 값과 그 leafIndex다", () => {
  const { pool, exprCond } = withTernaries();

  assert.equal(pool.isExprOperand(exprCond, 0), true);
  assert.equal(pool.isExprOperand(exprCond, 1), false);
  assert.equal(pool.operandValue(exprCond, 1), "yes");
  assert.equal(pool.operandLeafIndexOf(exprCond, 1), -1);
  assert.equal(pool.operandValue(exprCond, 2), 4);
  assert.equal(pool.operandLeafIndexOf(exprCond, 2), 0);
});

test("inputScopeUidOf는 소비자 scope에서 (소비자 level - 입력 level)번 부모로 올라간 scope다", () => {
  // root scope 0 아래 행 scope 1. 식 #1(level 1)이 식 #0(level 0)을 입력으로 읽는다.
  const scopeParentPool: TScopeParentPool = new Pool<number>();
  const rootScopeUid = scopeParentPool.alloc(NO_PARENT_SCOPE_UID);
  const rowScopeUid = scopeParentPool.alloc(rootScopeUid);
  const pool = poolOf(
    createLeafStoreSubject([]),
    [new Uint8Array(load(0)), new Uint8Array([EXPR_LOAD_INPUT, 0])],
    [
      { kind: "calc", inputs: [] },
      { kind: "calc", inputs: [0] },
    ],
    { levels: [0, 1], scopeParentPool },
  );
  const consumer = pool.create(1, [], rowScopeUid);

  assert.equal(pool.inputScopeUidOf(consumer, 0), rootScopeUid);
});
