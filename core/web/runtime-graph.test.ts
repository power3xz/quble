// 런타임 그래프의 간선 목록 - 간선 하나를 끝점의 incoming에서 [시작점, label]로, 시작점의 outgoing에서 [끝점, label]로
// 읽고, 간선을 지우면 그 간선만 양 끝 노드의 목록에서 빠진다. 간선 종류마다 목록이 따로다.
//
// 지우는 테스트는 지우기 전에 간선이 있는 것을 먼저 확인한다. 그래야 지운 뒤에 없는 것이 지워서 없어진 것이다.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  COND_POSITION,
  EDGE_CHOOSE,
  EDGE_GROUP,
  EDGE_INPUT,
  ELSE_POSITION,
  LABEL_ELSE,
  LABEL_THEN,
  NODE_CALC,
  NODE_TERNARY,
  RuntimeGraph,
  THEN_POSITION,
} from "./runtime-graph.ts";

// 노드를 평가하지 않는 테스트의 식 층. 평가가 호출되면 테스트가 잘못된 것이다. 반납은 그래프 상태만 보므로 아무것도
// 하지 않는다.
const UNUSED_EVALUATOR: ConstructorParameters<typeof RuntimeGraph>[0] = {
  evaluateNode: () => {
    throw new Error("평가하지 않는 테스트다");
  },
  operandValue: () => {
    throw new Error("평가하지 않는 테스트다");
  },
  writeResult: () => {},
  free: () => {},
};

// 평가한 노드를 순서대로 evaluated에 담고, newValues[node]를 그 노드의 새 값으로 돌려주는 평가기를 단 그래프.
const recordingGraphOf = (newValues: Record<number, unknown>) => {
  const evaluated: number[] = [];
  const graph = new RuntimeGraph({
    ...UNUSED_EVALUATOR,
    evaluateNode: (node) => {
      evaluated.push(node);
      return newValues[node];
    },
  });
  return { graph, evaluated };
};

test("간선을 더하면 끝점의 incoming에 [시작점, label], 시작점의 outgoing에 [끝점, label]이 든다", () => {
  const graph = new RuntimeGraph(UNUSED_EVALUATOR);
  graph.addEdge(0, 1, EDGE_CHOOSE, LABEL_THEN);

  assert.deepEqual(graph.incomingOf(1, EDGE_CHOOSE), [0, LABEL_THEN]);
  assert.deepEqual(graph.outgoingOf(0, EDGE_CHOOSE), [1, LABEL_THEN]);
  assert.equal(graph.incomingOf(0, EDGE_CHOOSE), undefined, "시작점에는 incoming이 없다");
  assert.equal(graph.outgoingOf(1, EDGE_CHOOSE), undefined, "끝점에는 outgoing이 없다");
});

test("간선을 지우면 그 간선만 끝점의 incoming과 시작점의 outgoing에서 빠진다", () => {
  const graph = new RuntimeGraph(UNUSED_EVALUATOR);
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
  const graph = new RuntimeGraph(UNUSED_EVALUATOR);
  graph.addEdge(0, 1, EDGE_CHOOSE, LABEL_THEN);
  graph.addEdge(0, 1, EDGE_CHOOSE, LABEL_ELSE);
  assert.deepEqual(graph.incomingOf(1, EDGE_CHOOSE), [0, LABEL_THEN, 0, LABEL_ELSE]);

  graph.removeEdge(0, 1, EDGE_CHOOSE, LABEL_ELSE);

  assert.deepEqual(graph.incomingOf(1, EDGE_CHOOSE), [0, LABEL_THEN]);
  assert.deepEqual(graph.outgoingOf(0, EDGE_CHOOSE), [1, LABEL_THEN]);
});

test("종류가 다른 간선은 목록이 따로라, 양 끝과 label이 같아도 지우는 종류의 간선만 빠진다", () => {
  // 묶음 간선의 label 0은 개수 @for의 행 0이고, 값 입력 간선의 label 0은 입력 자리 0이다. 숫자가 같아도 다른 간선이다.
  const graph = new RuntimeGraph(UNUSED_EVALUATOR);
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
  const graph = new RuntimeGraph(UNUSED_EVALUATOR);
  graph.addEdge(0, 1, EDGE_INPUT, 2);
  assert.deepEqual(graph.incomingOf(1, EDGE_INPUT), [0, 2]);

  graph.removeEdge(0, 1, EDGE_INPUT, 2);

  assert.equal(graph.incomingOf(1, EDGE_INPUT), undefined);
  assert.equal(graph.outgoingOf(0, EDGE_INPUT), undefined);
});

test("낡음 표시는 표시한 노드에만 켜지고 지우면 꺼진다", () => {
  const graph = new RuntimeGraph(UNUSED_EVALUATOR);
  graph.addEdge(0, 1, EDGE_INPUT, 0);

  graph.markStale(1);
  assert.equal(graph.isStale(1), true);
  assert.equal(graph.isStale(0), false, "이어진 노드는 그대로다");

  graph.clearStale(1);
  assert.equal(graph.isStale(1), false);
});

test("clear하면 낡음 표시도 없어진다", () => {
  const graph = new RuntimeGraph(UNUSED_EVALUATOR);
  graph.addEdge(0, 1, EDGE_INPUT, 0);
  graph.markStale(1);
  assert.equal(graph.isStale(1), true);

  graph.clear();

  assert.equal(graph.isStale(1), false);
});

// 활성 간선 테스트는 삼항 모양을 쓴다. 삼항은 입력 자리 0에 cond, 1에 참 갈래, 2에 거짓 갈래를 둔다.
const COND_BIT = 1 << COND_POSITION;
const THEN_BIT = 1 << THEN_POSITION;
const ELSE_BIT = 1 << ELSE_POSITION;

test("활성 간선을 설정하지 않은 노드는 들어오는 간선이 모두 활성이다", () => {
  const graph = new RuntimeGraph(UNUSED_EVALUATOR);
  graph.addEdge(0, 2, EDGE_INPUT, COND_POSITION);
  graph.addEdge(1, 2, EDGE_INPUT, THEN_POSITION);

  assert.equal(graph.isEdgeActive(2, COND_POSITION), true);
  assert.equal(graph.isEdgeActive(2, THEN_POSITION), true);
});

test("활성 간선은 설정한 노드에만 적용되고 다시 설정하면 바뀐다", () => {
  // 삼항 노드 3이 cond와 참 갈래를 읽다가 거짓 갈래로 바꾼다. 노드 4는 노드 1을 읽는 다른 노드다.
  const graph = new RuntimeGraph(UNUSED_EVALUATOR);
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
  const graph = new RuntimeGraph(UNUSED_EVALUATOR);
  graph.addEdge(0, 1, EDGE_INPUT, COND_POSITION);
  graph.addEdge(2, 1, EDGE_INPUT, ELSE_POSITION);
  graph.setActiveEdges(1, COND_BIT);
  assert.equal(graph.isEdgeActive(1, ELSE_POSITION), false);

  graph.resetActiveEdges(1);

  assert.equal(graph.isEdgeActive(1, ELSE_POSITION), true);
});

test("clear하면 활성 간선 설정도 없어진다", () => {
  const graph = new RuntimeGraph(UNUSED_EVALUATOR);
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
  const graph = new RuntimeGraph(UNUSED_EVALUATOR);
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
  const graph = new RuntimeGraph(UNUSED_EVALUATOR);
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
  const graph = new RuntimeGraph(UNUSED_EVALUATOR);
  graph.addEdge(0, 1, EDGE_INPUT, THEN_POSITION);
  graph.setActiveEdges(1, COND_BIT | ELSE_BIT);
  const reached: number[] = [];

  graph.markStaleDownstream(0, reached);

  assert.deepEqual(reached, []);
  assert.equal(graph.isStale(1), false);
});

test("고르기 간선과 묶음 간선으로는 낡음 표시를 올리지 않는다", () => {
  const graph = new RuntimeGraph(UNUSED_EVALUATOR);
  graph.addEdge(0, 1, EDGE_CHOOSE, LABEL_THEN);
  graph.addEdge(0, 2, EDGE_GROUP, 0);
  const reached: number[] = [];

  graph.markStaleDownstream(0, reached);

  assert.deepEqual(reached, []);
  assert.equal(graph.isStale(1), false);
  assert.equal(graph.isStale(2), false);
});

test("노드 값은 설정한 노드에만 들어가고, 설정하지 않은 노드는 undefined다", () => {
  const graph = new RuntimeGraph(UNUSED_EVALUATOR);

  graph.setValue(1, "a");

  assert.equal(graph.valueOf(1), "a");
  assert.equal(graph.valueOf(0), undefined);
  assert.equal(graph.valueOf(2), undefined);
});

test("clear하면 노드 값도 없어진다", () => {
  const graph = new RuntimeGraph(UNUSED_EVALUATOR);
  graph.setValue(1, "a");
  assert.equal(graph.valueOf(1), "a");

  graph.clear();

  assert.equal(graph.valueOf(1), undefined);
});

test("observer 수는 더하고 뺀 만큼이고, 한 번도 더하지 않은 노드는 0이다", () => {
  const graph = new RuntimeGraph(UNUSED_EVALUATOR);

  graph.addObserver(1);
  graph.addObserver(1);
  graph.removeObserver(1);

  assert.equal(graph.observerCountOf(1), 1);
  assert.equal(graph.observerCountOf(0), 0);
});

// 반납한 노드를 순서대로 freed에 담는 그래프.
const freeingGraph = () => {
  const freed: number[] = [];
  const graph = new RuntimeGraph({ ...UNUSED_EVALUATOR, free: (node) => freed.push(node) });
  return { graph, freed };
};

test("observer가 0이 되고 값 입력으로 읽는 노드도 없으면 반납한다", () => {
  const { graph, freed } = freeingGraph();
  graph.addObserver(0);
  graph.addObserver(0);

  graph.removeObserver(0);
  assert.deepEqual(freed, [], "observer가 남아 있으면 반납하지 않는다");
  graph.removeObserver(0);

  assert.deepEqual(freed, [0]);
});

test("값 입력으로 읽는 노드가 있으면 observer가 0이어도 반납하지 않고, 그 간선을 지우면 반납한다", () => {
  const { graph, freed } = freeingGraph();
  graph.addObserver(0);
  graph.addEdge(0, 1, EDGE_INPUT, 0);

  graph.removeObserver(0);
  assert.deepEqual(freed, []);
  graph.removeEdge(0, 1, EDGE_INPUT, 0);

  assert.deepEqual(freed, [0]);
});

test("고르기 간선을 지워도 시작점은 반납하지 않는다", () => {
  const { graph, freed } = freeingGraph();
  graph.addEdge(0, 1, EDGE_CHOOSE, LABEL_THEN);

  graph.removeEdge(0, 1, EDGE_CHOOSE, LABEL_THEN);

  assert.deepEqual(freed, []);
});

test("노드를 반납하면 들어오는 값 입력 간선을 놓아, 다른 쪽이 읽지 않는 입력 노드도 함께 반납한다", () => {
  // 0 -> 2 (자리 0), 1 -> 2 (자리 1). 1은 3도 읽는다.
  const { graph, freed } = freeingGraph();
  graph.addEdge(0, 2, EDGE_INPUT, 0);
  graph.addEdge(1, 2, EDGE_INPUT, 1);
  graph.addEdge(1, 3, EDGE_INPUT, 0);
  graph.addObserver(2);

  graph.removeObserver(2);

  assert.deepEqual(freed, [2, 0]);
  assert.equal(graph.incomingOf(2, EDGE_INPUT), undefined);
  assert.deepEqual(graph.outgoingOf(1, EDGE_INPUT), [3, 0]);
});

test("반납한 노드는 낡음 표시, 노드 값, 활성 간선 설정을 물려주지 않는다", () => {
  const { graph } = freeingGraph();
  graph.addObserver(0);
  graph.markStale(0);
  graph.setValue(0, "a");
  graph.setActiveEdges(0, 0b01);

  graph.removeObserver(0);

  assert.equal(graph.isStale(0), false);
  assert.equal(graph.valueOf(0), undefined);
  assert.equal(graph.isEdgeActive(0, 1), true);
});

test("leaf 간선을 목록으로 걸면 자리 순서로 들고, 같은 leaf를 여러 자리에서 읽어도 읽는 노드에 한 번 든다", () => {
  const graph = new RuntimeGraph(UNUSED_EVALUATOR);

  graph.setLeafEdges(0, [5, 6, 5, -1]);

  assert.deepEqual(graph.leafEdgesOf(0), [5, 6, 5, -1]);
  assert.equal(graph.leafReadersOf(5), 0);
  assert.equal(graph.leafReadersOf(6), 0);
});

test("leaf 간선을 읽는 노드가 둘이면 Set으로 든다", () => {
  const graph = new RuntimeGraph(UNUSED_EVALUATOR);

  graph.setLeafEdges(0, [5]);
  graph.setLeafEdges(1, [5]);

  assert.deepEqual(graph.leafReadersOf(5), new Set([0, 1]));
});

test("자리 하나의 leaf를 바꾸면 옛 leaf는 다른 자리도 읽지 않을 때만 읽는 노드에서 빠진다", () => {
  const graph = new RuntimeGraph(UNUSED_EVALUATOR);
  graph.setLeafEdges(0, [5, 6, 5]);

  graph.setLeafEdge(0, 0, 7);
  assert.equal(graph.leafReadersOf(5), 0, "자리 2가 아직 5를 읽는다");
  graph.setLeafEdge(0, 2, -1);

  assert.deepEqual(graph.leafEdgesOf(0), [7, 6, -1]);
  assert.equal(graph.leafReadersOf(5), undefined);
  assert.equal(graph.leafReadersOf(7), 0);
});

test("목록 끝 다음 자리에 leaf를 걸면 자리가 늘어난다", () => {
  const graph = new RuntimeGraph(UNUSED_EVALUATOR);
  graph.setLeafEdges(0, [5]);

  graph.setLeafEdge(0, 1, 6);

  assert.deepEqual(graph.leafEdgesOf(0), [5, 6]);
  assert.equal(graph.leafReadersOf(6), 0);
});

test("노드를 반납하면 leaf 간선도 지운다", () => {
  const { graph } = freeingGraph();
  graph.addObserver(0);
  graph.setLeafEdges(0, [5, 6]);

  graph.removeObserver(0);

  assert.equal(graph.leafEdgesOf(0), undefined);
  assert.equal(graph.leafReadersOf(5), undefined);
  assert.equal(graph.leafReadersOf(6), undefined);
});

// 삼항 노드 0의 피연산자 값을 operands[자리]로 돌려주고, 꺼낸 자리를 순서대로 read에 담는 그래프.
const ternaryGraphOf = (operands: unknown[]) => {
  const read: number[] = [];
  const graph = new RuntimeGraph({
    ...UNUSED_EVALUATOR,
    operandValue: (_node, position) => {
      read.push(position);
      return operands[position];
    },
  });
  graph.addNode(0, NODE_TERNARY);
  return { graph, read };
};

test("삼항 노드는 cond가 truthy면 참 갈래만 꺼내고 그 간선만 활성으로 둔다", () => {
  const { graph, read } = ternaryGraphOf([1, "then", "else"]);

  graph.request(0);

  assert.deepEqual(read, [COND_POSITION, THEN_POSITION]);
  assert.equal(graph.valueOf(0), "then");
  assert.equal(graph.isEdgeActive(0, THEN_POSITION), true);
  assert.equal(graph.isEdgeActive(0, ELSE_POSITION), false);
});

test("삼항 노드는 cond가 falsy면 거짓 갈래만 꺼내고, 떠난 갈래의 leaf 간선을 지운다", () => {
  const { graph, read } = ternaryGraphOf([0, "then", "else"]);
  graph.setLeafEdges(0, [-1, 5, -1]);

  graph.request(0);

  assert.deepEqual(read, [COND_POSITION, ELSE_POSITION]);
  assert.equal(graph.valueOf(0), "else");
  assert.equal(graph.isEdgeActive(0, THEN_POSITION), false);
  assert.deepEqual(graph.leafEdgesOf(0), [-1, -1, -1]);
  assert.equal(graph.leafReadersOf(5), undefined);
});

test("다시 센 값이 지난 값과 같으면 writeResult를 호출하지 않는다", () => {
  const written: unknown[] = [];
  const graph = new RuntimeGraph({
    ...UNUSED_EVALUATOR,
    evaluateNode: () => Number.NaN,
    writeResult: (_node, value) => written.push(value),
  });
  graph.addNode(0, NODE_CALC);
  graph.request(0);
  assert.equal(written.length, 1, "처음 센 값은 기록한다");

  graph.markStale(0);
  graph.request(0);

  assert.equal(written.length, 1, "NaN이 그대로면 바뀌지 않은 것이다");
});

test("clear하면 observer 수도 0이 된다", () => {
  const graph = new RuntimeGraph(UNUSED_EVALUATOR);
  graph.addObserver(1);
  assert.equal(graph.observerCountOf(1), 1);

  graph.clear();

  assert.equal(graph.observerCountOf(1), 0);
});

test("clear하면 모든 종류의 간선이 없어진다", () => {
  const graph = new RuntimeGraph(UNUSED_EVALUATOR);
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

test("낡은 노드를 요청하면 평가해 값을 기록하고 낡음 표시를 지우며, 낡지 않은 노드는 평가하지 않는다", () => {
  const { graph, evaluated } = recordingGraphOf({ 0: "a" });
  graph.addObserver(0);
  graph.markStale(0);

  assert.equal(graph.request(0), true);
  assert.deepEqual(evaluated, [0]);
  assert.equal(graph.valueOf(0), "a");
  assert.equal(graph.isStale(0), false);

  assert.equal(graph.request(0), true);
  assert.deepEqual(evaluated, [0], "낡지 않아 다시 평가하지 않는다");
});

test("고르기 간선의 시작점을 먼저 평가하고, 그 값이 label과 맞으면 끝점을 평가한다", () => {
  // `@if (c) { ${x} }` - [c(0)] --(then)--> [x(1)]. c는 root 가지가 든다.
  const { graph, evaluated } = recordingGraphOf({ 0: true, 1: "x" });
  graph.addObserver(0);
  graph.addObserver(1);
  graph.addEdge(0, 1, EDGE_CHOOSE, LABEL_THEN);
  graph.markStale(0);
  graph.markStale(1);

  assert.equal(graph.request(1), true);
  assert.deepEqual(evaluated, [0, 1]);
});

test("겹친 @if에서 바깥 조건이 고르지 않으면 안쪽 조건의 낡은 값이 맞아도 끝점을 평가하지 않는다", () => {
  // [c1(0)] --(then)--> [c2(1)] --(then)--> [x(2)]. c1은 false로 셌고, c2는 낡았는데 지난 값이 true다.
  const { graph, evaluated } = recordingGraphOf({});
  graph.addObserver(0);
  graph.addObserver(1);
  graph.addEdge(0, 1, EDGE_CHOOSE, LABEL_THEN);
  graph.addObserver(2);
  graph.addEdge(1, 2, EDGE_CHOOSE, LABEL_THEN);
  graph.setValue(0, false);
  graph.setValue(1, true);
  graph.markStale(1);
  graph.markStale(2);

  assert.equal(graph.request(2), false);
  assert.deepEqual(evaluated, []);
  assert.equal(graph.isStale(1), true, "평가 대상이 아니면 낡음 표시를 그대로 둔다");
  assert.equal(graph.isStale(2), true);
});

test("묶음 간선은 행 번호가 행 수보다 작을 때만 끝점을 평가한다", () => {
  // 행 수 노드(0)의 값이 2다. 행 1의 노드(1)는 평가하고, 행 2의 노드(2)는 평가하지 않는다.
  const { graph, evaluated } = recordingGraphOf({ 1: "row1", 2: "row2" });
  graph.addObserver(0);
  graph.setValue(0, 2);
  graph.addObserver(1);
  graph.addEdge(0, 1, EDGE_GROUP, 1);
  graph.addObserver(2);
  graph.addEdge(0, 2, EDGE_GROUP, 2);
  graph.markStale(1);
  graph.markStale(2);

  assert.equal(graph.request(1), true);
  assert.equal(graph.request(2), false);
  assert.deepEqual(evaluated, [1]);
});

test("입력 자리의 값을 꺼내면 그 자리의 시작점이 낡았을 때만 세고, 간선이 없는 자리는 undefined다", () => {
  // [a(0)] --입력 자리 0--> [t(1)]
  const { graph, evaluated } = recordingGraphOf({ 0: "a" });
  graph.addEdge(0, 1, EDGE_INPUT, 0);
  graph.markStale(0);

  assert.equal(graph.inputValueAt(1, 0), "a");
  assert.deepEqual(evaluated, [0]);
  assert.equal(graph.inputValueAt(1, 0), "a");
  assert.deepEqual(evaluated, [0], "낡지 않아 다시 세지 않는다");
  assert.equal(graph.inputValueAt(1, 2), undefined);
});

test("고르기 간선 없이 드는 observer가 있으면 조건과 상관없이 평가한다", () => {
  // x(1)를 root 가지와 `@if (c) { ${x} }`의 then 가지가 함께 든다. observer 2, 고르기 간선 1. c(0)는 false다.
  const { graph, evaluated } = recordingGraphOf({ 1: "x" });
  graph.addObserver(0);
  graph.setValue(0, false);
  graph.addObserver(1);
  graph.addObserver(1);
  graph.addEdge(0, 1, EDGE_CHOOSE, LABEL_THEN);
  graph.markStale(1);

  assert.equal(graph.request(1), true);
  assert.deepEqual(evaluated, [1]);
});
