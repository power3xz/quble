// 통지 전 단계와 식 인스턴스의 생애 - 식 인스턴스는 처음 평가할 때 입력 leaf에 leaf 간선을 걸고, leaf가 바뀌면 통지 전
// 단계가 다시 평가해 결과 leaf에 기록하고 통지한다. 쉬는 동안(조건이 맞지 않아 평가 대상이 아닌 동안) 바뀐 입력은
// 그래프의 바뀐 leaf 자리 비트에 모였다가 가지가 다시 붙을 때 평가한다. observe하는 블록 노드도 값 입력으로 읽는
// 노드도 없으면 결과 leaf와 풀 번호를 반납한다.
//
// 식 바이트와 스코프를 직접 지어 store, 풀, 그래프를 VM으로 엮어 검증한다(컴파일러 없이).

import assert from "node:assert/strict";
import { test } from "node:test";
import { NOT_SHARED } from "./expr-layer.ts";
import { EXPR_ADD, EXPR_LOAD_VAR, EXPR_MUL, EXPR_SUB } from "./expr-opcode.ts";
import { EDGE_CHOOSE, EDGE_INPUT, LABEL_THEN } from "./runtime-graph.ts";
import { STORE } from "./scope.ts";
import { vmOf } from "./test-helpers/expr-vm.ts";
import { ACTIVE_BLOCK_NODE, observe, unobserve } from "./test-helpers/observe.ts";
import type { VM } from "./vm.ts";

const load = (slot: number) => [EXPR_LOAD_VAR, slot, 0];

// a + b. leaf 0=a, 1=b, 2=결과.
const sum = () => ({
  leaves: [1, 2, 0],
  expr: new Uint8Array([...load(0), ...load(1), EXPR_ADD]),
  pairs: [STORE, 0, STORE, 1],
  resultLeafIndex: 2,
});

// (a + b) * (c - d). leaf 0=a, 1=b, 2=c, 3=d, 4=결과. 부분식을 건너뛰는 표가 생기는 식이다.
const product = () => ({
  leaves: [1, 2, 5, 3, 0],
  expr: new Uint8Array([...load(0), ...load(1), EXPR_ADD, ...load(2), ...load(3), EXPR_SUB, EXPR_MUL]),
  pairs: [STORE, 0, STORE, 1, STORE, 2, STORE, 3],
  resultLeafIndex: 4,
});

// exprBytes[globalExprIndex]가 식 바이트다. build는 픽스처의 식을 0번, leaf 하나를 그대로 읽는 조건을 1번에 둔다.
const COND_EXPR = 1;
// 이 파일의 식 인스턴스는 모두 scope 하나(root)에 있다.
const SCOPE_UID = 0;

// 식 인스턴스를 observe하는 가지 블록 노드. 들어오는 간선이 없으면 활성이고, rest가 고르기 간선을 걸면 조건을 따른다.
// SECOND_BRANCH_BLOCK_NODE는 같은 식 인스턴스를 함께 observe하는 다른 가지 블록이다.
const BRANCH_BLOCK_NODE = 1;
const SECOND_BRANCH_BLOCK_NODE = 2;

// 식 인스턴스를 만들어 가지 블록이 observe하게 하고(처음 평가한다), 평가한 값을 결과 leaf에 넣고 연결한다(VM의
// addExprInstance, allocResultLeaf와 같다).
const make = (vm: VM, globalExprIndex: number, pairs: number[], resultLeafIndex: number): number => {
  const exprInstanceIndex = vm.graph.createNode(globalExprIndex, pairs, SCOPE_UID);
  vm.store.write(resultLeafIndex, observe(vm.graph, BRANCH_BLOCK_NODE, exprInstanceIndex));
  vm.exprInstancePool.bindResultLeaf(exprInstanceIndex, resultLeafIndex);
  return exprInstanceIndex;
};

const build = (fixture: ReturnType<typeof sum>) => {
  const vm = vmOf(fixture.leaves, [fixture.expr, new Uint8Array(load(0))]);
  const exprInstanceIndex = make(vm, 0, fixture.pairs, fixture.resultLeafIndex);
  return { vm, store: vm.store, graph: vm.graph, exprInstanceIndex, pairs: fixture.pairs };
};

// 가지 블록을 false인 조건의 then 가지로 만들어, 그 블록이 observe하는 식 인스턴스를 쉬게 한다. 새 leaf를 읽는 조건 식
// 인스턴스에서 가지 블록으로 label then 고르기 간선을 걸어, 통지 전 단계가 그 식 인스턴스를 평가하지 않는다. 조건을
// true로 되돌리는 함수를 돌려준다 - 본문이 다시 붙는 때가 조건이 true가 된 뒤다.
const rest = (vm: VM): (() => void) => {
  const condLeaf = vm.store.alloc([false]);
  const cond = vm.graph.createNode(COND_EXPR, [STORE, condLeaf], SCOPE_UID);
  observe(vm.graph, ACTIVE_BLOCK_NODE, cond);
  vm.graph.addEdge(cond, BRANCH_BLOCK_NODE, EDGE_CHOOSE, LABEL_THEN);
  return () => vm.store.set(condLeaf, true);
};

// 가지가 다시 붙을 때와 같다. 가지 블록이 식 인스턴스를 요청하고, VM이 값이 바뀐 결과 leaf를 통지한다.
const reattach = (vm: VM, exprInstanceIndex: number) => {
  vm.graph.request(exprInstanceIndex);
  vm.notifyChangedNodes();
};

test("처음 평가하면 입력 leaf에 leaf 간선을 걸어, 입력이 바뀔 때 결과 leaf에 기록한다", () => {
  const { store, graph, exprInstanceIndex } = build(sum());
  assert.deepEqual(graph.leafEdgesOf(exprInstanceIndex), [0, 1]);

  store.set(0, 10);

  assert.equal(store.get(2), 12);
});

test("다시 평가한 값이 NaN 그대로면 결과 leaf를 통지하지 않는다", () => {
  const { store } = build({ ...sum(), leaves: [Number.NaN, 2, 0] });
  const notified: unknown[] = [];
  store.subscribe(2, (value) => notified.push(value));

  store.set(1, 3);

  assert.deepEqual(notified, []);
});

test("쉬는 식 인스턴스는 입력이 바뀌어도 평가하지 않고 바뀐 leaf 자리의 비트를 그래프에 모은다", () => {
  const { vm, store, graph, exprInstanceIndex } = build(sum());
  rest(vm);

  store.set(0, 10);
  assert.equal(store.get(2), 3, "평가하지 않는다");
  assert.equal(graph.changedLeafPositionsOf(exprInstanceIndex), 0b01);

  store.set(1, 20);
  assert.equal(store.get(2), 3);
  assert.equal(graph.changedLeafPositionsOf(exprInstanceIndex), 0b11, "다음 flush에 바뀐 leaf 자리의 비트가 더해진다");
});

// 다시 평가할 인스턴스인지는 그래프의 낡음 표시 하나로 판정한다. 읽는 leaf가 바뀐 것도 입력이 낡은 것과 같이 표시한다.
test("읽는 leaf가 바뀐 쉬는 식 인스턴스는 그래프에 낡음 표시가 켜지고, 평가하면 지운다", () => {
  const { vm, store, graph, exprInstanceIndex } = build(sum());
  const wake = rest(vm);
  assert.equal(graph.isStale(exprInstanceIndex), false);

  store.set(0, 10);
  assert.equal(graph.isStale(exprInstanceIndex), true);

  wake();
  reattach(vm, exprInstanceIndex);
  assert.equal(graph.isStale(exprInstanceIndex), false);
});

test("바뀐 leaf 자리 비트가 이미 0이 아닌 식 인스턴스는 다시 평가할 목록에 넣지 않는다", () => {
  const { vm, store, graph, exprInstanceIndex } = build(sum());
  rest(vm);
  // 통지 전 단계는 목록에 든 식 인스턴스마다 그래프에 요청한다. 그 횟수로 목록에 들었는지 본다.
  const { request } = graph;
  let looks = 0;
  graph.request = (node) => {
    if (node === exprInstanceIndex) {
      looks++;
    }
    return request(node);
  };
  store.set(0, 10);
  assert.notEqual(looks, 0, "비트가 0이던 첫 flush에는 목록에 든다");
  const looksAfterFirstFlush = looks;

  store.set(0, 11);

  assert.equal(looks, looksAfterFirstFlush);
});

test("다시 붙을 때 식 인스턴스가 낡지 않았으면 평가하지 않는다", () => {
  const { vm, exprInstanceIndex } = build(sum());
  const { runExpr } = vm.evaluator;
  let runs = 0;
  vm.evaluator.runExpr = (...args) => {
    runs++;
    return runExpr(...args);
  };

  reattach(vm, exprInstanceIndex);

  assert.equal(runs, 0, "입력이 바뀌지 않아 결과 leaf가 최신이다");
});

test("다시 붙을 때 쉬는 동안 바뀐 입력으로 평가해 결과 leaf에 기록하고 통지한다", () => {
  const { vm, store, graph, exprInstanceIndex } = build(sum());
  const wake = rest(vm);
  store.set(0, 10);
  wake();
  assert.equal(store.get(2), 3, "조건이 true가 되어도 다시 평가할 목록에 넣지 않는다");
  const notified: unknown[] = [];
  store.subscribe(2, (value) => notified.push(value));

  reattach(vm, exprInstanceIndex);

  assert.equal(store.get(2), 12);
  assert.deepEqual(notified, [12]);
  assert.equal(graph.changedLeafPositionsOf(exprInstanceIndex), 0, "평가하고 비트를 지운다");
});

test("observe하는 블록 노드가 모두 없어질 때 결과 leaf와 풀 번호를 반납한다", () => {
  const { vm, store, graph, exprInstanceIndex } = build(sum());
  observe(graph, SECOND_BRANCH_BLOCK_NODE, exprInstanceIndex);

  unobserve(graph, BRANCH_BLOCK_NODE, exprInstanceIndex);
  assert.deepEqual(vm.exprInstancePool.pool.free, [], "observe하는 블록 노드가 하나 남았으니 살아 있다");

  unobserve(graph, SECOND_BRANCH_BLOCK_NODE, exprInstanceIndex);
  assert.deepEqual(vm.exprInstancePool.pool.free, [exprInstanceIndex], "풀 번호가 반납된다");
  assert.equal(store.alloc([9]), 2, "결과 leaf가 반납되어 다시 쓰인다");
});

test("반납한 번호를 새 인스턴스가 재사용해도 옛 값을 물려받지 않는다", () => {
  const { graph, exprInstanceIndex, pairs } = build(sum());
  assert.equal(graph.valueOf(exprInstanceIndex), 3, "평가한 값이 노드 값이다");
  unobserve(graph, BRANCH_BLOCK_NODE, exprInstanceIndex);

  const reused = graph.createNode(0, pairs, SCOPE_UID);

  assert.equal(reused, exprInstanceIndex, "풀 번호가 재사용된다");
  assert.equal(graph.valueOf(reused), undefined);
});

test("활성 간선을 좁힌 채 반납한 번호를 새 인스턴스가 재사용하면 들어오는 간선이 모두 활성이다", () => {
  // 삼항(입력 자리 cond 0, 참 갈래 1, 거짓 갈래 2)이 거짓 갈래를 골라 참 갈래의 간선을 꺼 둔 채 반납된 모양이다.
  const COND_POSITION = 0;
  const THEN_POSITION = 1;
  const ELSE_POSITION = 2;
  const { graph, exprInstanceIndex, pairs } = build(sum());
  graph.setActiveEdges(exprInstanceIndex, (1 << COND_POSITION) | (1 << ELSE_POSITION));
  assert.equal(graph.isEdgeActive(exprInstanceIndex, THEN_POSITION), false);
  unobserve(graph, BRANCH_BLOCK_NODE, exprInstanceIndex);

  const reused = graph.createNode(0, pairs, SCOPE_UID);

  assert.equal(reused, exprInstanceIndex, "풀 번호가 재사용된다");
  assert.equal(graph.isEdgeActive(reused, THEN_POSITION), true);
});

test("반납하면 leaf 간선이 지워져 반납된 결과 leaf를 건드리지 않는다", () => {
  const { store, graph, exprInstanceIndex } = build(sum());

  unobserve(graph, BRANCH_BLOCK_NODE, exprInstanceIndex);
  const reused = store.alloc([99]);
  assert.equal(reused, 2);
  store.set(0, 10);

  assert.equal(store.get(reused), 99);
});

test("가지가 놓아도 식이 읽고 있으면 반납하지 않는다", () => {
  const { vm, graph, exprInstanceIndex, pairs } = build(sum());
  const output = graph.createNode(0, pairs, SCOPE_UID);
  graph.addEdge(exprInstanceIndex, output, EDGE_INPUT, 0);

  unobserve(graph, BRANCH_BLOCK_NODE, exprInstanceIndex);

  assert.deepEqual(vm.exprInstancePool.pool.free, []);
});

test("식이 놓아도 가지가 들고 있으면 반납하지 않는다", () => {
  const { vm, graph, exprInstanceIndex, pairs } = build(sum());
  const output = graph.createNode(0, pairs, SCOPE_UID);
  graph.addEdge(exprInstanceIndex, output, EDGE_INPUT, 0);

  graph.removeEdge(exprInstanceIndex, output, EDGE_INPUT, 0);

  assert.deepEqual(vm.exprInstancePool.pool.free, []);
});

test("가지와 식이 모두 놓으면 결과 leaf와 풀 번호를 반납한다", () => {
  const { vm, store, graph, exprInstanceIndex, pairs } = build(sum());
  const output = graph.createNode(0, pairs, SCOPE_UID);
  graph.addEdge(exprInstanceIndex, output, EDGE_INPUT, 0);

  unobserve(graph, BRANCH_BLOCK_NODE, exprInstanceIndex);
  graph.removeEdge(exprInstanceIndex, output, EDGE_INPUT, 0);

  assert.deepEqual(vm.exprInstancePool.pool.free, [exprInstanceIndex]);
  assert.equal(store.alloc([9]), 2, "결과 leaf가 반납되어 다시 쓰인다");
});

test("공유한 식 인스턴스는 observe하는 블록 노드가 모두 없어질 때 공유 맵에서 빠진다", () => {
  const fixture = sum();
  const vm = vmOf(fixture.leaves, [fixture.expr]);
  const shared = vm.graph.nodeOf(0, fixture.pairs, 7);
  observe(vm.graph, BRANCH_BLOCK_NODE, shared);
  observe(vm.graph, SECOND_BRANCH_BLOCK_NODE, shared);

  unobserve(vm.graph, BRANCH_BLOCK_NODE, shared);
  assert.equal(vm.exprInstancePool.findShared(0, 7), shared, "observe하는 블록 노드가 하나 남았으니 계속 찾아진다");

  unobserve(vm.graph, SECOND_BRANCH_BLOCK_NODE, shared);
  assert.equal(vm.exprInstancePool.findShared(0, 7), NOT_SHARED);
});

test("건너뛸 부분식이 없는 식은 쉬는 동안 입력 leaf 여럿이 바뀌어도 다시 붙을 때 식을 한 번만 평가한다", () => {
  const { vm, store, exprInstanceIndex } = build(sum());
  const wake = rest(vm);
  store.set(0, 10);
  store.set(1, 20);
  wake();
  const { runExpr } = vm.evaluator;
  let runs = 0;
  vm.evaluator.runExpr = (...args) => {
    runs++;
    return runExpr(...args);
  };

  reattach(vm, exprInstanceIndex);

  assert.equal(runs, 1, "a + b는 바뀐 leaf를 보지 않아 한 번이면 된다");
  assert.equal(store.get(2), 30);
});

test("쉬는 동안 입력 여럿이 바뀌면 다시 붙을 때 식을 한 번 평가하고 맞는 값만 통지한다", () => {
  const { vm, store, exprInstanceIndex } = build(product());
  const wake = rest(vm);
  store.set(0, 4);
  store.set(2, 7);
  wake();
  const { reevalExpr } = vm.evaluator;
  let runs = 0;
  vm.evaluator.reevalExpr = (...args) => {
    runs++;
    return reevalExpr(...args);
  };
  const notified: unknown[] = [];
  store.subscribe(4, (value) => notified.push(value));

  reattach(vm, exprInstanceIndex);

  assert.equal(runs, 1, "a와 c를 함께 바뀐 trigger로 넘겨 한 번에 평가한다");
  assert.deepEqual(notified, [24], "(4 + 2) * (7 - 3)만 통지한다 - a만 반영한 중간 값이 나가지 않는다");
});

// a + b 인스턴스 둘을 만든다. 첫째는 결과 leaf 2, 둘째는 결과 leaf 3에 기록한다. 둘 다 a, b를 읽어 leaf 0과 1을 읽는
// 노드가 둘이다.
const buildTwoObserved = () => {
  const vm = vmOf([1, 2, 0, 0], [new Uint8Array([...load(0), ...load(1), EXPR_ADD])]);
  const pairs = [STORE, 0, STORE, 1];
  return { vm, store: vm.store, first: make(vm, 0, pairs, 2), second: make(vm, 0, pairs, 3) };
};

test("같은 leaf를 읽는 인스턴스 둘 중 하나를 반납하면 나머지만 평가한다", () => {
  const { vm, store, first } = buildTwoObserved();
  unobserve(vm.graph, BRANCH_BLOCK_NODE, first);
  const { runExpr } = vm.evaluator;
  let runs = 0;
  vm.evaluator.runExpr = (...args) => {
    runs++;
    return runExpr(...args);
  };

  store.set(0, 10);

  assert.equal(runs, 1, "반납한 첫째는 평가하지 않는다");
  assert.equal(store.get(3), 12);
});

test("batch에서 인스턴스가 읽는 leaf 둘이 함께 바뀌어도 인스턴스마다 한 번 평가한다", () => {
  const { vm, store } = buildTwoObserved();
  const { runExpr } = vm.evaluator;
  let runs = 0;
  vm.evaluator.runExpr = (...args) => {
    runs++;
    return runExpr(...args);
  };

  store.batch(() => {
    store.set(0, 10);
    store.set(1, 20);
  });

  assert.equal(runs, 2, "인스턴스 둘이 a, b 두 leaf를 읽지만 각자 한 번");
  assert.deepEqual([store.get(2), store.get(3)], [30, 30]);
});

test("인스턴스 하나가 throw해도 나머지 인스턴스는 평가하고 통지는 모두 나간 뒤 첫 예외가 올라간다", () => {
  const { vm, store } = buildTwoObserved();
  const { runExpr } = vm.evaluator;
  let runs = 0;
  vm.evaluator.runExpr = (...args) => {
    runs++;
    if (runs === 1) {
      throw new Error("첫 식 오류");
    }
    return runExpr(...args);
  };
  const notified: number[] = [];
  store.subscribe(0, (_, leafIndex) => notified.push(leafIndex));
  store.subscribe(3, (_, leafIndex) => notified.push(leafIndex));

  assert.throws(() => store.set(0, 10), /첫 식 오류/);

  assert.equal(store.get(3), 12, "둘째는 평가한다");
  assert.deepEqual(notified, [0, 3]);
});

test("건너뛸 부분식이 있는 식도 같은 규칙으로 leaf 간선을 걸고 다시 붙을 때 평가한다", () => {
  const { vm, store, exprInstanceIndex } = build(product());
  assert.equal(store.get(4), 6);

  store.set(2, 7);
  assert.equal(store.get(4), 12, "c가 바뀌면 (a + b)는 건너뛰고 (c - d)만 다시 평가한다");

  const wake = rest(vm);
  store.set(0, 4);
  assert.equal(store.get(4), 12, "쉬는 동안은 평가하지 않는다");
  wake();
  reattach(vm, exprInstanceIndex);
  assert.equal(store.get(4), 24, "쉬는 동안 바뀐 a로 평가한다");
});
