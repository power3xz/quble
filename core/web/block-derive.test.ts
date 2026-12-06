// 가지 블록이 observe하는 식 인스턴스 - 식 인스턴스는 observe하는 가지 블록과 생애를 함께 한다. leaf 간선은 식 인스턴스를
// 처음 평가할 때 걸고 반납할 때 지운다. 가지 블록을 떼고 붙여도 leaf 간선은 그대로다.
//
// 규칙: 처음 붙을 때는 build가 방금 현재 값으로 채웠으므로 평가하지 않는다. 쉬는 동안은 입력이 바뀌어도 결과 leaf가
// 바뀌지 않는다. 다시 붙이면 쉬는 동안 바뀐 입력으로 결과 leaf를 맞춘다.
//
// 식 바이트와 스코프를 직접 지어 store, 풀, 그래프를 VM으로 엮고 block.ts 함수로 가지 블록을 떼고 붙인다(컴파일러 없이).

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activateIf,
  appendForBlock,
  appendIfBlock,
  appendIterationBlock,
  attachBlock,
  childAt,
  detachBlock,
  NO_EDGE_START,
  NO_PARENT_BLOCK_NODE,
  removeBranchAt,
  type TBlock,
  THEN_INDEX,
} from "./block.ts";
import { EXPR_ADD, EXPR_LOAD_SMALL_INT, EXPR_LOAD_VAR, EXPR_MUL } from "./expr-opcode.ts";
import { Pool } from "./pool-allocator.ts";
import { STORE } from "./scope.ts";
import type { TScopeParentPool } from "./scope-uid.ts";
import { mount } from "./test-helpers/dom.ts"; // jsdom 전역 document 주입
import { vmOf } from "./test-helpers/expr-vm.ts";
import { observe } from "./test-helpers/observe.ts";

void mount;

const load = (slot: number) => [EXPR_LOAD_VAR, slot, 0];
// 이 파일의 식 인스턴스는 모두 scope 하나(root)에 있다.
const SCOPE_UID = 0;

// leaf 0은 조건, 1은 입력 a, 2는 `a * 10`의 결과, 3은 조건 식 인스턴스의 결과다. @if 블록의 then 가지 블록이 `a * 10` 식
// 인스턴스를 observe하고, 조건 식 인스턴스가 then 가지 블록으로 label then 고르기 간선을 건다(appendIfBlock이 건다).
// 결과 leaf 2는 식의 첫 값(10)이 아닌 0으로 시작해, 식을 다시 평가했는지를 결과 leaf로 구별한다.
const setup = () => {
  const timesTen = new Uint8Array([...load(0), EXPR_LOAD_SMALL_INT, 10, EXPR_MUL]);
  const vm = vmOf([true, 1, 0, true], [timesTen, new Uint8Array(load(0))]);
  const { store, graph } = vm;
  const blockPool: Pool<TBlock> = new Pool();
  const cond = graph.createNode(1, [STORE, 0], SCOPE_UID);
  vm.exprInstancePool.bindResultLeaf(cond, 3);
  const ifBlockNode = appendIfBlock(blockPool, graph, NO_PARENT_BLOCK_NODE, cond);
  document.createElement("div").append(blockPool.entries[ifBlockNode].anchor as Comment);
  // 부모 가지 블록이 없어, 늘 활성인 @if 블록이 조건 식 인스턴스를 observe한다.
  observe(graph, ifBlockNode, cond);
  const thenBlockNode = childAt(graph, ifBlockNode, THEN_INDEX);
  blockPool.entries[thenBlockNode].built = true;
  const exprInstanceIndex = graph.createNode(0, [STORE, 1], SCOPE_UID);
  observe(graph, thenBlockNode, exprInstanceIndex);
  vm.exprInstancePool.bindResultLeaf(exprInstanceIndex, 2);
  // VM이 조건 구독에서 하는 것과 같다. 가지를 붙인 뒤 값이 바뀐 결과 leaf를 통지한다.
  const show = () => {
    activateIf(store, graph, blockPool, ifBlockNode, THEN_INDEX);
    vm.notifyChangedNodes();
  };
  // 조건을 false로 바꾸고 가지를 뗀다. 테스트에는 조건 leaf를 구독해 가지를 바꾸는 구독이 없어 직접 뗀다.
  const hide = () => {
    store.set(0, false);
    detachBlock(store, graph, blockPool, ifBlockNode);
  };
  // detachBlock은 shownIndex를 두므로 다시 붙일 때는 activateIf가 아니라 attachBlock을 호출한다(부모 가지가 떼였다
  // 붙는 경우).
  const reshow = () => {
    store.set(0, true);
    attachBlock(store, graph, blockPool, ifBlockNode);
    vm.notifyChangedNodes();
  };
  // `a * 10`을 평가한 횟수. 조건 식은 세지 않는다.
  const timesTenRuns = () => {
    const { runExpr } = vm.evaluator;
    let runs = 0;
    vm.evaluator.runExpr = (...args) => {
      if (args[0] === timesTen) {
        runs++;
      }
      return runExpr(...args);
    };
    return () => runs;
  };
  return { store, graph, exprInstanceIndex, show, hide, reshow, timesTenRuns };
};

test("처음 붙을 때는 식을 다시 평가하지 않는다", () => {
  const { store, show } = setup();
  show();
  assert.equal(store.get(2), 0, "결과 leaf가 그대로다");

  store.set(1, 2);
  assert.equal(store.get(2), 20);
});

test("떼어도 leaf 간선은 남는다", () => {
  const { graph, exprInstanceIndex, show, hide } = setup();
  show();

  hide();

  assert.equal(graph.leafReadersOf(1), exprInstanceIndex);
});

test("회차 가지 블록을 지우면 그 블록이 observe하던 식 인스턴스의 결과 leaf를 반납한다", () => {
  const vm = vmOf([1, 1, 0, 0], [new Uint8Array([...load(0), ...load(1), EXPR_ADD])]);
  const { store, graph } = vm;
  const blockPool: Pool<TBlock> = new Pool();
  const scopeParentPool: TScopeParentPool = new Pool<number>();
  const forBlockNode = appendForBlock(blockPool, graph, NO_PARENT_BLOCK_NODE);
  document.createElement("div").append(blockPool.entries[forBlockNode].anchor as Comment);
  const rowBlockNode = appendIterationBlock(blockPool, graph, forBlockNode, NO_EDGE_START);
  // 식 인스턴스 하나가 입력 leaf 둘(0, 1)을 읽고 결과 leaf는 2다.
  const exprInstanceIndex = graph.createNode(0, [STORE, 0, STORE, 1], SCOPE_UID);
  observe(graph, rowBlockNode, exprInstanceIndex);
  vm.exprInstancePool.bindResultLeaf(exprInstanceIndex, 2);

  removeBranchAt(store, graph, scopeParentPool, blockPool, forBlockNode, 0);

  assert.deepEqual([store.alloc([9]), store.alloc([9])], [2, 4], "2는 한 번만 반납되어 재사용되고 다음은 끝에 붙는다");
});

test("쉬는 동안은 입력이 바뀌어도 평가하지 않고, 다시 붙이면 바뀐 입력으로 한 번 평가해 결과 leaf를 맞춘다", () => {
  const { store, show, hide, reshow, timesTenRuns } = setup();
  show();
  hide();
  const runs = timesTenRuns();
  store.set(1, 2);
  store.set(1, 3);
  assert.equal(runs(), 0, "쉬는 동안은 평가하지 않는다");

  reshow();

  assert.equal(runs(), 1);
  assert.equal(store.get(2), 30);
});

test("쉬는 동안 입력이 바뀌지 않았으면 다시 붙여도 식을 평가하지 않는다", () => {
  const { show, hide, reshow, timesTenRuns } = setup();
  show();
  hide();
  const runs = timesTenRuns();

  reshow();

  assert.equal(runs(), 0);
});
