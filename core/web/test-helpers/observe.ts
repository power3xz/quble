// 블록 노드에서 식 노드로 가는 observer 간선을 테스트가 직접 걸고 지운다. VM이 가지에 식 인스턴스를 더할 때
// (addExprInstance)와 같은 일을 블록 없이 한다.

import { EDGE_OBSERVE, type RuntimeGraph } from "../runtime-graph.ts";

// 블록 없이 식만 검증하는 테스트가 observer로 쓰는 블록 노드. 들어오는 간선이 없어 늘 활성이다.
export const ACTIVE_BLOCK_NODE = 0;

// 블록 노드에서 노드로 observer 간선을 걸고, 노드가 낡았으면 평가해 그 값을 돌려준다.
export const observe = (graph: RuntimeGraph, blockNode: number, node: number): unknown => {
  graph.addEdge(blockNode, node, EDGE_OBSERVE, 0);
  return graph.freshValueOf(node);
};

// 블록 노드에서 노드로 가는 observer 간선을 지운다. 노드를 observe하는 블록 노드가 없어지고 노드를 입력으로 쓰는 노드도
// 없으면 그래프가 노드를 free한다.
export const unobserve = (graph: RuntimeGraph, blockNode: number, node: number): void => {
  graph.removeEdge(blockNode, node, EDGE_OBSERVE, 0);
};
