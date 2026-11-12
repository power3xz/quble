// 런타임 그래프의 간선 목록 - 간선 하나를 끝점의 incoming에서 [시작점, 값]으로, 시작점의 outgoing에서 [끝점, 값]으로
// 읽고, 간선을 지우면 그 간선만 양 끝 노드의 목록에서 빠진다. 간선 종류마다 목록이 따로다.
//
// 지우는 테스트는 지우기 전에 간선이 있는 것을 먼저 확인한다. 그래야 지운 뒤에 없는 것이 지워서 없어진 것이다.

import assert from "node:assert/strict";
import { test } from "node:test";
import { EDGE_CHOOSE, EDGE_INPUT, LABEL_ELSE, LABEL_THEN, RuntimeGraph } from "./runtime-graph.ts";

test("간선을 더하면 끝점의 incoming에 [시작점, 값], 시작점의 outgoing에 [끝점, 값]이 든다", () => {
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

test("시작점과 끝점이 같은 간선이 둘이면 값이 같은 간선만 지운다", () => {
  // `@if (c) { ${x} } @else { ${x} }`에서 두 가지가 x를 공유하면 c -> x 간선이 then과 else로 둘이다.
  const graph = new RuntimeGraph();
  graph.addEdge(0, 1, EDGE_CHOOSE, LABEL_THEN);
  graph.addEdge(0, 1, EDGE_CHOOSE, LABEL_ELSE);
  assert.deepEqual(graph.incomingOf(1, EDGE_CHOOSE), [0, LABEL_THEN, 0, LABEL_ELSE]);

  graph.removeEdge(0, 1, EDGE_CHOOSE, LABEL_ELSE);

  assert.deepEqual(graph.incomingOf(1, EDGE_CHOOSE), [0, LABEL_THEN]);
  assert.deepEqual(graph.outgoingOf(0, EDGE_CHOOSE), [1, LABEL_THEN]);
});

test("종류가 다른 간선은 목록이 따로라, 양 끝과 값이 같아도 지우는 종류의 간선만 빠진다", () => {
  // 고르기 간선의 값 0은 개수 @for의 행 0이고, 값 입력 간선의 값 0은 입력 자리 0이다. 숫자가 같아도 다른 간선이다.
  const graph = new RuntimeGraph();
  graph.addEdge(0, 1, EDGE_CHOOSE, 0);
  graph.addEdge(0, 1, EDGE_INPUT, 0);
  assert.deepEqual(graph.incomingOf(1, EDGE_CHOOSE), [0, 0]);
  assert.deepEqual(graph.incomingOf(1, EDGE_INPUT), [0, 0]);

  graph.removeEdge(0, 1, EDGE_INPUT, 0);

  assert.deepEqual(graph.incomingOf(1, EDGE_CHOOSE), [0, 0], "고르기 간선은 남는다");
  assert.deepEqual(graph.outgoingOf(0, EDGE_CHOOSE), [1, 0]);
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
