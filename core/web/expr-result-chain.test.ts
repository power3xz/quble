// 식의 결과 leaf를 다른 식이 입력으로 읽는 경우 - 합성 인자로 식을 넘기면 자식 식이 부모 식의 결과 leaf를 읽는다. 둘 사이에
// 값 입력 간선이 없어, 결과 leaf에 기록한 값도 통지 전 단계가 결과 leaf의 leaf 간선으로 이어 평가해야 한다.
//
// 식 바이트와 스코프를 직접 지어 store, 풀, 그래프를 VM으로 엮어 검증한다(컴파일러 없이).

import assert from "node:assert/strict";
import { test } from "node:test";
import { EXPR_ADD, EXPR_LOAD_VAR } from "./expr-opcode.ts";
import { STORE } from "./scope.ts";
import { vmOf } from "./test-helpers/expr-vm.ts";
import { ACTIVE_BLOCK_NODE, observe } from "./test-helpers/observe.ts";
import type { VM } from "./vm.ts";

const load = (slot: number) => [EXPR_LOAD_VAR, slot, 0];
const ADD = new Uint8Array([...load(0), ...load(1), EXPR_ADD]);

// 식 인스턴스를 만들어 가지 블록이 observe하는 것처럼 observer 간선을 걸고(처음 평가한다), 평가한 값을 결과 leaf에
// 넣고 연결한다(VM의 addExprInstance, allocResultLeaf와 같다).
const build = (vm: VM, globalExprIndex: number, pairs: number[], resultLeaf: number) => {
  const exprInstanceIndex = vm.graph.createNode(globalExprIndex, pairs, 0);
  vm.store.write(resultLeaf, observe(vm.graph, ACTIVE_BLOCK_NODE, exprInstanceIndex));
  vm.exprInstancePool.bindResultLeaf(exprInstanceIndex, resultLeaf);
  return exprInstanceIndex;
};

test("식의 결과 leaf를 읽는 식은 그 식의 입력이 바뀌면 다시 평가한다", () => {
  // A = leaf0 + leaf1 -> 결과 leaf 2. B = leaf2 + leaf1 -> 결과 leaf 3.
  const vm = vmOf([1, 2, 0, 0], [ADD, ADD]);
  const { store } = vm;
  build(vm, 0, [STORE, 0, STORE, 1], 2);
  build(vm, 1, [STORE, 2, STORE, 1], 3);
  assert.equal(store.get(3), 5);
  const notified: unknown[] = [];
  store.subscribe(3, (value) => notified.push(value));

  store.set(0, 10);

  assert.equal(store.get(2), 12);
  assert.equal(store.get(3), 14);
  assert.deepEqual(notified, [14]);
});

test("앞 식과 결과 leaf를 읽는 식이 같은 입력 leaf를 읽어 한 flush에 함께 바뀌어도 최종 값이 맞다", () => {
  // A = leaf0 + leaf1 -> 결과 leaf 2. B = leaf2 + leaf1 -> 결과 leaf 3. leaf1이 바뀌면 A와 B가 같은 round에 표시되고,
  // B는 A의 결과 leaf가 바뀌어 다음 round에 다시 표시된다.
  const vm = vmOf([1, 2, 0, 0], [ADD, ADD]);
  const { store } = vm;
  build(vm, 0, [STORE, 0, STORE, 1], 2);
  build(vm, 1, [STORE, 2, STORE, 1], 3);
  assert.equal(store.get(3), 5);
  const notified: unknown[] = [];
  store.subscribe(3, (value) => notified.push(value));

  store.set(1, 5);

  assert.equal(store.get(2), 6);
  assert.equal(store.get(3), 11);
  assert.deepEqual(notified, [11]);
});

test("결과 leaf를 두 단계 건너 읽어도 평가한다", () => {
  // A = leaf0 + leaf1 -> 2, B = leaf2 + leaf1 -> 3, C = leaf3 + leaf1 -> 4.
  const vm = vmOf([1, 2, 0, 0, 0], [ADD, ADD, ADD]);
  const { store } = vm;
  build(vm, 0, [STORE, 0, STORE, 1], 2);
  build(vm, 1, [STORE, 2, STORE, 1], 3);
  build(vm, 2, [STORE, 3, STORE, 1], 4);
  assert.equal(store.get(4), 7);

  store.set(0, 10);

  assert.equal(store.get(4), 16);
});

test("앞 식의 값이 그대로면 결과 leaf를 읽는 식의 결과 leaf를 통지하지 않는다", () => {
  // leaf0이 1->2, leaf1이 2->1로 바뀌어도 A = leaf0 + leaf1은 3 그대로다. B = leaf2 + leaf2도 그대로다.
  const vm = vmOf([1, 2, 0, 0], [ADD, ADD]);
  const { store } = vm;
  build(vm, 0, [STORE, 0, STORE, 1], 2);
  build(vm, 1, [STORE, 2, STORE, 2], 3);
  const notified: unknown[] = [];
  store.subscribe(3, (value) => notified.push(value));

  store.batch(() => {
    store.set(0, 2);
    store.set(1, 1);
  });

  assert.equal(store.get(2), 3);
  assert.deepEqual(notified, []);
});
