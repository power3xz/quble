# 구독 층과 표현식 층

식 보간(`${rate * 2}`)의 값이 입력 leaf에서 DOM까지 가는 길을 큰 그림으로 적는다. 현재 구현 설명이라 코드가
바뀌면 따라 고친다. 필드, API, 성능상의 이유는 각 파일의 주석에 있다. 식을 평가하는 법은 `EXPR-EVAL.md`, leaf가
store에 놓이는 모양은 `LEAF-STORE-LAYOUT.md`가 맡는다.

## 1. 층

```
  [vm]      vm.ts, 두 인터프리터
              |                  |
              v                  v
  [block]   block.ts  ------>  [graph]  runtime-graph.ts
              |                  |
              |                  v
              |                [expr]   expr-layer.ts 외
              |                  |
              v                  v
  [subscription]  leaf-store.ts의 createLeafStoreSubject
              |
              v
  [store]   leaf-store.ts의 leafStore
```

화살표는 호출하는 방향이다. 아래층은 위층을 모른다. 그림에 없는 호출이 둘 있다 - `[vm]`은 결과 leaf를 연결할 때
(`bindResultLeaf`)와 발화 때 식을 한 번 평가할 때(`evaluateOnce`) `[expr]`을 직접 호출하고, `[graph]`는 leaf 값을
`[store]`에서 직접 읽는다.

- `[vm]`: 바이트코드를 해석하며 값 자리를 DOM에 걸고, 식 노드를 만들어 달라고 그래프에 요청한다. 그래프, 식
  인스턴스 풀, 블록 풀을 만들고, 바뀐 leaf로 식을 다시 평가하는 통지 전 단계(`evaluateChangedLeafReaders`)를
  `[subscription]`에 등록한다.
- `[block]`: `@if`/`@for` 가지를 붙이고 떼고 반납한다. 가지의 DOM 노드와 통지 구독을 블록 풀에 들고, 블록끼리의
  관계(소유, 조건, observe하는 식)는 그래프의 블록 노드와 간선으로 둔다. store와 그래프는 함수 인자로 받는다.
- `[graph]`: 런타임 그래프. 식 노드와 블록 노드, 그 사이의 간선, 식 노드가 읽는 leaf(leaf 간선), 낡음 표시를 들고
  바뀐 leaf를 읽는 식 노드를 표시하고 평가한다. 식 노드의 내용(바이트코드, scope)은 모르고 `[expr]`을 호출해 평가한다.
- `[expr]`: 식 인스턴스를 풀에 두고 평가한다. 같은 식을 공유하는 공유 맵을 든다(4절). 그래프를 모른다.
- `[subscription]`: 구독 층. 통지 구독과 통지 전 단계 하나를 들고, `set`, `write`, `notify`, batch로 통지 전
  단계와 통지 구독을 순서대로 호출한다. 값은 `[store]`에 기록한다. 그래프와 식은 모른다.
- `[store]`: leaf 값을 읽고 기록하기만 한다. 구독을 모른다.

`[subscription]`과 `[store]`는 둘 다 `leaf-store.ts`에 있다. store는 모든 층이 읽는 기반 층이다 - `[graph]`도 leaf
값을 store에서 직접 읽는다(`get`). 쓰기는 정해진 경로로만 한다. 입력 leaf는 handler의 `set`, 결과 leaf는
`[expr]`의 `writeResult`가 기록한다.

## 2. 값이 바뀔 때

leaf와 그것을 읽는 쪽을 잇는 것은 둘이다.

- **leaf 간선**: `[graph]`가 식 노드마다 그 노드가 읽는 leaf를 기록한 것이다. 식 노드를 처음 평가할 때 걸고, 노드를
  반납할 때 지운다. 입력 leaf가 바뀌면 그 leaf를 읽는 식 노드를 다시 평가한다.
- **통지 구독**(`subscribe`): leaf의 확정된 값을 받아 DOM에 기록하거나 가지를 켜고 끈다. `[vm]`이 만든다.

```
  props    rate = leaf 0 (2650)
  템플릿   p() { ${rate} }                          <- 툴바
           @for 행 둘 { span() { ${rate * 2} } }    <- 두 행이 `rate * 2`의 식 노드 하나를 공유한다(4절)
  마운트 뒤
    leaf 0   입력 leaf    <- `rate * 2`의 leaf 간선, 툴바의 통지 구독
    leaf 7   결과 leaf    <- 두 행의 통지 구독. 값 5300
```

`set(0, 3000)`이 호출되면 이렇게 진행된다.

```
  1. [subscription]  [store]의 leaf 0에 3000을 기록한다            값이 같으면 여기서 끝
  2. [subscription]  통지 전 단계에 바뀐 leaf 모음 {0}을 넘긴다
  3. [graph]         leaf 0을 읽는 `rate * 2`에 낡음 표시를 켠다. 표시를 모두 끝낸 뒤 평가해 6000을 얻는다
                     직전 값(5300)과 같으면 기록도 하지 않는다
     [expr]          그래프가 호출해 결과 leaf 7에 6000을 기록한다(writeResult)
     [vm]            값이 바뀐 노드의 결과 leaf [7]을 모아 돌려준다
  4. [subscription]  바뀐 leaf 0, 돌려받은 leaf 7 순으로 통지 구독을 호출한다   툴바에 3000, 두 행에 6000
```

- 결과 leaf에 기록하는 것은 `[expr]`이다. `[subscription]`은 돌려받은 leaf를 통지만 한다.
- 통지 구독은 통지 전 단계가 끝난 뒤에 호출되므로 중간 값이 DOM에 닿지 않는다.
- 3에서 기록한 결과 leaf를 다른 식 노드가 leaf 간선으로 읽으면(합성 인자로 넘긴 식), `[vm]`이 그 결과 leaf로 3을
  다시 진행한다. 값이 바뀐 노드가 없으면 끝난다.

batch 안의 `set`은 값만 기록하고 바뀐 leaf를 모은다. 가장 바깥 batch가 끝날 때 위 2~4가 한 번 진행된다. 통지 전
단계는 그동안 바뀐 leaf 전체를 받고, 읽는 leaf 여럿이 함께 바뀐 식 노드도 한 번만 평가한다.

## 3. 식 노드의 생애

식 노드는 식 인스턴스 하나다. 식 인스턴스는 식 하나가 한 scope에서 읽는 leaf들과 결과이고, `[expr]`의 풀에 있다.
풀의 번호(`exprInstanceIndex`)가 곧 그래프의 식 노드 번호다. 가지는 이 번호를 직접 들지 않고, 가지 블록 노드에서
식 노드로 observer 간선을 건다.

| 호출 | 호출하는 쪽, 시점 | 하는 일 |
|---|---|---|
| `addExprInstance` | `[vm]`, 값 자리를 만들 때 | 식 노드를 얻고(`nodeOf`나 `createNode`), 가지 블록 노드에서 observer 간선을 걸고, 낡았으면 평가해 값을 받는다(`freshValueOf`) |
| `allocResultLeaf` | `[vm]`, 위 직후 | 결과 leaf를 할당해 인스턴스에 연결한다(`bindResultLeaf`). 공유한 노드면 이미 있는 결과 leaf를 그대로 쓴다 |
| `request` | `[block]`, 가지가 DOM에 붙을 때 | 가지가 observe하는 식 노드가 낡았으면 평가한다(5절) |
| `removeBlockNode` | `[block]`, 가지가 없어질 때 | observer 간선을 지운다. observer도 값 입력으로 읽는 노드도 없는 식 노드는 반납한다(`freeIfUnheld`) |

식 노드를 만들 때 그래프는 그 식이 평가할 때마다 읽는 입력 식(계산 식의 입력, 삼항의 cond)의 노드도 만들어 값 입력
간선으로 잇는다. 삼항의 갈래는 처음 고를 때 만든다. 노드를 반납하면(`freeIfUnheld`) leaf 간선을 지우고 `[expr]`의
`free`가 공유 키, 결과 leaf, 풀 번호를 반납한다. 그 노드가 읽던 입력 노드도 읽는 쪽이 없어지면 함께 반납한다.

가지가 DOM에서 떨어져도 식 노드의 leaf 간선은 그대로다 - 떼고 붙일 때 풀고 거는 것은 가지의 통지 구독뿐이다.
처음 붙지 않은 가지(`@if`의 고르지 않은 쪽)는 처음 고를 때 만들어지므로 그전에는 식 노드도 통지 구독도 없다.

## 4. 공유

같은 컴포넌트 안의 같은 식(`localExprIndex`)이 여러 `@for` 행에 나오고 행마다 읽는 값이 같으면, 행들이 식 노드
하나를 사용한다. 값 자리를 만들 때 `[vm]`이 아래 순서로 공유할지, 어느 노드를 사용할지 정한다.

```
  level 구하기 -> forDepth와 비교 -> scopeUid 고르기 -> 공유 맵 조회 -> 있으면 그 노드, 없으면 create + markShared
```

### level

식이 읽는 변수 중 가장 깊은 변수가 정의된 스코프의 깊이다(컴포넌트 0, 첫 `@for` 1). `expr-level.ts`가 슬롯
배치와 식이 읽는 가장 큰 `scope_index`로 구한다. 슬롯은 props 뒤에 `@for`마다 item, index 둘이 붙는다.

```
  props a, b, rows    scope_index 0~2    level 0
  첫 @for             3, 4               level 1
  안쪽 @for           5, 6               level 2
```

컴포넌트마다 처음 필요할 때 한 번 구해 둔다.

### forDepth

값 자리가 이 컴포넌트 안에서 든 `@for` 깊이다. `loopIndexStack`(열린 `@for` 행마다 둘씩 쌓인다) 길이의 절반에서,
이 컴포넌트에 들어올 때까지 쌓인 깊이(`loopIndexBase`)를 뺀다. `level`이 `forDepth`보다 작을 때만 공유한다.
같으면 행마다 값이 다르다.

| 식 | 읽는 변수 | `level` | 자리의 `forDepth` | 동작 |
|---|---|---|---|---|
| `${a * b}` | props | 0 | 0 (루트) | 새로 만든다 |
| `${a * b}` | props | 0 | 1 (`@for` 행 안) | 컴포넌트 전체가 노드 하나를 사용한다 |
| `${row.x * a}` | `@for` 변수, props | 1 | 1 | 행마다 새로 만든다 |
| `${outer.age * 2}` | 바깥 `@for` 변수 | 1 | 2 (안쪽 `@for` 행 안) | 같은 바깥 행 아래의 안쪽 행들이 하나를 사용한다 |

입력 식의 노드는 `[vm]`이 아니라 그래프가 입력을 연결할 때 같은 공유 맵으로 찾는다(`nodeOf`). 입력 노드는 입력 식의
`level` 깊이 scope에 두므로, 행마다 만든 식 노드들이 행과 상관없는 입력 식의 노드 하나를 함께 읽는다.

### scopeUid

스코프(컴포넌트 RENDER 한 번 또는 `@for` 행 하나)가 열릴 때마다 받는 번호다. 부모 표 `scopeParentPool`(`Pool<number>`)의
칸 번호이고, 칸 값은 부모 scope의 scopeUid다(`vm.ts`의 `allocScopeUid`). 번호는 scope를 연 가지의 `scopeUids`에 기록하고,
`freeBlockTree`(`block.ts`)가 그 가지를 반납할 때 함께 반납해 다시 할당된다. RENDER와 `@for` 행(`buildIteration`)이 열릴 때
`scopeUidStack`에 쌓고 닫힐 때 꺼낸다.
나중에 만드는 가지(`@if`의 `lazyBuild`, `@for`가 늘 때)는 만든 시점의 스택을 복사해 두므로 같은 번호를 본다.

공유 키의 `scopeUid`는 `level`이 가리키는 스코프의 번호다. 스택은 컴포넌트를 가로질러 쌓이므로 이 컴포넌트의
루트 스코프는 맨 위에서 `forDepth`만큼 내려간 자리고, 거기서 `level`만큼 올라간 자리를 고른다
(`vm.ts`의 `scopeUidAtLevel`).

```
  scopeUidStack[length - 1 - forDepth + level]

  Page RENDER > Page의 @for 행 > Card RENDER > Card의 @for 행
  scopeUidStack    [ 0 ,  1 ,  2 ,  3 ]
  Card 안 forDepth 1에서   level 0 -> [2] (Card RENDER)   level 1 -> [3] (Card의 행)
```

### 공유 맵

`ExprInstancePool.shared[globalExprIndex].get(scopeUid)`가 식 노드 번호다.

- `findShared`: 키로 찾는다. 없으면 `NOT_SHARED`.
- `markShared`: 새로 만든 노드를 자기 `(globalExprIndex, scopeUid)`로 올린다.
- `free`: 노드를 반납할 때(observer도 값 입력으로 읽는 노드도 없음) 그 키가 이 노드를 가리키면 지운다. 같은 식을
  `@for` 안(공유)과 밖(공유 안 함)에서 쓰면 두 노드의 키가 같아, 가리키는지 보지 않으면 공유하지 않은 쪽을 반납할
  때 공유한 쪽의 항목이 빠진다. `scopeUid`는 반납 뒤 다시 할당되지만, 그 scope의 식 노드는 scope를 연 가지와 함께
  먼저 반납되므로 옛 키가 새 scope에 걸리지 않는다.

### 재사용

찾은 노드에는 새 가지 블록 노드에서 observer 간선을 하나 더 걸고, 같은 결과 leaf에 통지 구독을 건다. 노드가 낡았으면
(쉬는 동안 입력이 바뀌었으면) 값을 받기 전에 평가한다(`freshValueOf`). 낡지 않았으면 다시 평가하지 않고 지난 값을
사용한다.

## 5. 쉬는 동안 바뀐 입력

`@if` 가지가 떨어져 쉬는 동안에도 식 노드의 leaf 간선은 남는다. 입력이 바뀌면 그래프가 그 노드에 낡음 표시와
바뀐 leaf 자리의 비트를 켠다(`markLeafChanged`). 평가할 때 그래프는 노드를 observe하는 블록 노드 중 평가 대상인
것이 있는지 본다(`request`). 블록 노드가 평가 대상인지는 그 블록 노드와 조상 중 고르기 간선이나 group 간선이
들어오는 가장 가까운 블록 노드로 정한다 - 고르기 간선이면 조건 식 노드의 값이 label과 맞아야 하고, group 간선이면
행 번호가 행 수보다 작아야 한다. 그런 블록 노드가 없으면 평가 대상이다. 조건이 식이 아닌 `@if`(`IF`)와 본문에 식이
없는 개수 `@for`(`FOR_COUNT_VAR`)는 간선을 걸지 않지만, 그 본문에는 식 노드도 없다(`BYTECODE.md` #5.2). 평가 대상이 아니면 평가하지 않고 표시와 비트를 그대로 둔다. 비트가 이미 0이
아닌 노드는 다시 평가 목록에 넣지 않으므로, 쉬는 동안 flush가 여러 번 지나가도 비트만 쌓인다. 결과 leaf는 낡은
채 남는다.

가지가 다시 붙을 때 `[block]`이 통지 구독을 걸고 놓친 값을 따라잡은 뒤, 가지 블록 노드가 observe하는 식 노드마다
`request`를 호출한다. 낡은 노드만 쌓인 비트로 평가한다. 값이 바뀌었으면 그래프가 결과 leaf에 기록하고, 가지를 붙인
`[vm]`이 붙이기가 끝난 뒤 그 leaf를 `notify`한다(`notifyChangedNodes`). 가지가 붙는 것은 flush의 통지 단계라, 값이
바뀐 결과 leaf를 돌려줄 통지 전 단계가 이미 끝났기 때문이다. 쉬는 동안 입력이 바뀌지 않은 노드는 낡지 않아
평가하지 않는다.

비트에는 쉬는 동안 바뀐 leaf 자리가 모두 모여 있어 식을 한 번 평가한다. 바뀐 leaf마다 따로 평가하면 나머지 입력이
낡은 채 평가한 중간 값까지 결과 leaf에 기록하고 통지한다.

행이 `@if (show)` 안에 있어 꺼졌던 가지가 다시 붙을 때:

```
  꺼진 동안   set(0, 3000)      `rate * 2`에 낡음 표시와 rate 자리 비트를 켠다. show가 false라 평가하지 않는다.
                                leaf 7은 5300 그대로
  다시 붙임   1. 통지 구독을 건다
              2. leaf 7의 낡은 값(5300)으로 DOM을 한 번 맞춘다
              3. request: show가 true이고 노드가 낡아 식을 평가한다 -> leaf 7에 6000을 기록 -> 붙이기가 끝난 뒤
                 통지 -> DOM 6000
```

꺼진 동안 새 행이 붙으면, 새 행은 공유한 노드를 찾고 그 노드가 낡았으므로 값을 받기 전에 평가한다(4절 재사용).
새 행이 처음 그리는 값은 최신이다.

평가할지는 가지가 아니라 식 노드의 낡음 표시가 정한다. 새 행은 처음 붙는 가지지만, 공유한 노드는 그전부터 쉬며
비트를 모았을 수 있다.

## 6. 남은 것

- **`[vm]`의 경계**: `vm.ts` 한 파일이 DOM 바인딩과 조립(그래프, 식 인스턴스 풀, 블록 풀, store 연결)을 함께 맡는다.
- **`scopeUid` 낭비**: `@for` 행과 `RENDER`마다 번호를 받지만 대부분의 행에는 공유하는 식이 없다.
- **같은 깊이의 중복**: `forDepth`와 `level`이 같으면 같은 행 안에서 같은 식이 두 번 나와도 공유하지 않는다.
- 공유 결정의 이유와 버린 안은 `DECISIONS.md`의 "식 인스턴스 공유"에 있다.
