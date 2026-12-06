# region/branch를 역할 축으로 재편 (Control/Subs)

-> **블록(core/web/block.ts)으로 구현 완료.** 아래는 IDEAS.md에 있던 원래 아이디어(기록 보존)와 구현의 대응이다.

## 원래 아이디어

region(제어)/branch(구독+노드+자식제어 혼재)를 역할 축으로 다시 자른다:
Control(kind/cond/size/anchor/가지들[{subsIndex, childControlIndices[]}]) +
Subs(구독/노드만 - 잎, 트리 아님). 순회가 Control 단일 축 재귀가 되어 현행
region<->branch 교차 상호 재귀/자기 전달(`child.detach(..., child)`)이 사라진다.
pool+인덱스는 유지(객체 참조 잔류가 GC를 막는 위험 회피). build 중 subs 전환은
control 경계에서만 - RENDER는 같은 subs를 이어 쓴다(현행과 동일). 구조 위상은
현행과 동형이라 rename+재배치 성격 - attach 끝 노드 추적 등 로직은 이식 대상.
보류된 rename 건(branch/region 이름)의 답이기도 하다.

## 구현

- region과 branch를 블록 하나(`TBlock`)로 합쳤고, 종류는 가지, `@if`, `@for` 셋이다. 블록은 `blockPool`의 번호로
  가리키고 런타임 그래프의 블록 노드가 된다.
- 트리는 블록끼리의 own 간선 한 축이다. 자식 목록은 따로 두지 않고 own 간선 outgoing을 읽는다. 순회는
  `detachBlock`/`attachBlock`의 한 축 재귀다.
- 조건은 `@if` 블록이 들지 않고 그래프 간선으로 나타낸다 - 조건 식 노드에서 가지 블록 노드로 가는 고르기
  간선(개수 `@for`는 group 간선)이다.
