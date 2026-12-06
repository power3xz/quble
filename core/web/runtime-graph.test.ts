// 런타임 그래프 - 노드와 간선, 낡음 표시, observer, 요청과 평가. 식 인스턴스 풀 대신 가짜 풀을 넘겨, 그래프가 풀의 무엇을
// 언제 호출하는지와 그 결과로 그래프 상태가 어떻게 되는지를 검증한다.
//
// 지우는 테스트는 지우기 전에 간선이 있는 것을 먼저 확인한다. 그래야 지운 뒤에 없는 것이 지워서 없어진 것이다.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  COND_POSITION,
  ELSE_POSITION,
  EXPR_KIND_CALC,
  EXPR_KIND_TERNARY,
  NOT_SHARED,
  type TExprKind,
  THEN_POSITION,
} from "./expr-layer.ts";
import {
  EDGE_CHOOSE,
  EDGE_GROUP,
  EDGE_INPUT,
  EDGE_OBSERVE,
  EDGE_OWN,
  LABEL_ELSE,
  LABEL_THEN,
  RuntimeGraph,
} from "./runtime-graph.ts";
import { observe, unobserve } from "./test-helpers/observe.ts";

// 가짜 풀이 식 번호(globalExprIndex)마다 내는 것. 모두 생략할 수 있다.
type TFakeExpr = {
  // 없으면 EXPR_KIND_CALC다.
  kind?: TExprKind;
  // 평가할 때 돌려줄 값. 테스트가 바꿔 다음에 평가할 때의 값을 정한다.
  value?: unknown;
  // true면 평가할 때 throw한다.
  throws?: boolean;
  // 계산 식을 처음 평가할 때 trigger 번호 자리에 넣을 leafIndex. 길이가 trigger 수다.
  leaves?: number[];
  // 계산 식을 다시 평가할 때 rereadLeaves에 넣을 [trigger 번호, leafIndex, ...].
  rereadLeaves?: number[];
  // 입력 자리마다 그 자리 입력 식의 번호. 계산 식은 모든 자리가 식이고, 삼항은 식인 피연산자 자리만 든다.
  inputs?: Array<number | undefined>;
  // 삼항의 입력 자리마다 식이 아닌 피연산자의 값과 그 피연산자가 읽는 leafIndex(없으면 -1).
  operands?: unknown[];
  operandLeaves?: number[];
};

// 식 번호마다 fakeExprs의 설정을 따르는 가짜 풀과, 그래프가 호출한 것의 기록을 단 그래프를 만든다. create로 만들지 않은
// 노드는 노드 번호를 식 번호로 본다 - 간선과 표시만 보는 테스트가 노드를 만들지 않고 번호로 바로 쓴다.
const graphOf = (fakeExprs: Record<number, TFakeExpr> = {}) => {
  // 노드 번호 -> 그 노드를 만든 식 번호, scopeUid.
  const globalExprIndices: number[] = [];
  const scopeUids: number[] = [];
  const shared = new Map<string, number>();
  const inputValues: unknown[][] = [];
  // 그래프가 호출한 기록. evaluated는 처음 평가하거나 다시 평가한 노드, reevaluated는 다시 평가할 때 받은 바뀐 leaf 자리와
  // 바뀐 입력 자리, read는 풀에서 꺼낸 삼항 피연산자 자리, leafReads는 그래프가 store에서 읽은 leafIndex, written은 결과
  // leaf에 기록한 [노드, 값], freed는 반납한 노드다. leafValues는 가짜 store가 돌려줄 값이다 - 테스트가 leafIndex 자리에
  // 넣는다.
  const evaluated: number[] = [];
  const reevaluated: Array<[number, number, number]> = [];
  const read: number[] = [];
  const leafReads: number[] = [];
  const leafValues: unknown[] = [];
  const written: Array<[number, unknown]> = [];
  const freed: number[] = [];
  const exprOf = (node: number): TFakeExpr => fakeExprs[globalExprIndices[node] ?? node] ?? {};
  const countOrThrow = (node: number): unknown => {
    evaluated.push(node);
    const expr = exprOf(node);
    if (expr.throws) {
      throw new Error(`노드 ${node} 오류`);
    }
    return expr.value;
  };
  const graph = new RuntimeGraph(
    {
      create: (globalExprIndex, _pairs, scopeUid) => {
        const node = globalExprIndices.length;
        globalExprIndices.push(globalExprIndex);
        scopeUids.push(scopeUid);
        return node;
      },
      findShared: (globalExprIndex, scopeUid) => shared.get(`${globalExprIndex}:${scopeUid}`) ?? NOT_SHARED,
      markShared: (node) => {
        shared.set(`${globalExprIndices[node]}:${scopeUids[node]}`, node);
      },
      free: (node) => {
        freed.push(node);
      },
      kindOf: (node) => exprOf(node).kind ?? EXPR_KIND_CALC,
      eagerInputCountOf: (node) => {
        const expr = exprOf(node);
        if (expr.kind === EXPR_KIND_TERNARY) {
          return expr.inputs?.[COND_POSITION] === undefined ? 0 : 1;
        }
        return expr.inputs?.length ?? 0;
      },
      inputGlobalExprIndexAt: (node, position) => exprOf(node).inputs?.[position] as number,
      inputScopeUidOf: (node) => scopeUids[node],
      pairsOf: () => [],
      isExprOperand: (node, position) => exprOf(node).inputs?.[position] !== undefined,
      operandValue: (node, position) => {
        read.push(position);
        return exprOf(node).operands?.[position];
      },
      operandLeafIndexOf: (node, position) => exprOf(node).operandLeaves?.[position] ?? -1,
      setInputValue: (node, position, value) => {
        inputValues[node] ??= [];
        if (Object.is(inputValues[node][position], value)) {
          return false;
        }
        inputValues[node][position] = value;
        return true;
      },
      triggerCountOf: (node) => exprOf(node).leaves?.length ?? 0,
      evaluate: (node, leaves) => {
        const value = countOrThrow(node);
        exprOf(node).leaves?.forEach((leafIndex, triggerNumber) => {
          leaves[triggerNumber] = leafIndex;
        });
        return value;
      },
      reevaluate: (node, changedLeafPositions, changedInputPositions, _previous, rereadLeaves) => {
        reevaluated.push([node, changedLeafPositions, changedInputPositions]);
        const value = countOrThrow(node);
        rereadLeaves.push(...(exprOf(node).rereadLeaves ?? []));
        return value;
      },
      writeResult: (node, value) => {
        written.push([node, value]);
      },
    },
    {
      get: (leafIndex) => {
        leafReads.push(leafIndex);
        return leafValues[leafIndex];
      },
    },
  );
  return { graph, inputValues, evaluated, reevaluated, read, leafReads, leafValues, written, freed };
};

// 이 파일의 노드는 모두 scope 하나에 있다.
const SCOPE_UID = 0;

// root 블록 노드. 들어오는 own 간선이 없다. 블록 노드 번호는 식 노드 번호와 공간이 따로라 식 노드 0과 겹치지 않는다.
const ROOT_BLOCK_NODE = 0;
// 평가 대상 테스트가 더하는 블록 노드.
const THEN_BLOCK_NODE = 1;
const INNER_THEN_BLOCK_NODE = 2;
const FOR_BLOCK_NODE = 3;
const ROW_BLOCK_NODE = 4;
const NEXT_ROW_BLOCK_NODE = 5;

test("간선을 더하면 끝점의 incoming에 [시작점, label], 시작점의 outgoing에 [끝점, label]이 든다", () => {
  const { graph } = graphOf();
  graph.addEdge(0, 1, EDGE_CHOOSE, LABEL_THEN);

  assert.deepEqual(graph.incomingOf(1, EDGE_CHOOSE), [0, LABEL_THEN]);
  assert.deepEqual(graph.outgoingOf(0, EDGE_CHOOSE), [1, LABEL_THEN]);
  assert.equal(graph.incomingOf(0, EDGE_CHOOSE), undefined, "시작점에는 incoming이 없다");
  assert.equal(graph.outgoingOf(1, EDGE_CHOOSE), undefined, "끝점에는 outgoing이 없다");
});

test("간선을 지우면 그 간선만 끝점의 incoming과 시작점의 outgoing에서 빠진다", () => {
  const { graph } = graphOf();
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
  const { graph } = graphOf();
  graph.addEdge(0, 1, EDGE_CHOOSE, LABEL_THEN);
  graph.addEdge(0, 1, EDGE_CHOOSE, LABEL_ELSE);
  assert.deepEqual(graph.incomingOf(1, EDGE_CHOOSE), [0, LABEL_THEN, 0, LABEL_ELSE]);

  graph.removeEdge(0, 1, EDGE_CHOOSE, LABEL_ELSE);

  assert.deepEqual(graph.incomingOf(1, EDGE_CHOOSE), [0, LABEL_THEN]);
  assert.deepEqual(graph.outgoingOf(0, EDGE_CHOOSE), [1, LABEL_THEN]);
});

test("종류가 다른 간선은 목록이 따로라, 양 끝과 label이 같아도 지우는 종류의 간선만 빠진다", () => {
  // group 간선의 label 0은 개수 @for의 행 0이고, 값 입력 간선의 label 0은 입력 자리 0이다. 숫자가 같아도 다른 간선이다.
  const { graph } = graphOf();
  graph.addEdge(0, 1, EDGE_GROUP, 0);
  graph.addEdge(0, 1, EDGE_INPUT, 0);
  observe(graph, ROOT_BLOCK_NODE, 0);
  assert.deepEqual(graph.incomingOf(1, EDGE_GROUP), [0, 0]);
  assert.deepEqual(graph.incomingOf(1, EDGE_INPUT), [0, 0]);

  graph.removeEdge(0, 1, EDGE_INPUT, 0);

  assert.deepEqual(graph.incomingOf(1, EDGE_GROUP), [0, 0], "group 간선은 남는다");
  assert.deepEqual(graph.outgoingOf(0, EDGE_GROUP), [1, 0]);
  assert.equal(graph.incomingOf(1, EDGE_INPUT), undefined);
  assert.equal(graph.outgoingOf(0, EDGE_INPUT), undefined);
});

test("노드의 마지막 간선을 지우면 그 노드의 목록이 undefined가 된다", () => {
  const { graph } = graphOf();
  graph.addEdge(0, 1, EDGE_INPUT, 2);
  assert.deepEqual(graph.incomingOf(1, EDGE_INPUT), [0, 2]);

  graph.removeEdge(0, 1, EDGE_INPUT, 2);

  assert.equal(graph.incomingOf(1, EDGE_INPUT), undefined);
  assert.equal(graph.outgoingOf(0, EDGE_INPUT), undefined);
});

test("낡음 표시는 표시한 노드에만 켜지고 지우면 꺼진다", () => {
  const { graph } = graphOf();
  graph.addEdge(0, 1, EDGE_INPUT, 0);

  graph.markStale(1);
  assert.equal(graph.isStale(1), true);
  assert.equal(graph.isStale(0), false, "이어진 노드는 그대로다");

  graph.clearStale(1);
  assert.equal(graph.isStale(1), false);
});

test("clear하면 낡음 표시도 없어진다", () => {
  const { graph } = graphOf();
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
  const { graph } = graphOf();
  graph.addEdge(0, 2, EDGE_INPUT, COND_POSITION);
  graph.addEdge(1, 2, EDGE_INPUT, THEN_POSITION);

  assert.equal(graph.isEdgeActive(2, COND_POSITION), true);
  assert.equal(graph.isEdgeActive(2, THEN_POSITION), true);
});

test("활성 간선은 설정한 노드에만 적용되고 다시 설정하면 바뀐다", () => {
  // 삼항 노드 3이 cond와 참 갈래를 읽다가 거짓 갈래로 바꾼다. 노드 4는 노드 1을 읽는 다른 노드다.
  const { graph } = graphOf();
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
  const { graph } = graphOf();
  graph.addEdge(0, 1, EDGE_INPUT, COND_POSITION);
  graph.addEdge(2, 1, EDGE_INPUT, ELSE_POSITION);
  graph.setActiveEdges(1, COND_BIT);
  assert.equal(graph.isEdgeActive(1, ELSE_POSITION), false);

  graph.resetActiveEdges(1);

  assert.equal(graph.isEdgeActive(1, ELSE_POSITION), true);
});

test("clear하면 활성 간선 설정도 없어진다", () => {
  const { graph } = graphOf();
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
  const { graph } = graphOf();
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
  const { graph } = graphOf();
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
  const { graph } = graphOf();
  graph.addEdge(0, 1, EDGE_INPUT, THEN_POSITION);
  graph.setActiveEdges(1, COND_BIT | ELSE_BIT);
  const reached: number[] = [];

  graph.markStaleDownstream(0, reached);

  assert.deepEqual(reached, []);
  assert.equal(graph.isStale(1), false);
});

test("고르기 간선과 group 간선으로는 낡음 표시를 올리지 않는다", () => {
  const { graph } = graphOf();
  graph.addEdge(0, 1, EDGE_CHOOSE, LABEL_THEN);
  graph.addEdge(0, 2, EDGE_GROUP, 0);
  const reached: number[] = [];

  graph.markStaleDownstream(0, reached);

  assert.deepEqual(reached, []);
  assert.equal(graph.isStale(1), false);
  assert.equal(graph.isStale(2), false);
});

test("노드 값은 설정한 노드에만 들어가고, 설정하지 않은 노드는 undefined다", () => {
  const { graph } = graphOf();

  graph.setValue(1, "a");

  assert.equal(graph.valueOf(1), "a");
  assert.equal(graph.valueOf(0), undefined);
  assert.equal(graph.valueOf(2), undefined);
});

test("clear하면 노드 값도 없어진다", () => {
  const { graph } = graphOf();
  graph.setValue(1, "a");
  assert.equal(graph.valueOf(1), "a");

  graph.clear();

  assert.equal(graph.valueOf(1), undefined);
});

test("observer 간선은 블록 노드의 outgoing과 노드의 incoming에 들고, 같은 블록 노드가 두 번 걸면 지운 만큼만 빠진다", () => {
  const { graph } = graphOf();

  observe(graph, ROOT_BLOCK_NODE, 1);
  observe(graph, ROOT_BLOCK_NODE, 1);
  unobserve(graph, ROOT_BLOCK_NODE, 1);

  assert.deepEqual(graph.incomingOf(1, EDGE_OBSERVE), [ROOT_BLOCK_NODE, 0]);
  assert.deepEqual(graph.outgoingOf(ROOT_BLOCK_NODE, EDGE_OBSERVE), [1, 0]);
  assert.equal(graph.incomingOf(0, EDGE_OBSERVE), undefined);
});

test("observer 간선이 모두 없어지고 값 입력으로 읽는 노드도 없으면 반납한다", () => {
  const { graph, freed } = graphOf();
  observe(graph, ROOT_BLOCK_NODE, 0);
  observe(graph, ROOT_BLOCK_NODE, 0);

  unobserve(graph, ROOT_BLOCK_NODE, 0);
  assert.deepEqual(freed, [], "observer가 남아 있으면 반납하지 않는다");
  unobserve(graph, ROOT_BLOCK_NODE, 0);

  assert.deepEqual(freed, [0]);
});

test("값 입력으로 읽는 노드가 있으면 observer 간선이 없어도 반납하지 않고, 그 값 입력 간선을 지우면 반납한다", () => {
  const { graph, freed } = graphOf();
  observe(graph, ROOT_BLOCK_NODE, 0);
  graph.addEdge(0, 1, EDGE_INPUT, 0);

  unobserve(graph, ROOT_BLOCK_NODE, 0);
  assert.deepEqual(freed, []);
  graph.removeEdge(0, 1, EDGE_INPUT, 0);

  assert.deepEqual(freed, [0]);
});

test("고르기 간선을 지워도 시작점은 반납하지 않는다", () => {
  const { graph, freed } = graphOf();
  graph.addEdge(0, 1, EDGE_CHOOSE, LABEL_THEN);

  graph.removeEdge(0, 1, EDGE_CHOOSE, LABEL_THEN);

  assert.deepEqual(freed, []);
});

test("노드를 반납하면 들어오는 값 입력 간선을 놓아, 다른 쪽이 읽지 않는 입력 노드도 함께 반납한다", () => {
  // 0 -> 2 (자리 0), 1 -> 2 (자리 1). 1은 3도 읽는다.
  const { graph, freed } = graphOf();
  graph.addEdge(0, 2, EDGE_INPUT, 0);
  graph.addEdge(1, 2, EDGE_INPUT, 1);
  graph.addEdge(1, 3, EDGE_INPUT, 0);
  observe(graph, ROOT_BLOCK_NODE, 2);

  unobserve(graph, ROOT_BLOCK_NODE, 2);

  assert.deepEqual(freed, [2, 0]);
  assert.equal(graph.incomingOf(2, EDGE_INPUT), undefined);
  assert.deepEqual(graph.outgoingOf(1, EDGE_INPUT), [3, 0]);
});

test("반납한 노드는 낡음 표시, 노드 값, 활성 간선 설정을 물려주지 않는다", () => {
  const { graph } = graphOf();
  observe(graph, ROOT_BLOCK_NODE, 0);
  graph.markStale(0);
  graph.setValue(0, "a");
  graph.setActiveEdges(0, 0b01);

  unobserve(graph, ROOT_BLOCK_NODE, 0);

  assert.equal(graph.isStale(0), false);
  assert.equal(graph.valueOf(0), undefined);
  assert.equal(graph.isEdgeActive(0, 1), true);
});

test("clear하면 observer 간선도 없어진다", () => {
  const { graph } = graphOf();
  observe(graph, ROOT_BLOCK_NODE, 1);
  assert.deepEqual(graph.incomingOf(1, EDGE_OBSERVE), [ROOT_BLOCK_NODE, 0]);

  graph.clear();

  assert.equal(graph.incomingOf(1, EDGE_OBSERVE), undefined);
});

test("clear하면 모든 종류의 간선이 없어진다", () => {
  const { graph } = graphOf();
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

// 노드 만들기 - nodeOf는 공유 표로 찾고 없으면 만들어 올린다. createNode는 늘 새로 만들고 올리지 않는다.
test("nodeOf는 같은 (식, scope)면 공유 중인 노드를 돌려주고, scope가 다르면 새로 만든다", () => {
  const { graph } = graphOf();

  const first = graph.nodeOf(0, [], 7);

  assert.equal(graph.nodeOf(0, [], 7), first);
  assert.notEqual(graph.nodeOf(0, [], 8), first);
});

test("createNode는 공유 표에 올리지 않아, 같은 (식, scope)의 nodeOf가 다른 노드를 만든다", () => {
  const { graph } = graphOf();

  const unshared = graph.createNode(0, [], SCOPE_UID);

  assert.notEqual(graph.nodeOf(0, [], SCOPE_UID), unshared);
});

test("createNode는 평가하지 않고 낡음 표시를 켜며, 계산 식의 입력을 공유 노드로 연결한다", () => {
  // 식 #2 = #0 + #1, 식 #3 = #0. 두 계산 식이 입력 #0의 노드 하나를 함께 읽는다.
  const { graph, evaluated } = graphOf({ 2: { inputs: [0, 1] }, 3: { inputs: [0] } });

  const sum = graph.createNode(2, [], SCOPE_UID);
  const copy = graph.createNode(3, [], SCOPE_UID);

  assert.deepEqual(evaluated, []);
  assert.equal(graph.isStale(sum), true);
  const [input0, , input1] = graph.incomingOf(sum, EDGE_INPUT) as number[];
  assert.deepEqual(graph.incomingOf(sum, EDGE_INPUT), [input0, 0, input1, 1]);
  assert.deepEqual(graph.incomingOf(copy, EDGE_INPUT), [input0, 0], "입력 #0의 노드를 함께 읽는다");
});

// 요청과 평가 - 낡은 노드를 요청하면 평가한다. 처음이면 풀의 evaluate가 준 leaf로 leaf 간선을 걸고, 다시 평가하면 reevaluate에
// 바뀐 자리를 넘긴다.
test("낡은 노드를 요청하면 평가해 값을 기록하고 낡음 표시를 지우며, 낡지 않은 노드는 평가하지 않는다", () => {
  const { graph, evaluated } = graphOf({ 0: { value: "a" } });
  observe(graph, ROOT_BLOCK_NODE, 0);
  graph.markStale(0);

  assert.equal(graph.request(0), true);
  assert.deepEqual(evaluated, [0]);
  assert.equal(graph.valueOf(0), "a");
  assert.equal(graph.isStale(0), false);

  assert.equal(graph.request(0), true);
  assert.deepEqual(evaluated, [0], "낡지 않아 다시 평가하지 않는다");
});

test("처음 평가하면 풀이 채운 trigger 자리의 leaf로 leaf 간선을 걸고, 같은 leaf를 여러 자리에서 읽어도 읽는 노드에 한 번 든다", () => {
  const { graph } = graphOf({ 0: { leaves: [5, 6, 5, -1] } });
  const node = graph.createNode(0, [], SCOPE_UID);

  graph.request(node);

  assert.deepEqual(graph.leafEdgesOf(node), [5, 6, 5, -1]);
  assert.equal(graph.leafReadersOf(5), node);
  assert.equal(graph.leafReadersOf(6), node);
});

test("같은 leaf를 읽는 노드가 둘이면 Set으로 든다", () => {
  const { graph } = graphOf({ 0: { leaves: [5] } });
  const first = graph.createNode(0, [], SCOPE_UID);
  const second = graph.createNode(0, [], SCOPE_UID);

  graph.request(first);
  graph.request(second);

  assert.deepEqual(graph.leafReadersOf(5), new Set([first, second]));
});

test("freshValueOf는 낡은 노드를 평가해 그 값을 돌려주고, 낡지 않은 노드는 평가하지 않는다", () => {
  const { graph, evaluated } = graphOf({ 0: { value: "a" } });
  const node = graph.createNode(0, [], SCOPE_UID);

  assert.equal(graph.freshValueOf(node), "a");
  assert.equal(graph.freshValueOf(node), "a");
  assert.deepEqual(evaluated, [node]);
});

test("freshValueOf에서 평가하다 throw하면, observer 간선을 지워 노드를 반납할 수 있다", () => {
  // VM은 가지를 만들다 throw하면 건 observer 간선을 지운다.
  const { graph, freed } = graphOf({ 0: { throws: true } });
  const node = graph.createNode(0, [], SCOPE_UID);
  graph.addEdge(ROOT_BLOCK_NODE, node, EDGE_OBSERVE, 0);

  assert.throws(() => graph.freshValueOf(node), /오류/);
  unobserve(graph, ROOT_BLOCK_NODE, node);

  assert.equal(graph.incomingOf(node, EDGE_OBSERVE), undefined);
  assert.deepEqual(freed, [node]);
});

test("freshValueOf는 observe하는 블록 노드가 평가 대상이 아니어도 낡은 노드를 평가한다", () => {
  // `@if (c) { ${x} }`에서 c(0)가 false인데 then 블록 노드가 x(1)를 observe한다. 가지를 만들 때는 값이 있어야 한다.
  const { graph, evaluated } = graphOf({ 1: { value: "x" } });
  observe(graph, ROOT_BLOCK_NODE, 0);
  graph.setValue(0, false);
  graph.addEdge(ROOT_BLOCK_NODE, THEN_BLOCK_NODE, EDGE_OWN, 0);
  graph.addEdge(0, THEN_BLOCK_NODE, EDGE_CHOOSE, LABEL_THEN);
  graph.addEdge(THEN_BLOCK_NODE, 1, EDGE_OBSERVE, 0);
  graph.markStale(1);

  assert.equal(graph.freshValueOf(1), "x");
  assert.deepEqual(evaluated, [1]);
});

test("바뀐 leaf를 읽는 자리의 비트를 켜고, 다시 평가할 때 그 비트를 reevaluate에 넘기고 지운다", () => {
  const { graph, reevaluated } = graphOf({ 0: { leaves: [5, 6, 5] } });
  const node = graph.createNode(0, [], SCOPE_UID);
  observe(graph, ROOT_BLOCK_NODE, node);

  graph.markLeafChanged(5);
  assert.equal(graph.changedLeafPositionsOf(node), 0b101);
  graph.evaluateMarked();

  assert.deepEqual(reevaluated, [[node, 0b101, 0]]);
  assert.equal(graph.changedLeafPositionsOf(node), 0);
});

test("다시 평가한 계산 식이 읽은 leaf가 바뀐 자리만 leaf 간선을 고치고, 옛 leaf는 다른 자리도 읽지 않을 때만 뺀다", () => {
  // trigger 0이 5 대신 7을, trigger 2가 아무 leaf도 읽지 않게 된다.
  const fakeExprs: Record<number, TFakeExpr> = { 0: { leaves: [5, 6, 5] } };
  const { graph } = graphOf(fakeExprs);
  const node = graph.createNode(0, [], SCOPE_UID);
  observe(graph, ROOT_BLOCK_NODE, node);

  fakeExprs[0].rereadLeaves = [0, 7];
  graph.markLeafChanged(6);
  graph.evaluateMarked();
  assert.equal(graph.leafReadersOf(5), node, "자리 2가 아직 5를 읽는다");

  fakeExprs[0].rereadLeaves = [2, -1];
  graph.markLeafChanged(6);
  graph.evaluateMarked();

  assert.deepEqual(graph.leafEdgesOf(node), [7, 6, -1]);
  assert.equal(graph.leafReadersOf(5), undefined);
  assert.equal(graph.leafReadersOf(7), node);
});

test("노드를 반납하면 leaf 간선도 지운다", () => {
  const { graph } = graphOf({ 0: { leaves: [5, 6] } });
  const node = graph.createNode(0, [], SCOPE_UID);
  observe(graph, ROOT_BLOCK_NODE, node);

  unobserve(graph, ROOT_BLOCK_NODE, node);

  assert.equal(graph.leafEdgesOf(node), undefined);
  assert.equal(graph.leafReadersOf(5), undefined);
  assert.equal(graph.leafReadersOf(6), undefined);
});

test("evaluateMarked는 observer가 있는 표시 노드만 평가하고, throw해도 나머지를 평가한 뒤 첫 예외를 throw한다", () => {
  // 식 #0, #1, #2가 모두 leaf 5를 읽는다. #2는 observer가 없다.
  const fakeExprs: Record<number, TFakeExpr> = { 0: { leaves: [5] }, 1: { leaves: [5] }, 2: { leaves: [5] } };
  const { graph, evaluated } = graphOf(fakeExprs);
  const failing = graph.createNode(0, [], SCOPE_UID);
  const other = graph.createNode(1, [], SCOPE_UID);
  const unobserved = graph.createNode(2, [], SCOPE_UID);
  observe(graph, ROOT_BLOCK_NODE, failing);
  observe(graph, ROOT_BLOCK_NODE, other);
  graph.request(unobserved);
  evaluated.length = 0;
  fakeExprs[0].throws = true;

  graph.markLeafChanged(5);

  assert.throws(() => graph.evaluateMarked(), /노드 0 오류/);
  assert.deepEqual(evaluated, [failing, other]);
});

test("처음 평가한 노드는 changedNodes에 넣지 않고, 다시 평가한 값이 바뀌면 결과 leaf에 기록하고 넣는다", () => {
  const fakeExprs: Record<number, TFakeExpr> = { 0: { value: 1 } };
  const { graph, written } = graphOf(fakeExprs);
  const node = graph.createNode(0, [], SCOPE_UID);

  graph.request(node);
  assert.deepEqual(graph.changedNodes, []);
  assert.deepEqual(written, []);

  fakeExprs[0].value = 2;
  graph.markStale(node);
  graph.request(node);

  assert.deepEqual(graph.changedNodes, [node]);
  assert.deepEqual(written, [[node, 2]]);
});

test("다시 평가한 값이 NaN 그대로면 바뀌지 않은 것이라 결과 leaf에 기록하지 않는다", () => {
  const { graph, written } = graphOf({ 0: { value: Number.NaN } });
  const node = graph.createNode(0, [], SCOPE_UID);
  graph.request(node);

  graph.markStale(node);
  graph.request(node);

  assert.deepEqual(graph.changedNodes, []);
  assert.deepEqual(written, []);
});

test("값이 바뀐 노드를 반납하면 changedNodes에서 뺀다", () => {
  const fakeExprs: Record<number, TFakeExpr> = { 0: { value: 1 } };
  const { graph } = graphOf(fakeExprs);
  const node = graph.createNode(0, [], SCOPE_UID);
  observe(graph, ROOT_BLOCK_NODE, node);
  fakeExprs[0].value = 2;
  graph.markStale(node);
  graph.request(node);
  assert.deepEqual(graph.changedNodes, [node]);

  unobserve(graph, ROOT_BLOCK_NODE, node);

  assert.deepEqual(graph.changedNodes, []);
});

test("계산 식을 평가할 때 입력 노드를 요청해 그 값을 입력 자리마다 풀에 담고, 값이 바뀐 입력 자리를 reevaluate에 넘긴다", () => {
  // 식 #1 = #0을 읽는 계산 식.
  const fakeExprs: Record<number, TFakeExpr> = { 0: { value: "a" }, 1: { inputs: [0] } };
  const { graph, evaluated, reevaluated, inputValues } = graphOf(fakeExprs);
  const calc = graph.createNode(1, [], SCOPE_UID);
  const [input] = graph.incomingOf(calc, EDGE_INPUT) as number[];

  observe(graph, ROOT_BLOCK_NODE, calc);
  assert.deepEqual(evaluated, [input, calc], "입력을 먼저 평가한다");
  assert.deepEqual(inputValues[calc], ["a"]);

  graph.markStale(calc);
  graph.request(calc);
  assert.deepEqual(reevaluated, [[calc, 0, 0]], "입력이 낡지 않아 평가하지 않고, 값이 그대로라 비트가 없다");

  fakeExprs[0].value = "b";
  graph.markStale(input);
  graph.markStale(calc);
  graph.request(calc);

  assert.deepEqual(reevaluated.slice(1), [
    [input, 0, 0],
    [calc, 0, 0b1],
  ]);
  assert.deepEqual(inputValues[calc], ["b"]);
});

// 삼항 노드 - cond로 갈래를 고르고 고른 갈래의 값만 꺼낸다. 고르지 않은 갈래는 꺼내지도 평가하지도 않는다.
const TERNARY_EXPR = 9;

test("삼항 노드는 cond가 truthy면 참 갈래만 꺼내고 그 간선만 활성으로 둔다", () => {
  const { graph, read } = graphOf({ [TERNARY_EXPR]: { kind: EXPR_KIND_TERNARY, operands: [1, "then", "else"] } });
  const node = graph.createNode(TERNARY_EXPR, [], SCOPE_UID);

  graph.request(node);

  assert.deepEqual(read, [COND_POSITION, THEN_POSITION]);
  assert.equal(graph.valueOf(node), "then");
  assert.equal(graph.isEdgeActive(node, THEN_POSITION), true);
  assert.equal(graph.isEdgeActive(node, ELSE_POSITION), false);
});

test("삼항 노드는 cond가 falsy가 되면 거짓 갈래만 꺼내고, 떠난 갈래의 leaf 간선을 지운다", () => {
  // 참 갈래는 leaf 5를 읽는다.
  const ternary: TFakeExpr = { kind: EXPR_KIND_TERNARY, operands: [1, "then", "else"], operandLeaves: [-1, 5, -1] };
  const { graph, read } = graphOf({ [TERNARY_EXPR]: ternary });
  const node = graph.createNode(TERNARY_EXPR, [], SCOPE_UID);
  graph.request(node);
  assert.deepEqual(graph.leafEdgesOf(node), [-1, 5, -1]);
  read.length = 0;

  ternary.operands = [0, "then", "else"];
  graph.markStale(node);
  graph.request(node);

  assert.deepEqual(read, [COND_POSITION, ELSE_POSITION]);
  assert.equal(graph.valueOf(node), "else");
  assert.equal(graph.isEdgeActive(node, THEN_POSITION), false);
  assert.deepEqual(graph.leafEdgesOf(node), [-1, -1, -1]);
  assert.equal(graph.leafReadersOf(5), undefined);
});

test("삼항 노드는 leaf 간선을 건 피연산자를 다시 꺼낼 때 그 leafIndex로 store 값을 읽는다", () => {
  // 참 갈래는 leaf 5를 읽는다. 처음 고를 때는 풀이 피연산자에서 leafIndex와 값을 꺼내 leaf 간선을 걸고, 다시 평가할
  // 때는 풀에 피연산자를 묻지 않고 걸어 둔 leafIndex로 store에서 읽는다.
  const ternary: TFakeExpr = { kind: EXPR_KIND_TERNARY, operands: [1, "then", "else"], operandLeaves: [-1, 5, -1] };
  const { graph, read, leafReads, leafValues } = graphOf({ [TERNARY_EXPR]: ternary });
  const node = graph.createNode(TERNARY_EXPR, [], SCOPE_UID);
  graph.request(node);
  read.length = 0;
  leafValues[5] = "then2";

  graph.markStale(node);
  graph.request(node);

  assert.deepEqual(read, [COND_POSITION], "참 갈래는 풀에 묻지 않는다");
  assert.deepEqual(leafReads, [5]);
  assert.equal(graph.valueOf(node), "then2");
});

test("삼항 노드는 고른 갈래의 식만 입력 노드로 연결해 평가하고, 고르지 않은 갈래의 식은 연결하지 않는다", () => {
  // 삼항 = cond ? #1 : #2. #1과 #2는 계산 식이다.
  const { graph, evaluated } = graphOf({
    1: { value: "then" },
    2: { value: "else" },
    [TERNARY_EXPR]: { kind: EXPR_KIND_TERNARY, operands: [true], inputs: [undefined, 1, 2] },
  });
  const node = graph.createNode(TERNARY_EXPR, [], SCOPE_UID);
  assert.equal(graph.incomingOf(node, EDGE_INPUT), undefined, "갈래는 고를 때 연결한다");

  graph.request(node);

  const [thenNode] = graph.incomingOf(node, EDGE_INPUT) as number[];
  assert.deepEqual(graph.incomingOf(node, EDGE_INPUT), [thenNode, THEN_POSITION]);
  assert.deepEqual(evaluated, [thenNode]);
  assert.equal(graph.valueOf(node), "then");
});

test("삼항 노드가 고른 갈래의 식을 평가하다 throw하면 연결을 지워 그 입력 노드를 반납한다", () => {
  const { graph, freed } = graphOf({
    1: { throws: true },
    [TERNARY_EXPR]: { kind: EXPR_KIND_TERNARY, operands: [true], inputs: [undefined, 1, undefined] },
  });
  const node = graph.createNode(TERNARY_EXPR, [], SCOPE_UID);

  assert.throws(() => graph.request(node), /오류/);

  assert.equal(graph.incomingOf(node, EDGE_INPUT), undefined);
  assert.equal(freed.length, 1);
});

// 평가 대상 - 노드를 observe하는 블록 노드 중 하나라도 평가 대상이어야 평가한다. 블록 노드는 들어오는 고르기 간선과
// group 간선의 시작점 값으로 정하고, 그 간선이 없으면 부모 블록 노드를 따른다. 테스트는 observer 간선을 addEdge로만
// 걸어, 걸 때 평가하지 않게 한다.
test("고르기 간선의 시작점을 먼저 평가하고, 그 값이 label과 맞으면 그 블록 노드가 observe하는 노드를 평가한다", () => {
  // `@if (c) { ${x} }` - root 블록 노드가 c(0)를 observe하고, [c] --(then)--> [then 블록 노드] --observer--> [x(1)].
  const { graph, evaluated } = graphOf({ 0: { value: true }, 1: { value: "x" } });
  graph.addEdge(ROOT_BLOCK_NODE, 0, EDGE_OBSERVE, 0);
  graph.addEdge(ROOT_BLOCK_NODE, THEN_BLOCK_NODE, EDGE_OWN, 0);
  graph.addEdge(0, THEN_BLOCK_NODE, EDGE_CHOOSE, LABEL_THEN);
  graph.addEdge(THEN_BLOCK_NODE, 1, EDGE_OBSERVE, 0);
  graph.markStale(0);
  graph.markStale(1);

  assert.equal(graph.request(1), true);
  assert.deepEqual(evaluated, [0, 1]);
});

test("겹친 @if에서 바깥 조건이 고르지 않으면 안쪽 조건의 낡은 값이 맞아도 안쪽 블록 노드가 observe하는 노드를 평가하지 않는다", () => {
  // `@if (c1) { @if (c2) { ${x} } }` - root 블록 노드가 c1(0)를, 바깥 then 블록 노드가 c2(1)를, 안쪽 then 블록
  // 노드가 x(2)를 observe한다. c1은 false로 평가했고, c2는 낡았는데 지난 값이 true다.
  const { graph, evaluated } = graphOf();
  graph.addEdge(ROOT_BLOCK_NODE, 0, EDGE_OBSERVE, 0);
  graph.addEdge(ROOT_BLOCK_NODE, THEN_BLOCK_NODE, EDGE_OWN, 0);
  graph.addEdge(0, THEN_BLOCK_NODE, EDGE_CHOOSE, LABEL_THEN);
  graph.addEdge(THEN_BLOCK_NODE, 1, EDGE_OBSERVE, 0);
  graph.addEdge(THEN_BLOCK_NODE, INNER_THEN_BLOCK_NODE, EDGE_OWN, 0);
  graph.addEdge(1, INNER_THEN_BLOCK_NODE, EDGE_CHOOSE, LABEL_THEN);
  graph.addEdge(INNER_THEN_BLOCK_NODE, 2, EDGE_OBSERVE, 0);
  graph.setValue(0, false);
  graph.setValue(1, true);
  graph.markStale(1);
  graph.markStale(2);

  assert.equal(graph.request(2), false);
  assert.deepEqual(evaluated, []);
  assert.equal(graph.isStale(1), true, "평가 대상이 아니면 낡음 표시를 그대로 둔다");
  assert.equal(graph.isStale(2), true);
});

test("group 간선은 행 번호가 행 수보다 작을 때만 그 행 블록 노드가 observe하는 노드를 평가한다", () => {
  // 개수 @for - root 블록 노드가 행 수 노드(0)를 observe하고 그 값이 2다. 행 1 블록 노드가 노드 1을, 행 2 블록
  // 노드가 노드 2를 observe한다. 노드 1은 평가하고, 노드 2는 평가하지 않는다.
  const { graph, evaluated } = graphOf({ 1: { value: "row1" }, 2: { value: "row2" } });
  graph.addEdge(ROOT_BLOCK_NODE, 0, EDGE_OBSERVE, 0);
  graph.setValue(0, 2);
  graph.addEdge(ROOT_BLOCK_NODE, FOR_BLOCK_NODE, EDGE_OWN, 0);
  graph.addEdge(FOR_BLOCK_NODE, ROW_BLOCK_NODE, EDGE_OWN, 0);
  graph.addEdge(0, ROW_BLOCK_NODE, EDGE_GROUP, 1);
  graph.addEdge(ROW_BLOCK_NODE, 1, EDGE_OBSERVE, 0);
  graph.addEdge(FOR_BLOCK_NODE, NEXT_ROW_BLOCK_NODE, EDGE_OWN, 0);
  graph.addEdge(0, NEXT_ROW_BLOCK_NODE, EDGE_GROUP, 2);
  graph.addEdge(NEXT_ROW_BLOCK_NODE, 2, EDGE_OBSERVE, 0);
  graph.markStale(1);
  graph.markStale(2);

  assert.equal(graph.request(1), true);
  assert.equal(graph.request(2), false);
  assert.deepEqual(evaluated, [1]);
});

test("고르기 간선도 group 간선도 없는 블록 노드는 부모 블록 노드를 따른다", () => {
  // `@if (c) { @for (row of rows) { ${x} } }` - 배열 @for의 행 블록 노드는 그 간선이 없다. root 블록 노드가 c(0)를,
  // 행 블록 노드가 x(1)를 observe한다. c가 false면 평가하지 않고, true가 되면 평가한다.
  const { graph, evaluated } = graphOf({ 1: { value: "x" } });
  graph.addEdge(ROOT_BLOCK_NODE, 0, EDGE_OBSERVE, 0);
  graph.setValue(0, false);
  graph.addEdge(ROOT_BLOCK_NODE, THEN_BLOCK_NODE, EDGE_OWN, 0);
  graph.addEdge(0, THEN_BLOCK_NODE, EDGE_CHOOSE, LABEL_THEN);
  graph.addEdge(THEN_BLOCK_NODE, FOR_BLOCK_NODE, EDGE_OWN, 0);
  graph.addEdge(FOR_BLOCK_NODE, ROW_BLOCK_NODE, EDGE_OWN, 0);
  graph.addEdge(ROW_BLOCK_NODE, 1, EDGE_OBSERVE, 0);
  graph.markStale(1);

  assert.equal(graph.request(1), false);
  assert.deepEqual(evaluated, []);

  graph.setValue(0, true);

  assert.equal(graph.request(1), true);
  assert.deepEqual(evaluated, [1]);
});

test("group 간선이 있는 회차 블록 노드 아래의 블록 노드는 그 회차 번호가 행 수보다 작을 때만 평가한다", () => {
  // 개수 @for의 회차 2 블록 노드 안에 블록 노드가 하나 더 있고 그 블록 노드가 x(1)를 observe한다. root 블록 노드가
  // 행 수 노드(0)를 observe하고 그 값이 1이라 회차 2는 평가 대상이 아니다.
  const { graph, evaluated } = graphOf({ 1: { value: "x" } });
  graph.addEdge(ROOT_BLOCK_NODE, 0, EDGE_OBSERVE, 0);
  graph.setValue(0, 1);
  graph.addEdge(ROOT_BLOCK_NODE, FOR_BLOCK_NODE, EDGE_OWN, 0);
  graph.addEdge(FOR_BLOCK_NODE, ROW_BLOCK_NODE, EDGE_OWN, 0);
  graph.addEdge(0, ROW_BLOCK_NODE, EDGE_GROUP, 2);
  graph.addEdge(ROW_BLOCK_NODE, THEN_BLOCK_NODE, EDGE_OWN, 0);
  graph.addEdge(THEN_BLOCK_NODE, 1, EDGE_OBSERVE, 0);
  graph.markStale(1);

  assert.equal(graph.request(1), false);
  assert.deepEqual(evaluated, []);

  graph.setValue(0, 3);

  assert.equal(graph.request(1), true);
  assert.deepEqual(evaluated, [1]);
});

test("고르기 간선이 있던 블록 노드를 지운 뒤 그 번호를 부모 없는 블록 노드가 재사용하면 지운 조건을 따르지 않는다", () => {
  // `@if (c) { ${x} }`의 then 블록 노드를 지운 뒤, 같은 번호를 root처럼 부모 없는 블록 노드가 받아 x(1)를 observe한다.
  // c(0)는 false다.
  const { graph, evaluated } = graphOf({ 1: { value: "x" } });
  graph.addEdge(ROOT_BLOCK_NODE, 0, EDGE_OBSERVE, 0);
  graph.setValue(0, false);
  graph.addEdge(ROOT_BLOCK_NODE, THEN_BLOCK_NODE, EDGE_OWN, 0);
  graph.addEdge(0, THEN_BLOCK_NODE, EDGE_CHOOSE, LABEL_THEN);
  graph.removeBlockNode(THEN_BLOCK_NODE);

  graph.addEdge(THEN_BLOCK_NODE, 1, EDGE_OBSERVE, 0);
  graph.markStale(1);

  assert.equal(graph.request(1), true);
  assert.deepEqual(evaluated, [1]);
});

test("observe하는 블록 노드 중 하나라도 평가 대상이면 평가한다", () => {
  // root 블록 노드와 `@if (c) { ${x} }`의 then 블록 노드가 함께 x(1)를 observe한다. root 블록 노드가 c(0)를
  // observe하고 c는 false다.
  const { graph, evaluated } = graphOf({ 1: { value: "x" } });
  graph.addEdge(ROOT_BLOCK_NODE, 0, EDGE_OBSERVE, 0);
  graph.setValue(0, false);
  graph.addEdge(ROOT_BLOCK_NODE, THEN_BLOCK_NODE, EDGE_OWN, 0);
  graph.addEdge(0, THEN_BLOCK_NODE, EDGE_CHOOSE, LABEL_THEN);
  graph.addEdge(THEN_BLOCK_NODE, 1, EDGE_OBSERVE, 0);
  graph.addEdge(ROOT_BLOCK_NODE, 1, EDGE_OBSERVE, 0);
  graph.markStale(1);

  assert.equal(graph.request(1), true);
  assert.deepEqual(evaluated, [1]);
});

test("removeBlockNode는 observe하던 노드를 다른 observer가 없을 때만 반납하고, 블록 노드로 들어오는 고르기, group, own 간선도 지운다", () => {
  // root 블록 노드가 c(0)를 observe하고, then 블록 노드와 행 블록 노드가 함께 x(1)를 observe한다.
  const { graph, freed } = graphOf();
  graph.addEdge(ROOT_BLOCK_NODE, 0, EDGE_OBSERVE, 0);
  graph.addEdge(ROOT_BLOCK_NODE, THEN_BLOCK_NODE, EDGE_OWN, 0);
  graph.addEdge(0, THEN_BLOCK_NODE, EDGE_CHOOSE, LABEL_THEN);
  graph.addEdge(THEN_BLOCK_NODE, 1, EDGE_OBSERVE, 0);
  graph.addEdge(ROOT_BLOCK_NODE, ROW_BLOCK_NODE, EDGE_OWN, 0);
  graph.addEdge(ROW_BLOCK_NODE, 1, EDGE_OBSERVE, 0);
  assert.deepEqual(graph.outgoingOf(0, EDGE_CHOOSE), [THEN_BLOCK_NODE, LABEL_THEN]);

  graph.removeBlockNode(THEN_BLOCK_NODE);

  assert.deepEqual(freed, [], "행 블록 노드가 아직 x를 observe한다");
  assert.equal(graph.outgoingOf(THEN_BLOCK_NODE, EDGE_OBSERVE), undefined);
  assert.equal(graph.outgoingOf(0, EDGE_CHOOSE), undefined);
  assert.deepEqual(graph.outgoingOf(ROOT_BLOCK_NODE, EDGE_OWN), [ROW_BLOCK_NODE, 0], "부모의 own 간선에서 빠진다");

  graph.removeBlockNode(ROW_BLOCK_NODE);

  assert.deepEqual(freed, [1]);
});
