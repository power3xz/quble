// 런타임 그래프의 간선 목록 - 간선 하나를 끝점의 incoming에서 [시작점, label]로, 시작점의 outgoing에서 [끝점, label]로
// 읽고, 간선을 지우면 그 간선만 양 끝 노드의 목록에서 빠진다. 간선 종류마다 목록이 따로다.
//
// 지우는 테스트는 지우기 전에 간선이 있는 것을 먼저 확인한다. 그래야 지운 뒤에 없는 것이 지워서 없어진 것이다.

import assert from "node:assert/strict";
import { test } from "node:test";
import { EDGE_CHOOSE, EDGE_GROUP, EDGE_INPUT, LABEL_ELSE, LABEL_THEN, RuntimeGraph } from "./runtime-graph.ts";

test("간선을 더하면 끝점의 incoming에 [시작점, label], 시작점의 outgoing에 [끝점, label]이 든다", () => {
  const graph = new RuntimeGraph();
  graph.addEdge(0, 1, EDGE_CHOOSE, LABEL_THEN);

  assert.deepEqual(graph.incomingOf(1, EDGE_CHOOSE), [0, LABEL_THEN]);
  assert.deepEqual(graph.outgoingOf(0, EDGE_CHOOSE), [1, LABEL_THEN]);
  assert.equal(graph.incomingOf(0, EDGE_CHOOSE), undefined, "시작점에는 incoming이 없다");
  assert.equal(graph.outgoingOf(1, EDGE_CHOOSE), undefined, "끝점에는 outgoing이 없다");
});

test("간선을 지우면 그 간선만 끝점의 incoming과 시작점의 outgoing에서 빠진다", () => {
  const graph = new RuntimeGraph();
  graph.addEdge(0, 1, EDGE_CHOOSE, LABEL_THEN);
  graph.addEdge(2, 1, EDGE_CHOOSE, LABEL_ELSE);
  graph.addEdge(0, 3, EDGE_CHOOSE, LABEL_THEN);
  assert.deepEqual(graph.incomingOf(1, EDGE_CHOOSE), [0, LABEL_THEN, 2, LABEL_ELSE]);
  assert.deepEqual(graph.outgoingOf(0, EDGE_CHOOSE), [1, LABEL_THEN, 3, LABEL_THEN]);

  graph.removeEdge(0, 1, EDGE_CHOOSE, LABEL_THEN);

  assert.deepEqual(graph.incomingOf(1, EDGE_CHOOSE), [2, LABEL_ELSE], "2 -> 1은 남는다");
  assert.deepEqual(graph.outgoingOf(0, EDGE_CHOOSE), [3, LABEL_THEN], "0 -> 3은 남는다");
});

test("시작점과 끝점이 같은 간선이 둘이면 label이 같은 간선만 지운다", () => {
  // `@if (c) { ${x} } @else { ${x} }`에서 두 가지가 x를 공유하면 c -> x 간선이 then과 else로 둘이다.
  const graph = new RuntimeGraph();
  graph.addEdge(0, 1, EDGE_CHOOSE, LABEL_THEN);
  graph.addEdge(0, 1, EDGE_CHOOSE, LABEL_ELSE);
  assert.deepEqual(graph.incomingOf(1, EDGE_CHOOSE), [0, LABEL_THEN, 0, LABEL_ELSE]);

  graph.removeEdge(0, 1, EDGE_CHOOSE, LABEL_ELSE);

  assert.deepEqual(graph.incomingOf(1, EDGE_CHOOSE), [0, LABEL_THEN]);
  assert.deepEqual(graph.outgoingOf(0, EDGE_CHOOSE), [1, LABEL_THEN]);
});

test("종류가 다른 간선은 목록이 따로라, 양 끝과 label이 같아도 지우는 종류의 간선만 빠진다", () => {
  // 묶음 간선의 label 0은 개수 @for의 행 0이고, 값 입력 간선의 label 0은 입력 자리 0이다. 숫자가 같아도 다른 간선이다.
  const graph = new RuntimeGraph();
  graph.addEdge(0, 1, EDGE_GROUP, 0);
  graph.addEdge(0, 1, EDGE_INPUT, 0);
  assert.deepEqual(graph.incomingOf(1, EDGE_GROUP), [0, 0]);
  assert.deepEqual(graph.incomingOf(1, EDGE_INPUT), [0, 0]);

  graph.removeEdge(0, 1, EDGE_INPUT, 0);

  assert.deepEqual(graph.incomingOf(1, EDGE_GROUP), [0, 0], "묶음 간선은 남는다");
  assert.deepEqual(graph.outgoingOf(0, EDGE_GROUP), [1, 0]);
  assert.equal(graph.incomingOf(1, EDGE_INPUT), undefined);
  assert.equal(graph.outgoingOf(0, EDGE_INPUT), undefined);
});

test("노드의 마지막 간선을 지우면 그 노드의 목록이 undefined가 된다", () => {
  const graph = new RuntimeGraph();
  graph.addEdge(0, 1, EDGE_INPUT, 2);
  assert.deepEqual(graph.incomingOf(1, EDGE_INPUT), [0, 2]);

  graph.removeEdge(0, 1, EDGE_INPUT, 2);

  assert.equal(graph.incomingOf(1, EDGE_INPUT), undefined);
  assert.equal(graph.outgoingOf(0, EDGE_INPUT), undefined);
});

test("낡음 표시는 표시한 노드에만 켜지고 지우면 꺼진다", () => {
  const graph = new RuntimeGraph();
  graph.addEdge(0, 1, EDGE_INPUT, 0);

  graph.markStale(1);
  assert.equal(graph.isStale(1), true);
  assert.equal(graph.isStale(0), false, "이어진 노드는 그대로다");

  graph.clearStale(1);
  assert.equal(graph.isStale(1), false);
});

test("clear하면 낡음 표시도 없어진다", () => {
  const graph = new RuntimeGraph();
  graph.addEdge(0, 1, EDGE_INPUT, 0);
  graph.markStale(1);
  assert.equal(graph.isStale(1), true);

  graph.clear();

  assert.equal(graph.isStale(1), false);
});

// 활성 간선 테스트는 삼항 모양을 쓴다. 삼항은 입력 자리 0에 cond, 1에 참 갈래, 2에 거짓 갈래를 둔다.
const COND_POSITION = 0;
const THEN_POSITION = 1;
const ELSE_POSITION = 2;
const COND_BIT = 1 << COND_POSITION;
const THEN_BIT = 1 << THEN_POSITION;
const ELSE_BIT = 1 << ELSE_POSITION;

test("활성 간선을 설정하지 않은 노드는 들어오는 간선이 모두 활성이다", () => {
  const graph = new RuntimeGraph();
  graph.addEdge(0, 2, EDGE_INPUT, COND_POSITION);
  graph.addEdge(1, 2, EDGE_INPUT, THEN_POSITION);

  assert.equal(graph.isEdgeActive(2, COND_POSITION), true);
  assert.equal(graph.isEdgeActive(2, THEN_POSITION), true);
});

test("활성 간선은 설정한 노드에만 적용되고 다시 설정하면 바뀐다", () => {
  // 삼항 노드 3이 cond와 참 갈래를 읽다가 거짓 갈래로 바꾼다. 노드 4는 노드 1을 읽는 다른 노드다.
  const graph = new RuntimeGraph();
  graph.addEdge(0, 3, EDGE_INPUT, COND_POSITION);
  graph.addEdge(1, 3, EDGE_INPUT, THEN_POSITION);
  graph.addEdge(1, 4, EDGE_INPUT, COND_POSITION);

  graph.setActiveEdges(3, COND_BIT | THEN_BIT);
  assert.equal(graph.isEdgeActive(3, COND_POSITION), true);
  assert.equal(graph.isEdgeActive(3, THEN_POSITION), true);
  assert.equal(graph.isEdgeActive(3, ELSE_POSITION), false);
  assert.equal(graph.isEdgeActive(4, COND_POSITION), true, "다른 노드는 그대로다");

  graph.setActiveEdges(3, COND_BIT | ELSE_BIT);
  assert.equal(graph.isEdgeActive(3, THEN_POSITION), false);
  assert.equal(graph.isEdgeActive(3, ELSE_POSITION), true);
});

test("resetActiveEdges하면 들어오는 간선이 모두 활성으로 돌아간다", () => {
  const graph = new RuntimeGraph();
  graph.addEdge(0, 1, EDGE_INPUT, COND_POSITION);
  graph.addEdge(2, 1, EDGE_INPUT, ELSE_POSITION);
  graph.setActiveEdges(1, COND_BIT);
  assert.equal(graph.isEdgeActive(1, ELSE_POSITION), false);

  graph.resetActiveEdges(1);

  assert.equal(graph.isEdgeActive(1, ELSE_POSITION), true);
});

test("clear하면 활성 간선 설정도 없어진다", () => {
  const graph = new RuntimeGraph();
  graph.addEdge(0, 1, EDGE_INPUT, COND_POSITION);
  graph.addEdge(2, 1, EDGE_INPUT, ELSE_POSITION);
  graph.setActiveEdges(1, COND_BIT);
  assert.equal(graph.isEdgeActive(1, ELSE_POSITION), false);

  graph.clear();

  assert.equal(graph.isEdgeActive(1, ELSE_POSITION), true);
});

// 낡음 표시 전파 - 노드의 값이 바뀌면 그 값을 활성 값 입력 간선으로 읽는 노드를 따라가며 낡음 표시를 켠다.
test("낡음 표시는 값 입력 간선을 깊이 우선으로 따라가며 켜고, 새로 켠 노드를 그 순서로 reached에 담는다", () => {
  //   0 -> 1 -> 3
  //   0 -> 2 -> 3
  const graph = new RuntimeGraph();
  graph.addEdge(0, 1, EDGE_INPUT, 0);
  graph.addEdge(0, 2, EDGE_INPUT, 0);
  graph.addEdge(1, 3, EDGE_INPUT, 0);
  graph.addEdge(2, 3, EDGE_INPUT, 1);
  const reached: number[] = [];

  graph.markStaleDownstream(0, reached);

  assert.deepEqual(reached, [1, 3, 2], "3은 1을 거쳐 먼저 켜지고, 2를 거쳐 다시 닿을 때는 이미 낡아 담지 않는다");
  assert.equal(graph.isStale(1), true);
  assert.equal(graph.isStale(2), true);
  assert.equal(graph.isStale(3), true);
  assert.equal(graph.isStale(0), false, "시작 노드는 켜지 않는다");
});

test("이미 낡은 노드에서 멈춰 그 아래로 내려가지 않는다", () => {
  //   0 -> 1 -> 2, 1은 이미 낡음
  const graph = new RuntimeGraph();
  graph.addEdge(0, 1, EDGE_INPUT, 0);
  graph.addEdge(1, 2, EDGE_INPUT, 0);
  graph.markStale(1);
  const reached: number[] = [];

  graph.markStaleDownstream(0, reached);

  assert.deepEqual(reached, []);
  assert.equal(graph.isStale(2), false, "1이 이미 낡았으면 그 아래는 이미 표시되어 있다고 본다");
});

test("활성이 아닌 값 입력 간선으로는 낡음 표시를 올리지 않는다", () => {
  // 삼항 1이 거짓 갈래를 골라 참 갈래 자리로 들어오는 0 -> 1은 활성이 아니다.
  const graph = new RuntimeGraph();
  graph.addEdge(0, 1, EDGE_INPUT, THEN_POSITION);
  graph.setActiveEdges(1, COND_BIT | ELSE_BIT);
  const reached: number[] = [];

  graph.markStaleDownstream(0, reached);

  assert.deepEqual(reached, []);
  assert.equal(graph.isStale(1), false);
});

test("고르기 간선과 묶음 간선으로는 낡음 표시를 올리지 않는다", () => {
  const graph = new RuntimeGraph();
  graph.addEdge(0, 1, EDGE_CHOOSE, LABEL_THEN);
  graph.addEdge(0, 2, EDGE_GROUP, 0);
  const reached: number[] = [];

  graph.markStaleDownstream(0, reached);

  assert.deepEqual(reached, []);
  assert.equal(graph.isStale(1), false);
  assert.equal(graph.isStale(2), false);
});

test("노드 값은 설정한 노드에만 들어가고, 설정하지 않은 노드는 undefined다", () => {
  const graph = new RuntimeGraph();

  graph.setValue(1, "a");

  assert.equal(graph.valueOf(1), "a");
  assert.equal(graph.valueOf(0), undefined);
  assert.equal(graph.valueOf(2), undefined);
});

test("clear하면 노드 값도 없어진다", () => {
  const graph = new RuntimeGraph();
  graph.setValue(1, "a");
  assert.equal(graph.valueOf(1), "a");

  graph.clear();

  assert.equal(graph.valueOf(1), undefined);
});

test("observer 수는 더하고 뺀 만큼이고, 한 번도 더하지 않은 노드는 0이다", () => {
  const graph = new RuntimeGraph();

  graph.addObserver(1);
  graph.addObserver(1);
  graph.removeObserver(1);

  assert.equal(graph.observerCountOf(1), 1);
  assert.equal(graph.observerCountOf(0), 0);
});

test("clear하면 observer 수도 0이 된다", () => {
  const graph = new RuntimeGraph();
  graph.addObserver(1);
  assert.equal(graph.observerCountOf(1), 1);

  graph.clear();

  assert.equal(graph.observerCountOf(1), 0);
});

test("clear하면 모든 종류의 간선이 없어진다", () => {
  const graph = new RuntimeGraph();
  graph.addEdge(0, 1, EDGE_CHOOSE, LABEL_THEN);
  graph.addEdge(0, 1, EDGE_INPUT, 0);
  assert.deepEqual(graph.incomingOf(1, EDGE_CHOOSE), [0, LABEL_THEN]);
  assert.deepEqual(graph.incomingOf(1, EDGE_INPUT), [0, 0]);

  graph.clear();

  assert.equal(graph.incomingOf(1, EDGE_CHOOSE), undefined);
  assert.equal(graph.incomingOf(1, EDGE_INPUT), undefined);
  assert.equal(graph.outgoingOf(0, EDGE_CHOOSE), undefined);
  assert.equal(graph.outgoingOf(0, EDGE_INPUT), undefined);
});
