// flush의 pull이 들어오는 고르기 간선과 묶음 간선으로 식 인스턴스를 평가할지 정한다 - `[cond] --(then)--> [body]`면
// cond의 값이 then과 맞을 때만 body를 평가한다. 간선은 테스트가 graph.addEdge로 직접 건다(가지에 연결하는 일은 vm이
// 할 일이다).
//
// body가 평가되었는지는 body의 결과 leaf로 본다. body는 `value * 10`이라, 평가되지 않으면 value가 바뀌어도 결과 leaf가
// 그대로다.

import assert from "node:assert/strict";
import { test } from "node:test";
import { EXPR_LOAD_SMALL_INT, EXPR_LOAD_VAR, EXPR_MUL } from "./expr-opcode.ts";
import { createLeafStoreSubject } from "./leaf-store.ts";
import { EDGE_CHOOSE, EDGE_GROUP, LABEL_ELSE, LABEL_THEN } from "./runtime-graph.ts";
import { STORE } from "./scope.ts";
import { exprPoolOf } from "./test-helpers/expr-pool.ts";

const load = (slot: number) => [EXPR_LOAD_VAR, slot, 0];

// 식 0은 leaf 하나를 그대로 읽는 조건, 식 1은 `value * 10`이다.
const COND_EXPR = 0;
const TIMES_TEN_EXPR = 1;
// 이 파일의 식 인스턴스는 모두 scope 하나(root)에 있다.
const SCOPE_UID = 0;

const setup = (leaves: unknown[]) => {
  const store = createLeafStoreSubject(leaves);
  const exprBytes = [new Uint8Array(load(0)), new Uint8Array([...load(0), EXPR_LOAD_SMALL_INT, 10, EXPR_MUL])];
  const exprs = exprPoolOf(store, exprBytes);
  // 식 인스턴스를 만들어 가지 하나가 든 것처럼 retainByBranch하고, 결과 leaf를 잡고 입력 leaf를 구독한다. 식 인스턴스
  // 번호와 결과 leaf를 돌려준다.
  const make = (globalExprIndex: number, inputLeaf: number) => {
    const exprInstanceIndex = exprs.create(globalExprIndex, [STORE, inputLeaf], SCOPE_UID);
    exprs.retainByBranch(exprInstanceIndex);
    const value = exprs.evaluate(exprInstanceIndex);
    const resultLeaf = store.alloc([value]);
    exprs.bindResultLeaf(exprInstanceIndex, resultLeaf);
    exprs.subscribeInputs(exprInstanceIndex);
    return { exprInstanceIndex, resultLeaf };
  };
  return { store, exprs, make };
};

test("label then인 고르기 간선의 시작점이 false가 되면 끝점을 평가하지 않는다", () => {
  const COND_LEAF = 0;
  const VALUE_LEAF = 1;
  const { store, exprs, make } = setup([true, 1]);
  const cond = make(COND_EXPR, COND_LEAF);
  const body = make(TIMES_TEN_EXPR, VALUE_LEAF);
  exprs.graph.addEdge(cond.exprInstanceIndex, body.exprInstanceIndex, EDGE_CHOOSE, LABEL_THEN);

  store.batch(() => {
    store.set(COND_LEAF, false);
    store.set(VALUE_LEAF, 2);
  });

  assert.equal(store.get(cond.resultLeaf), false, "조건은 평가된다");
  assert.equal(store.get(body.resultLeaf), 10, "body는 평가되지 않아 value = 1일 때의 값 그대로다");
});

test("label then인 고르기 간선의 시작점이 true로 남으면 끝점을 평가한다", () => {
  const COND_LEAF = 0;
  const VALUE_LEAF = 1;
  const { store, exprs, make } = setup([true, 1]);
  const cond = make(COND_EXPR, COND_LEAF);
  const body = make(TIMES_TEN_EXPR, VALUE_LEAF);
  exprs.graph.addEdge(cond.exprInstanceIndex, body.exprInstanceIndex, EDGE_CHOOSE, LABEL_THEN);

  store.set(VALUE_LEAF, 2);

  assert.equal(store.get(body.resultLeaf), 20);
});

test("label else인 고르기 간선의 시작점이 true가 되면 끝점을 평가하지 않는다", () => {
  const COND_LEAF = 0;
  const VALUE_LEAF = 1;
  const { store, exprs, make } = setup([false, 1]);
  const cond = make(COND_EXPR, COND_LEAF);
  const body = make(TIMES_TEN_EXPR, VALUE_LEAF);
  exprs.graph.addEdge(cond.exprInstanceIndex, body.exprInstanceIndex, EDGE_CHOOSE, LABEL_ELSE);

  store.batch(() => {
    store.set(COND_LEAF, true);
    store.set(VALUE_LEAF, 2);
  });

  assert.equal(store.get(body.resultLeaf), 10);
});

test("label이 행 k인 묶음 간선은 k < 시작점의 값일 때만 끝점을 평가한다", () => {
  const ROW_COUNT_LEAF = 0;
  const VALUE_LEAF = 1;
  const { store, exprs, make } = setup([3, 1]);
  const rowCount = make(COND_EXPR, ROW_COUNT_LEAF);
  const row1Body = make(TIMES_TEN_EXPR, VALUE_LEAF);
  const row2Body = make(TIMES_TEN_EXPR, VALUE_LEAF);
  // label 1과 2는 행 번호다. 행 k의 식 인스턴스는 k < rowCount일 때 평가한다.
  exprs.graph.addEdge(rowCount.exprInstanceIndex, row1Body.exprInstanceIndex, EDGE_GROUP, 1);
  exprs.graph.addEdge(rowCount.exprInstanceIndex, row2Body.exprInstanceIndex, EDGE_GROUP, 2);

  store.batch(() => {
    store.set(ROW_COUNT_LEAF, 2);
    store.set(VALUE_LEAF, 2);
  });

  assert.equal(store.get(row1Body.resultLeaf), 20, "1 < 2라 평가한다");
  assert.equal(store.get(row2Body.resultLeaf), 10, "2 < 2가 아니라 평가하지 않는다");
});

test("고르기 간선과 묶음 간선이 함께 들어오면 묶음 간선만 맞아도 끝점을 평가한다", () => {
  // `@if (cond)`의 then 가지와 개수 `@for (rowCount)`의 행 0 가지가 sharedBody를 함께 가진다.
  const COND_LEAF = 0;
  const ROW_COUNT_LEAF = 1;
  const VALUE_LEAF = 2;
  const { store, exprs, make } = setup([true, 1, 1]);
  const cond = make(COND_EXPR, COND_LEAF);
  const rowCount = make(COND_EXPR, ROW_COUNT_LEAF);
  const sharedBody = make(TIMES_TEN_EXPR, VALUE_LEAF);
  exprs.retainByBranch(sharedBody.exprInstanceIndex);
  exprs.graph.addEdge(cond.exprInstanceIndex, sharedBody.exprInstanceIndex, EDGE_CHOOSE, LABEL_THEN);
  exprs.graph.addEdge(rowCount.exprInstanceIndex, sharedBody.exprInstanceIndex, EDGE_GROUP, 0);

  store.batch(() => {
    store.set(COND_LEAF, false);
    store.set(VALUE_LEAF, 2);
  });

  assert.equal(store.get(sharedBody.resultLeaf), 20, "cond는 then과 맞지 않지만 0 < rowCount라 평가한다");

  store.batch(() => {
    store.set(ROW_COUNT_LEAF, 0);
    store.set(VALUE_LEAF, 3);
  });

  assert.equal(store.get(sharedBody.resultLeaf), 20, "두 간선 모두 맞지 않아 평가하지 않는다");
});

test("바깥 조건이 false면 안쪽 조건이 true로 남아 있어도 안쪽 본문을 평가하지 않는다", () => {
  const OUTER_COND_LEAF = 0;
  const INNER_COND_LEAF = 1;
  const VALUE_LEAF = 2;
  const { store, exprs, make } = setup([true, true, 1]);
  const outerCond = make(COND_EXPR, OUTER_COND_LEAF);
  const innerCond = make(COND_EXPR, INNER_COND_LEAF);
  const body = make(TIMES_TEN_EXPR, VALUE_LEAF);
  exprs.graph.addEdge(outerCond.exprInstanceIndex, innerCond.exprInstanceIndex, EDGE_CHOOSE, LABEL_THEN);
  exprs.graph.addEdge(innerCond.exprInstanceIndex, body.exprInstanceIndex, EDGE_CHOOSE, LABEL_THEN);

  store.batch(() => {
    store.set(OUTER_COND_LEAF, false);
    store.set(VALUE_LEAF, 2);
  });

  assert.equal(store.get(body.resultLeaf), 10);
});

test("평가하지 않은 식 인스턴스는 pendingTriggerMask를 남기고, 조건이 다시 맞은 뒤 recountPending이 평가한다", () => {
  // 조건이 다시 맞으면 본문이 다시 붙고 region이 recountPending을 호출한다. 이 테스트는 그 호출을 직접 한다.
  const COND_LEAF = 0;
  const VALUE_LEAF = 1;
  const { store, exprs, make } = setup([true, 1]);
  const cond = make(COND_EXPR, COND_LEAF);
  const body = make(TIMES_TEN_EXPR, VALUE_LEAF);
  exprs.graph.addEdge(cond.exprInstanceIndex, body.exprInstanceIndex, EDGE_CHOOSE, LABEL_THEN);
  assert.equal(exprs.pool.entries[body.exprInstanceIndex].pendingTriggerMask, 0);

  store.batch(() => {
    store.set(COND_LEAF, false);
    store.set(VALUE_LEAF, 2);
  });
  assert.notEqual(exprs.pool.entries[body.exprInstanceIndex].pendingTriggerMask, 0, "평가하지 않아 마스크가 남는다");

  store.batch(() => {
    store.set(COND_LEAF, true);
    store.set(VALUE_LEAF, 3);
  });
  assert.equal(store.get(body.resultLeaf), 10, "마스크가 남은 body는 push가 다시 셀 목록에 넣지 않는다");

  exprs.recountPending(body.exprInstanceIndex);

  assert.equal(store.get(body.resultLeaf), 30);
  assert.equal(exprs.pool.entries[body.exprInstanceIndex].pendingTriggerMask, 0, "평가하고 마스크를 지운다");
});

test("recountPending은 고르기 간선의 시작점을 먼저 평가하고 그 값으로 평가 여부를 정한다", () => {
  // `[outerCond] --(then)--> [innerCond] --(then)--> [body]`에서 outerCond가 false인 동안 innerCond의 입력이 false로,
  // body의 입력이 2로 바뀐다. innerCond와 body는 평가되지 않아 마스크가 남고, innerCond의 lastValue는 true인 채다.
  // outerCond가 true가 된 뒤 body를 recountPending하면 innerCond를 먼저 평가해 false를 얻으므로 body를 평가하지
  // 않는다. innerCond를 먼저 평가하지 않으면 낡은 true로 body를 평가한다.
  const OUTER_COND_LEAF = 0;
  const INNER_COND_LEAF = 1;
  const VALUE_LEAF = 2;
  const { store, exprs, make } = setup([true, true, 1]);
  const outerCond = make(COND_EXPR, OUTER_COND_LEAF);
  const innerCond = make(COND_EXPR, INNER_COND_LEAF);
  const body = make(TIMES_TEN_EXPR, VALUE_LEAF);
  exprs.graph.addEdge(outerCond.exprInstanceIndex, innerCond.exprInstanceIndex, EDGE_CHOOSE, LABEL_THEN);
  exprs.graph.addEdge(innerCond.exprInstanceIndex, body.exprInstanceIndex, EDGE_CHOOSE, LABEL_THEN);
  store.batch(() => {
    store.set(OUTER_COND_LEAF, false);
    store.set(INNER_COND_LEAF, false);
    store.set(VALUE_LEAF, 2);
  });
  store.set(OUTER_COND_LEAF, true);
  assert.equal(store.get(innerCond.resultLeaf), true, "innerCond는 아직 평가되지 않았다");

  exprs.recountPending(body.exprInstanceIndex);

  assert.equal(store.get(innerCond.resultLeaf), false, "innerCond를 먼저 평가한다");
  assert.equal(store.get(body.resultLeaf), 10, "innerCond가 false라 body를 평가하지 않는다");
});

test("고르기 간선이 둘이면 그중 하나만 맞아도 끝점을 평가한다", () => {
  const FIRST_COND_LEAF = 0;
  const SECOND_COND_LEAF = 1;
  const VALUE_LEAF = 2;
  const { store, exprs, make } = setup([true, true, 1]);
  const firstCond = make(COND_EXPR, FIRST_COND_LEAF);
  const secondCond = make(COND_EXPR, SECOND_COND_LEAF);
  const sharedBody = make(TIMES_TEN_EXPR, VALUE_LEAF);
  // firstCond 아래 가지와 secondCond 아래 가지가 sharedBody를 함께 가진다. 가지마다 heldByBranchCount 하나와 간선
  // 하나다.
  exprs.retainByBranch(sharedBody.exprInstanceIndex);
  exprs.graph.addEdge(firstCond.exprInstanceIndex, sharedBody.exprInstanceIndex, EDGE_CHOOSE, LABEL_THEN);
  exprs.graph.addEdge(secondCond.exprInstanceIndex, sharedBody.exprInstanceIndex, EDGE_CHOOSE, LABEL_THEN);

  store.batch(() => {
    store.set(FIRST_COND_LEAF, false);
    store.set(VALUE_LEAF, 2);
  });

  assert.equal(store.get(sharedBody.resultLeaf), 20);
});

test("조건 없는 가지가 함께 가진 식 인스턴스는 고르기 간선의 시작점이 false여도 평가한다", () => {
  // `${body}`가 root와 `@if (cond) { ${body} }`에 함께 있는 경우다. heldByBranchCount는 2, 간선은 @if 가지의 하나다.
  const COND_LEAF = 0;
  const VALUE_LEAF = 1;
  const { store, exprs, make } = setup([true, 1]);
  const cond = make(COND_EXPR, COND_LEAF);
  const sharedBody = make(TIMES_TEN_EXPR, VALUE_LEAF);
  exprs.retainByBranch(sharedBody.exprInstanceIndex);
  exprs.graph.addEdge(cond.exprInstanceIndex, sharedBody.exprInstanceIndex, EDGE_CHOOSE, LABEL_THEN);

  store.batch(() => {
    store.set(COND_LEAF, false);
    store.set(VALUE_LEAF, 2);
  });

  assert.equal(store.get(sharedBody.resultLeaf), 20);
});

test("조건 없는 가지가 식 인스턴스를 놓으면 그다음부터는 고르기 간선으로 평가 여부를 정한다", () => {
  const COND_LEAF = 0;
  const VALUE_LEAF = 1;
  const { store, exprs, make } = setup([true, 1]);
  const cond = make(COND_EXPR, COND_LEAF);
  const sharedBody = make(TIMES_TEN_EXPR, VALUE_LEAF);
  exprs.retainByBranch(sharedBody.exprInstanceIndex);
  exprs.graph.addEdge(cond.exprInstanceIndex, sharedBody.exprInstanceIndex, EDGE_CHOOSE, LABEL_THEN);
  store.batch(() => {
    store.set(COND_LEAF, false);
    store.set(VALUE_LEAF, 2);
  });
  assert.equal(store.get(sharedBody.resultLeaf), 20, "조건 없는 가지가 있어 평가한다");

  exprs.releaseByBranch(sharedBody.exprInstanceIndex);
  store.set(VALUE_LEAF, 3);

  assert.equal(store.get(sharedBody.resultLeaf), 20, "남은 가지는 @if 가지뿐이고 cond가 false라 평가하지 않는다");
});
