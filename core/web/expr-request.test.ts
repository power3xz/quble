// 통지 전 단계가 식 인스턴스를 observe하는 블록 노드가 활성인지로 식 인스턴스를 평가할지 정한다 -
// `[cond] --(then)--> [가지 블록] --(observe)--> [body]`면 cond의 값이 then과 맞을 때만 body를 평가한다. 간선은 테스트가
// graph.addEdge로 직접 건다(블록을 만들고 간선을 거는 일은 vm과 block.ts가 할 일이다). 블록 노드 번호는 테스트가 정한다.
//
// body가 평가되었는지는 body의 결과 leaf로 본다. body는 `value * 10`이라, 평가되지 않으면 value가 바뀌어도 결과 leaf가
// 그대로다.
//
// 식 바이트와 스코프를 직접 지어 store, 풀, 그래프를 VM으로 엮어 검증한다(컴파일러 없이).

import assert from "node:assert/strict";
import { test } from "node:test";
import { EXPR_LOAD_SMALL_INT, EXPR_LOAD_VAR, EXPR_MUL } from "./expr-opcode.ts";
import { EDGE_CHOOSE, EDGE_GROUP, EDGE_OWN, LABEL_ELSE, LABEL_THEN } from "./runtime-graph.ts";
import { STORE } from "./scope.ts";
import { vmOf } from "./test-helpers/expr-vm.ts";
import { ACTIVE_BLOCK_NODE, observe, unobserve } from "./test-helpers/observe.ts";

const load = (slot: number) => [EXPR_LOAD_VAR, slot, 0];

// 식 0은 leaf 하나를 그대로 읽는 조건, 식 1은 `value * 10`이다.
const COND_EXPR = 0;
const TIMES_TEN_EXPR = 1;
// 이 파일의 식 인스턴스는 모두 scope 하나(root)에 있다.
const SCOPE_UID = 0;

// 테스트가 간선을 거는 블록 노드. ACTIVE_BLOCK_NODE(0)는 들어오는 간선이 없어 늘 활성이고 조건 식을 observe한다.
const THEN_BLOCK_NODE = 1;
const SECOND_THEN_BLOCK_NODE = 2;
const INNER_THEN_BLOCK_NODE = 3;
const ROW1_BLOCK_NODE = 4;
const ROW2_BLOCK_NODE = 5;

const setup = (leaves: unknown[]) => {
  const exprBytes = [new Uint8Array(load(0)), new Uint8Array([...load(0), EXPR_LOAD_SMALL_INT, 10, EXPR_MUL])];
  const vm = vmOf(leaves, exprBytes);
  const { store, graph } = vm;
  // 식 인스턴스를 만들어 blockNode가 observe하게 하고(처음 평가한다), 결과 leaf를 잡아 연결한다. 식 인스턴스 번호와
  // 결과 leaf를 돌려준다.
  const make = (globalExprIndex: number, inputLeaf: number, blockNode: number) => {
    const exprInstanceIndex = graph.createNode(globalExprIndex, [STORE, inputLeaf], SCOPE_UID);
    const resultLeaf = store.alloc([observe(graph, blockNode, exprInstanceIndex)]);
    vm.exprInstancePool.bindResultLeaf(exprInstanceIndex, resultLeaf);
    return { exprInstanceIndex, resultLeaf };
  };
  // 가지가 다시 붙을 때와 같다. 가지 블록이 식 인스턴스를 요청하고, VM이 값이 바뀐 결과 leaf를 통지한다.
  const reattach = (exprInstanceIndex: number) => {
    graph.request(exprInstanceIndex);
    vm.notifyChangedNodes();
  };
  return { store, graph, make, reattach };
};

test("label then인 고르기 간선의 시작점이 false가 되면 끝점 가지 블록이 observe하는 식을 평가하지 않는다", () => {
  const COND_LEAF = 0;
  const VALUE_LEAF = 1;
  const { store, graph, make } = setup([true, 1]);
  const cond = make(COND_EXPR, COND_LEAF, ACTIVE_BLOCK_NODE);
  graph.addEdge(cond.exprInstanceIndex, THEN_BLOCK_NODE, EDGE_CHOOSE, LABEL_THEN);
  const body = make(TIMES_TEN_EXPR, VALUE_LEAF, THEN_BLOCK_NODE);

  store.batch(() => {
    store.set(COND_LEAF, false);
    store.set(VALUE_LEAF, 2);
  });

  assert.equal(store.get(cond.resultLeaf), false, "조건은 평가된다");
  assert.equal(store.get(body.resultLeaf), 10, "body는 평가되지 않아 value = 1일 때의 값 그대로다");
});

test("label then인 고르기 간선의 시작점이 true로 남으면 끝점 가지 블록이 observe하는 식을 평가한다", () => {
  const COND_LEAF = 0;
  const VALUE_LEAF = 1;
  const { store, graph, make } = setup([true, 1]);
  const cond = make(COND_EXPR, COND_LEAF, ACTIVE_BLOCK_NODE);
  graph.addEdge(cond.exprInstanceIndex, THEN_BLOCK_NODE, EDGE_CHOOSE, LABEL_THEN);
  const body = make(TIMES_TEN_EXPR, VALUE_LEAF, THEN_BLOCK_NODE);

  store.set(VALUE_LEAF, 2);

  assert.equal(store.get(body.resultLeaf), 20);
});

test("label else인 고르기 간선의 시작점이 true가 되면 끝점 가지 블록이 observe하는 식을 평가하지 않는다", () => {
  const COND_LEAF = 0;
  const VALUE_LEAF = 1;
  const { store, graph, make } = setup([false, 1]);
  const cond = make(COND_EXPR, COND_LEAF, ACTIVE_BLOCK_NODE);
  graph.addEdge(cond.exprInstanceIndex, THEN_BLOCK_NODE, EDGE_CHOOSE, LABEL_ELSE);
  const body = make(TIMES_TEN_EXPR, VALUE_LEAF, THEN_BLOCK_NODE);

  store.batch(() => {
    store.set(COND_LEAF, true);
    store.set(VALUE_LEAF, 2);
  });

  assert.equal(store.get(body.resultLeaf), 10);
});

test("label이 행 k인 group 간선은 k < 시작점의 값일 때만 끝점 회차 블록이 observe하는 식을 평가한다", () => {
  const ROW_COUNT_LEAF = 0;
  const VALUE_LEAF = 1;
  const { store, graph, make } = setup([3, 1]);
  const rowCount = make(COND_EXPR, ROW_COUNT_LEAF, ACTIVE_BLOCK_NODE);
  // label 1과 2는 행 번호다. 행 k의 회차 블록은 k < rowCount일 때 활성이다.
  graph.addEdge(rowCount.exprInstanceIndex, ROW1_BLOCK_NODE, EDGE_GROUP, 1);
  graph.addEdge(rowCount.exprInstanceIndex, ROW2_BLOCK_NODE, EDGE_GROUP, 2);
  const row1Body = make(TIMES_TEN_EXPR, VALUE_LEAF, ROW1_BLOCK_NODE);
  const row2Body = make(TIMES_TEN_EXPR, VALUE_LEAF, ROW2_BLOCK_NODE);

  store.batch(() => {
    store.set(ROW_COUNT_LEAF, 2);
    store.set(VALUE_LEAF, 2);
  });

  assert.equal(store.get(row1Body.resultLeaf), 20, "1 < 2라 평가한다");
  assert.equal(store.get(row2Body.resultLeaf), 10, "2 < 2가 아니라 평가하지 않는다");
});

test("@if 가지 블록과 회차 블록이 함께 observe하면 회차 블록만 활성이어도 식을 평가한다", () => {
  // `@if (cond)`의 then 가지와 개수 `@for (rowCount)`의 행 0 가지가 sharedBody를 함께 가진다.
  const COND_LEAF = 0;
  const ROW_COUNT_LEAF = 1;
  const VALUE_LEAF = 2;
  const { store, graph, make } = setup([true, 1, 1]);
  const cond = make(COND_EXPR, COND_LEAF, ACTIVE_BLOCK_NODE);
  const rowCount = make(COND_EXPR, ROW_COUNT_LEAF, ACTIVE_BLOCK_NODE);
  graph.addEdge(cond.exprInstanceIndex, THEN_BLOCK_NODE, EDGE_CHOOSE, LABEL_THEN);
  graph.addEdge(rowCount.exprInstanceIndex, ROW1_BLOCK_NODE, EDGE_GROUP, 0);
  const sharedBody = make(TIMES_TEN_EXPR, VALUE_LEAF, THEN_BLOCK_NODE);
  observe(graph, ROW1_BLOCK_NODE, sharedBody.exprInstanceIndex);

  store.batch(() => {
    store.set(COND_LEAF, false);
    store.set(VALUE_LEAF, 2);
  });

  assert.equal(store.get(sharedBody.resultLeaf), 20, "cond는 then과 맞지 않지만 0 < rowCount라 평가한다");

  store.batch(() => {
    store.set(ROW_COUNT_LEAF, 0);
    store.set(VALUE_LEAF, 3);
  });

  assert.equal(store.get(sharedBody.resultLeaf), 20, "두 블록 모두 활성이 아니라 평가하지 않는다");
});

test("바깥 조건이 false면 안쪽 조건이 true로 남아 있어도 안쪽 본문을 평가하지 않는다", () => {
  const OUTER_COND_LEAF = 0;
  const INNER_COND_LEAF = 1;
  const VALUE_LEAF = 2;
  const { store, graph, make } = setup([true, true, 1]);
  const outerCond = make(COND_EXPR, OUTER_COND_LEAF, ACTIVE_BLOCK_NODE);
  graph.addEdge(outerCond.exprInstanceIndex, THEN_BLOCK_NODE, EDGE_CHOOSE, LABEL_THEN);
  const innerCond = make(COND_EXPR, INNER_COND_LEAF, THEN_BLOCK_NODE);
  graph.addEdge(THEN_BLOCK_NODE, INNER_THEN_BLOCK_NODE, EDGE_OWN, 0);
  graph.addEdge(innerCond.exprInstanceIndex, INNER_THEN_BLOCK_NODE, EDGE_CHOOSE, LABEL_THEN);
  const body = make(TIMES_TEN_EXPR, VALUE_LEAF, INNER_THEN_BLOCK_NODE);

  store.batch(() => {
    store.set(OUTER_COND_LEAF, false);
    store.set(VALUE_LEAF, 2);
  });

  assert.equal(store.get(body.resultLeaf), 10);
});

test("평가하지 않은 식 인스턴스는 바뀐 leaf 자리 비트를 남기고, 조건이 다시 맞아 다시 붙으면 평가한다", () => {
  // 조건이 다시 맞으면 본문이 다시 붙는다. 이 테스트는 붙을 때의 요청과 통지를 직접 한다(reattach).
  const COND_LEAF = 0;
  const VALUE_LEAF = 1;
  const { store, graph, make, reattach } = setup([true, 1]);
  const cond = make(COND_EXPR, COND_LEAF, ACTIVE_BLOCK_NODE);
  graph.addEdge(cond.exprInstanceIndex, THEN_BLOCK_NODE, EDGE_CHOOSE, LABEL_THEN);
  const body = make(TIMES_TEN_EXPR, VALUE_LEAF, THEN_BLOCK_NODE);
  assert.equal(graph.changedLeafPositionsOf(body.exprInstanceIndex), 0);

  store.batch(() => {
    store.set(COND_LEAF, false);
    store.set(VALUE_LEAF, 2);
  });
  assert.notEqual(graph.changedLeafPositionsOf(body.exprInstanceIndex), 0, "평가하지 않아 비트가 남는다");

  store.batch(() => {
    store.set(COND_LEAF, true);
    store.set(VALUE_LEAF, 3);
  });
  assert.equal(store.get(body.resultLeaf), 10, "비트가 남은 body는 다시 평가할 목록에 넣지 않는다");

  reattach(body.exprInstanceIndex);

  assert.equal(store.get(body.resultLeaf), 30);
  assert.equal(graph.changedLeafPositionsOf(body.exprInstanceIndex), 0, "평가하고 비트를 지운다");
});

test("다시 붙는 식 인스턴스는 고르기 간선의 시작점을 먼저 평가하고 그 값으로 평가 여부를 정한다", () => {
  // outerCond가 then 가지 블록을 고르고, 그 블록이 innerCond를 observe하며, innerCond가 안쪽 then 가지 블록을 고르고, 그
  // 블록이 body를 observe한다. outerCond가 false인 동안 innerCond의 입력이 false로, body의 입력이 2로 바뀐다.
  // innerCond와 body는 평가되지 않아 마스크가 남고, innerCond의 노드 값은 true인 채다. outerCond가 true가 된 뒤 body가
  // 다시 붙으면 innerCond를 먼저 평가해 false를 얻으므로 body를 평가하지 않는다. innerCond를 먼저 평가하지 않으면 낡은
  // true로 body를 평가한다.
  const OUTER_COND_LEAF = 0;
  const INNER_COND_LEAF = 1;
  const VALUE_LEAF = 2;
  const { store, graph, make, reattach } = setup([true, true, 1]);
  const outerCond = make(COND_EXPR, OUTER_COND_LEAF, ACTIVE_BLOCK_NODE);
  graph.addEdge(outerCond.exprInstanceIndex, THEN_BLOCK_NODE, EDGE_CHOOSE, LABEL_THEN);
  const innerCond = make(COND_EXPR, INNER_COND_LEAF, THEN_BLOCK_NODE);
  graph.addEdge(THEN_BLOCK_NODE, INNER_THEN_BLOCK_NODE, EDGE_OWN, 0);
  graph.addEdge(innerCond.exprInstanceIndex, INNER_THEN_BLOCK_NODE, EDGE_CHOOSE, LABEL_THEN);
  const body = make(TIMES_TEN_EXPR, VALUE_LEAF, INNER_THEN_BLOCK_NODE);
  store.batch(() => {
    store.set(OUTER_COND_LEAF, false);
    store.set(INNER_COND_LEAF, false);
    store.set(VALUE_LEAF, 2);
  });
  store.set(OUTER_COND_LEAF, true);
  assert.equal(store.get(innerCond.resultLeaf), true, "innerCond는 아직 평가되지 않았다");

  reattach(body.exprInstanceIndex);

  assert.equal(store.get(innerCond.resultLeaf), false, "innerCond를 먼저 평가한다");
  assert.equal(store.get(body.resultLeaf), 10, "innerCond가 false라 body를 평가하지 않는다");
});

test("가지 블록 둘이 함께 observe하면 그중 하나만 활성이어도 식을 평가한다", () => {
  const FIRST_COND_LEAF = 0;
  const SECOND_COND_LEAF = 1;
  const VALUE_LEAF = 2;
  const { store, graph, make } = setup([true, true, 1]);
  const firstCond = make(COND_EXPR, FIRST_COND_LEAF, ACTIVE_BLOCK_NODE);
  const secondCond = make(COND_EXPR, SECOND_COND_LEAF, ACTIVE_BLOCK_NODE);
  // firstCond 아래 가지 블록과 secondCond 아래 가지 블록이 sharedBody를 함께 observe한다.
  graph.addEdge(firstCond.exprInstanceIndex, THEN_BLOCK_NODE, EDGE_CHOOSE, LABEL_THEN);
  graph.addEdge(secondCond.exprInstanceIndex, SECOND_THEN_BLOCK_NODE, EDGE_CHOOSE, LABEL_THEN);
  const sharedBody = make(TIMES_TEN_EXPR, VALUE_LEAF, THEN_BLOCK_NODE);
  observe(graph, SECOND_THEN_BLOCK_NODE, sharedBody.exprInstanceIndex);

  store.batch(() => {
    store.set(FIRST_COND_LEAF, false);
    store.set(VALUE_LEAF, 2);
  });

  assert.equal(store.get(sharedBody.resultLeaf), 20);
});

test("조건 없는 가지 블록이 함께 observe하는 식 인스턴스는 고르기 간선의 시작점이 false여도 평가한다", () => {
  // `${body}`가 root와 `@if (cond) { ${body} }`에 함께 있는 경우다. observe하는 블록은 늘 활성인 블록과 @if 가지 블록이다.
  const COND_LEAF = 0;
  const VALUE_LEAF = 1;
  const { store, graph, make } = setup([true, 1]);
  const cond = make(COND_EXPR, COND_LEAF, ACTIVE_BLOCK_NODE);
  graph.addEdge(cond.exprInstanceIndex, THEN_BLOCK_NODE, EDGE_CHOOSE, LABEL_THEN);
  const sharedBody = make(TIMES_TEN_EXPR, VALUE_LEAF, THEN_BLOCK_NODE);
  observe(graph, ACTIVE_BLOCK_NODE, sharedBody.exprInstanceIndex);

  store.batch(() => {
    store.set(COND_LEAF, false);
    store.set(VALUE_LEAF, 2);
  });

  assert.equal(store.get(sharedBody.resultLeaf), 20);
});

test("조건 없는 가지 블록이 observe를 그만두면 그다음부터는 남은 @if 가지 블록으로 평가 여부를 정한다", () => {
  const COND_LEAF = 0;
  const VALUE_LEAF = 1;
  const { store, graph, make } = setup([true, 1]);
  const cond = make(COND_EXPR, COND_LEAF, ACTIVE_BLOCK_NODE);
  graph.addEdge(cond.exprInstanceIndex, THEN_BLOCK_NODE, EDGE_CHOOSE, LABEL_THEN);
  const sharedBody = make(TIMES_TEN_EXPR, VALUE_LEAF, THEN_BLOCK_NODE);
  observe(graph, ACTIVE_BLOCK_NODE, sharedBody.exprInstanceIndex);
  store.batch(() => {
    store.set(COND_LEAF, false);
    store.set(VALUE_LEAF, 2);
  });
  assert.equal(store.get(sharedBody.resultLeaf), 20, "조건 없는 가지 블록이 있어 평가한다");

  unobserve(graph, ACTIVE_BLOCK_NODE, sharedBody.exprInstanceIndex);
  store.set(VALUE_LEAF, 3);

  assert.equal(store.get(sharedBody.resultLeaf), 20, "남은 블록은 @if 가지 블록뿐이고 cond가 false라 평가하지 않는다");
});
