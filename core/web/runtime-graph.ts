// 식 인스턴스 의존 그래프 - 노드는 식 인스턴스 번호다. 간선 A -> B는 B를 평가하기 전에 A를 먼저 확정해야 한다는
// 뜻이다. 노드마다 간선 종류별로 incoming과 outgoing 목록을 두고, 목록에는 [상대 노드, label]을 나란히 담는다.
//
// label은 간선에 붙은 숫자이고 그 뜻은 간선 종류가 정한다. 그래프는 label을 저장하고 비교하기만 한다.

// 고르기 간선. 시작점은 @if의 조건 식이고 label은 LABEL_THEN이나 LABEL_ELSE다. `@if (c) { ${x} }`면
// `[c] --(then)--> [x]`이고, flush의 pull은 c의 값이 then과 맞을 때만 x를 평가한다.
export const EDGE_CHOOSE = 0;
// 값 입력 간선. label은 끝점 식에서 이 입력이 들어가는 입력 자리다.
export const EDGE_INPUT = 1;
// 묶음 간선. 시작점은 개수 @for의 행 수 식이고 label은 행 번호 k다. flush의 pull은 k < 행 수일 때만 끝점을 평가한다.
export const EDGE_GROUP = 2;
export type TEdgeKind = typeof EDGE_CHOOSE | typeof EDGE_INPUT | typeof EDGE_GROUP;

// 고르기 간선의 label. then은 조건이 truthy일 때, else는 falsy일 때 끝점을 평가한다.
export const LABEL_THEN = 0;
export const LABEL_ELSE = 1;

// 들어오는 값 입력 간선이 모두 활성이다. 비트가 모두 켜진 값이다. 바깥에 내놓지 않는다 - "모두 활성"은 이 값과 노드의
// 입력 자리를 모두 켠 비트(입력 자리 0, 1이면 0b11) 두 가지로 나타날 수 있어, 값을 비교하면 틀린다. 판정은 isEdgeActive로만
// 한다.
const ALL_EDGES_ACTIVE = -1;

export class RuntimeGraph {
  // incoming[kind][node]은 [시작점, label, 시작점, label, ...], outgoing[kind][node]은 [끝점, label, 끝점, label, ...]이다.
  // 간선이 없는 노드는 undefined다.
  //   0 -> 1 (label 7), 2 -> 1 (label 8)이면 incoming[kind][1] = [0, 7, 2, 8], outgoing[kind][0] = [1, 7]
  private incoming: Array<Array<number[] | undefined>> = [[], [], []];
  private outgoing: Array<Array<number[] | undefined>> = [[], [], []];
  // 노드 번호로 인덱싱한다. 한 번도 표시하지 않은 노드는 undefined다.
  private stale: boolean[] = [];
  // 노드 번호로 인덱싱한다. 설정하지 않은 노드는 undefined다.
  private activeEdges: number[] = [];
  // 노드 번호로 인덱싱한다. 한 번도 설정하지 않은 노드는 undefined다.
  private values: unknown[] = [];
  // 노드 번호로 인덱싱한다. 노드의 값을 그래프 밖으로 꺼내 쓰는 쪽(observer) 수다. 지금 observer는 식 인스턴스를 든
  // 가지(DOM)다. 한 번도 더하지 않은 노드는 undefined다.
  private observerCounts: number[] = [];

  addEdge = (startNode: number, endNode: number, kind: TEdgeKind, label: number): void => {
    addToList(this.outgoing[kind], startNode, endNode, label);
    addToList(this.incoming[kind], endNode, startNode, label);
  };

  // 양 끝, 종류, label이 같은 간선 하나를 지운다.
  removeEdge = (startNode: number, endNode: number, kind: TEdgeKind, label: number): void => {
    removeFromList(this.incoming[kind], endNode, startNode, label);
    removeFromList(this.outgoing[kind], startNode, endNode, label);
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

  // 노드의 값. 노드(식 인스턴스)가 마지막으로 센 값이다. 노드 번호를 반납하기 전에 setValue(node, undefined)로 지워,
  // 번호를 재사용한 노드가 옛 값을 물려받지 않고 반납한 값을 붙들지도 않게 한다.
  valueOf = (node: number): unknown => this.values[node];

  setValue = (node: number, value: unknown): void => {
    this.values[node] = value;
  };

  // observer가 노드를 볼 때 하나 더하고 놓을 때 하나 뺀다. 노드 번호를 반납할 때는 observer가 모두 놓아 0이라, 번호를
  // 재사용한 노드가 옛 수를 물려받지 않는다.
  addObserver = (node: number): void => {
    this.observerCounts[node] = this.observerCountOf(node) + 1;
  };

  removeObserver = (node: number): void => {
    this.observerCounts[node]--;
  };

  observerCountOf = (node: number): number => this.observerCounts[node] ?? 0;

  // node로 들어오는 값 입력 간선 중 활성인 것을 label(입력 자리)의 비트로 정한다. 표시는 활성 간선으로만 올라간다.
  // 간선마다 두지 않고 끝점에 두는 이유는 바꾸는 비용이다. 공유 cond가 뒤집혀 1000행의 삼항이 갈래를 바꿀 때, 간선마다
  // 두면 공유 갈래 노드의 outgoing 목록(길이 1000)을 행마다 훑지만 끝점에 두면 행마다 숫자 하나만 쓴다.
  //   삼항(입력 자리 cond 0, 참 갈래 1, 거짓 갈래 2)이 참 갈래를 고르면 0b011
  setActiveEdges = (node: number, bits: number): void => {
    this.activeEdges[node] = bits;
  };

  // node로 들어오는 값 입력 간선 중 label이 이것인 간선이 활성인가. 설정하지 않은 노드는 모두 활성이다.
  isEdgeActive = (node: number, label: number): boolean =>
    ((this.activeEdges[node] ?? ALL_EDGES_ACTIVE) & (1 << label)) !== 0;

  // node의 값을 활성 값 입력 간선으로 읽는 노드에 낡음 표시를 켜고, 그 노드의 값 입력 outgoing으로 이어 올린다. 이미
  // 낡은 노드에서는 멈춘다 - 그 아래는 이미 표시되어 있다. 새로 표시한 노드를 깊이 우선 순서로 reached 끝에 넣는다.
  // node 자신은 표시하지 않는다.
  //   ok ? price * 2 : row.x 에서 price * 2가 낡으면 ok가 true인 행의 삼항으로 올라간다. ok가 false인 행은 price * 2를
  //   고르지 않아 그 간선이 활성이 아니다.
  markStaleDownstream = (node: number, reached: number[]): void => {
    const outgoing = this.outgoing[EDGE_INPUT][node];
    if (outgoing === undefined) {
      return;
    }
    for (let i = 0; i < outgoing.length; i += 2) {
      const output = outgoing[i];
      if (!this.isEdgeActive(output, outgoing[i + 1]) || this.isStale(output)) {
        continue;
      }
      this.markStale(output);
      reached.push(output);
      this.markStaleDownstream(output, reached);
    }
  };

  // 설정을 지워 들어오는 간선을 모두 활성으로 되돌린다. 노드 번호를 반납하기 전에 호출해, 번호를 재사용한 노드가 옛
  // 설정을 물려받지 않게 한다.
  resetActiveEdges = (node: number): void => {
    this.activeEdges[node] = ALL_EDGES_ACTIVE;
  };

  clear = (): void => {
    for (let kind = 0; kind < this.incoming.length; kind++) {
      this.incoming[kind].length = 0;
      this.outgoing[kind].length = 0;
    }
    this.stale.length = 0;
    this.activeEdges.length = 0;
    this.values.length = 0;
    this.observerCounts.length = 0;
  };
}

const addToList = (lists: Array<number[] | undefined>, node: number, otherNode: number, label: number): void => {
  const list = lists[node];
  if (list === undefined) {
    lists[node] = [otherNode, label];
  } else {
    list.push(otherNode, label);
  }
};

// 목록에서 [otherNode, label]을 빼고, 목록이 비면 undefined로 되돌린다. 뒤에서부터 찾는다 - 개수 @for는 행을 꼬리부터
// 지우므로 지울 간선이 늘 목록 끝에 있어, 찾기와 splice가 바로 끝난다.
const removeFromList = (lists: Array<number[] | undefined>, node: number, otherNode: number, label: number): void => {
  const list = lists[node] as number[];
  for (let i = list.length - 2; i >= 0; i -= 2) {
    if (list[i] === otherNode && list[i + 1] === label) {
      list.splice(i, 2);
      if (list.length === 0) {
        lists[node] = undefined;
      }
      return;
    }
  }
};
