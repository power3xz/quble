// 식 인스턴스 의존 그래프 - 노드는 식 인스턴스 번호다. 간선 A -> B는 B를 평가하기 전에 A를 먼저 확정해야 한다는
// 뜻이다. 노드마다 간선 종류별로 incoming과 outgoing 목록을 두고, 목록에는 [상대 노드, 간선 값]을 나란히 담는다.
//
// label은 고르기를 나타낸다. `@if (c) { ${x} }`면 `[c] --(then)--> [x]`이고, flush의 pull은 c의 값이 then과 맞을
// 때만 x를 평가한다.

// c가 truthy일 때 끝점을 평가한다.
export const LABEL_THEN = -1;
// c가 falsy일 때 끝점을 평가한다.
export const LABEL_ELSE = -2;
// 0 이상은 개수 @for의 행 번호 k다. k < c일 때 끝점을 평가한다.

// 고르기 간선. 간선 값은 label이다.
export const EDGE_CHOOSE = 0;
// 값 입력 간선. 간선 값은 끝점의 입력 자리다.
export const EDGE_INPUT = 1;
export type TEdgeKind = typeof EDGE_CHOOSE | typeof EDGE_INPUT;

export class RuntimeGraph {
  // incoming[kind][node]은 [시작점, 값, 시작점, 값, ...], outgoing[kind][node]은 [끝점, 값, 끝점, 값, ...]이다. 간선이
  // 없는 노드는 undefined다.
  //   0 -> 1 (값 7), 2 -> 1 (값 8)이면 incoming[kind][1] = [0, 7, 2, 8], outgoing[kind][0] = [1, 7]
  private incoming: Array<Array<number[] | undefined>> = [[], []];
  private outgoing: Array<Array<number[] | undefined>> = [[], []];
  // 노드 번호로 인덱싱한다. 한 번도 표시하지 않은 노드는 undefined다.
  private stale: boolean[] = [];

  addEdge = (startNode: number, endNode: number, kind: TEdgeKind, value: number): void => {
    addToList(this.outgoing[kind], startNode, endNode, value);
    addToList(this.incoming[kind], endNode, startNode, value);
  };

  // 양 끝, 종류, 값이 같은 간선 하나를 지운다.
  removeEdge = (startNode: number, endNode: number, kind: TEdgeKind, value: number): void => {
    removeFromList(this.incoming[kind], endNode, startNode, value);
    removeFromList(this.outgoing[kind], startNode, endNode, value);
  };

  incomingOf = (node: number, kind: TEdgeKind): readonly number[] | undefined => this.incoming[kind][node];

  outgoingOf = (node: number, kind: TEdgeKind): readonly number[] | undefined => this.outgoing[kind][node];

  // 노드의 값이 낡아 다시 세야 하는가. 노드 번호를 반납하기 전에 clearStale로 지워, 번호를 재사용한 노드가 옛 표시를
  // 물려받지 않게 한다.
  isStale = (node: number): boolean => this.stale[node] === true;

  markStale = (node: number): void => {
    this.stale[node] = true;
  };

  clearStale = (node: number): void => {
    this.stale[node] = false;
  };

  clear = (): void => {
    for (let kind = 0; kind < this.incoming.length; kind++) {
      this.incoming[kind].length = 0;
      this.outgoing[kind].length = 0;
    }
    this.stale.length = 0;
  };
}

const addToList = (lists: Array<number[] | undefined>, node: number, otherNode: number, value: number): void => {
  const list = lists[node];
  if (list === undefined) {
    lists[node] = [otherNode, value];
  } else {
    list.push(otherNode, value);
  }
};

// 목록에서 [otherNode, value]를 빼고, 목록이 비면 undefined로 되돌린다. 뒤에서부터 찾는다 - 개수 @for는 행을 꼬리부터
// 지우므로 지울 간선이 늘 목록 끝에 있어, 찾기와 splice가 바로 끝난다.
const removeFromList = (lists: Array<number[] | undefined>, node: number, otherNode: number, value: number): void => {
  const list = lists[node] as number[];
  for (let i = list.length - 2; i >= 0; i -= 2) {
    if (list[i] === otherNode && list[i + 1] === value) {
      list.splice(i, 2);
      if (list.length === 0) {
        lists[node] = undefined;
      }
      return;
    }
  }
};
