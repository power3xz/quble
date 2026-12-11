# 표현식 평가

값 자리 식(텍스트 보간, 속성값)과 `@if` 조건 식을 런타임이 어떻게 평가하고, 식이 읽는 leaf가 바뀌면
어떻게 다시 평가하는지 그림으로 본다. payload/context 값의 식은 발화 때 한 번 평가하고 leaf 간선을 걸지 않는다(2절 끝).
계약이 아니라 현재 구현 설명이라 코드가 바뀌면 따라 고친다. 바이트 형식은 core/BYTECODE.md #4 `<EXPR>`에 있다. 값이
입력 leaf에서 DOM까지 가는 큰 그림과 식 노드의 생애는 `SUBSCRIPTION-LAYERS.md`가 맡는다.

| 파일 | 맡은 일 |
|---|---|
| expr-opcode.ts | opcode와 명령 크기 |
| expr-skip-table.ts | 식 정의마다 한 번 만드는 표(`buildSkipTable`) |
| expr-eval.ts | 평가(`runExpr`, `evalExpr`, `reevalExpr`) |
| expr-layer.ts | 식 인스턴스 풀(`ExprInstancePool`) - 인스턴스의 cache와 입력 값을 들고 평가를 호출한다(`evaluate`, `reevaluate`) |
| runtime-graph.ts | 식 노드가 읽는 leaf(leaf 간선)와 바뀐 leaf 자리 비트, 입력 요청과 비교, 삼항 고르기(`RuntimeGraph`) |

## 1. 식의 모양 - 트리와 후위 바이트

식은 트리이고, 바이트코드는 그 트리를 후위 표기로 편 것이다.

```
((a + b) * c) - (d + e)

              SUB
            /     \
         MUL       ADD
        /   \     /   \
      ADD    c   d     e
     /   \
    a     b
```

`a`는 `LOAD_VAR a` 한 명령이고 3바이트를 차지한다. 연산은 1바이트다. 아래 표의 `=`는 그 부분식이
차지하는 구간이다.

| 위치 | 0 | 3 | 6 | 7 | 10 | 11 | 14 | 17 | 18 |
|---|---|---|---|---|---|---|---|---|---|
| 명령 | `a` | `b` | ADD | `c` | MUL | `d` | `e` | ADD | SUB |
| `a + b` | = | = | = | | | | | | |
| `(a + b) * c` | = | = | = | = | = | | | | |
| `d + e` | | | | | | = | = | = | |
| 식 전체 | = | = | = | = | = | = | = | = | = |

**부분식은 후위 바이트에서 이어진 구간이다.** 구간은 늘 잎에서 시작하고, 끝은 그 부분식의 가장 바깥
연산이다.

한 위치에서 여러 부분식이 시작할 수 있다. 위치마다 거기서 시작하는 부분식의 끝 연산을 바깥 것부터
적어 둔다(`sameStartOpChain`).

| 시작 위치 | 끝 연산(바깥부터) | 부분식 |
|---|---|---|
| 0 | 18, 10, 6 | 식 전체, `(a + b) * c`, `a + b` |
| 11 | 17 | `d + e` |
| 3, 7, 14 | 없음 | `b`, `c`, `e`는 부모의 오른쪽 자식이다 |

런타임은 이 구간을 바이트를 한 번 훑어 얻는다. 스택에 값 대신 "그 값을 만든 부분식의 시작 위치"를
올린다. 연산을 만나면 오른쪽 피연산자의 시작을 꺼내고, 남은 왼쪽 피연산자의 시작이 곧 이 연산의
부분식 시작이다.

| 명령 | 스택(시작 위치) | 이 연산의 부분식 |
|---|---|---|
| `a` | [0] | |
| `b` | [0, 3] | |
| ADD(6) | [0] | 0~6 |
| `c` | [0, 7] | |
| MUL(10) | [0] | 0~10 |

## 2. 평가

`runExpr`가 후위 바이트를 앞에서부터 한 번 돈다. 이 문서의 예는 아래 식 하나로 이어 간다.

```
props { rows: { title: string, score: number }[], cursor: number }

${rows[cursor].score * 2}
```

store의 leaf 배치다. rows 필드 leaf에는 요소가 아니라 arrayInfoIndex가 들고, 요소 목록은 arrayPool의
`elemStartLeafIndices`가 `[2, 4, 6]`으로 든다. 길이 leaf(`sizeLeafIndex`)는 `ELEM_AT`이 처음 읽을 때 잡는다.

| leaf | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
|---|---|---|---|---|---|---|---|---|---|
| 값 | 0 | 0 | "A" | 10 | "B" | 20 | "C" | 30 | 3 |
| 뜻 | rows(arrayInfoIndex) | cursor | rows[0].title | rows[0].score | rows[1].title | rows[1].score | rows[2].title | rows[2].score | rows 길이 |

컴파일러는 인덱스 접근을 떼어 내 이 식을 셋으로 나눈다. `#k`는 그 식의 입력 자리 k에 든 식의 값을 올리는
`LOAD_INPUT k`다. 셋은 각각 그래프의 식 노드가 되고, 값 입력 간선으로 이어진다.

| 식 | 하는 일 | 명령(위치) |
|---|---|---|
| 주소 식 `rows[cursor]` | 요소가 시작하는 leafIndex를 낸다 | LOAD_VAR rows(0), LOAD_VAR cursor(3), ELEM_AT(6) |
| 값 읽기 식 `#0.score` | 주소에 필드 거리를 더해 그 leaf를 읽는다. 입력 0은 주소 식 | LOAD_INPUT 0(0), FIELD_AT 1(2), READ_LEAF(4) |
| 바깥 식 `#0 * 2` | 입력 0은 값 읽기 식 | LOAD_INPUT 0(0), LOAD_SMALL_INT 2(2), MUL(4) |

같은 scope에서 `rows[cursor].title`도 읽으면 두 값 읽기 식이 주소 식 하나를 함께 입력으로 받는다. 식 전체가
인덱스 접근 하나(`${rows[cursor].score}`)면 값 읽기 식이 곧 그 식이다.

스택에는 값이 오르는데, **주소 식과 값 읽기 식의 앞부분은 값 대신 leafIndex를 올린다.** 요소 위치는 인덱스를
평가해 봐야 정해지기 때문이다. 입력 값은 그래프가 입력 노드를 먼저 평가해 풀에 담아 둔다(`setInputValue`).

| 식 | 명령 | 스택 | 비고 |
|---|---|---|---|
| 주소 | LOAD_VAR rows | [0] | rows 필드 leaf의 값 = arrayInfoIndex 0 |
| 주소 | LOAD_VAR cursor | [0, 0] | cursor |
| 주소 | ELEM_AT | [2] | `elemStartLeafIndices[0]` = 2. 길이 leaf 8을 읽은 것으로 기록한다 |
| 값 읽기 | LOAD_INPUT 0 | [2] | 주소 식의 값 |
| 값 읽기 | FIELD_AT 1 | [3] | 2 + score의 offset 1 |
| 값 읽기 | READ_LEAF | [10] | leaf 3의 값 |
| 바깥 | LOAD_INPUT 0 | [10] | 값 읽기 식의 값 |
| 바깥 | LOAD_SMALL_INT 2 | [10, 2] | |
| 바깥 | MUL | [20] | |

평가하며 두 가지를 모은다.

**cache** - 연산마다 결과 한 칸. 식 길이가 아니라 연산 수만큼 잡는다. 건너뛸 부분식이 생길 수 있거나
`READ_LEAF`나 `ELEM_AT`이 있는 식의 인스턴스만 둔다(3절 끝). 위 셋 가운데 주소 식과 값 읽기 식이 둔다.

| 식 | 연산 | cache |
|---|---|---|
| 주소 | ELEM_AT(6) | [2] |
| 값 읽기 | FIELD_AT(2), READ_LEAF(4) | [3, 10] |

**reads** - 읽은 leaf와 읽은 명령의 위치. 처음 평가할 때 그래프는 여기서 leaf 간선을 얻는다. leaf 간선은 식의
trigger(3절) 번호 자리마다 읽은 leafIndex를 둔 배열이다. 못 읽은 trigger(범위 밖 에러로 식이 중간에 멈춘 경우)와
`LOAD_INPUT` trigger는 leaf를 읽지 않아 -1이다.

| 식 | 읽은 leaf | 읽은 위치 | leaf 간선 |
|---|---|---|---|
| 주소 | 0, 1, 8 | 0, 3, 6 | [0, 1, 8] |
| 값 읽기 | 3 | 4 | [-1, 3] - trigger LOAD_INPUT, READ_LEAF 순 |
| 바깥 | 없음 | | [-1] |

### payload/context 값

`SEND({ row: rows[cursor] })`처럼 payload/context 값에 온 식은 이벤트가 발화할 때 `assembledValue`가
한 번 평가한다(`evaluateOnce`). 식 노드를 만들지 않고 cache도 reads도 없이 평가하며 leaf 간선을 걸지 않는다 -
핸들러가 받는 것은 발화 시점의 값이다. 바인딩 때(`toAssembled`)는 식 번호와 그때의 슬롯(`argumentSourcePairs` -
만든 뒤 바뀌지 않아 참조로 든다)만 들어 둔다. 슬롯은 leaf를 가리키므로 인덱스가 나중에 바뀌어도(`set`, `removeAt`이
당긴 회차 번호) 발화 때 현재 값을 읽는다.

결과 타입(field의 `type_ref`)에 따라 식이 끝나는 곳과 발화 때 하는 일이 나뉜다.

| 결과 타입 | 식이 끝나는 곳 | 발화 때 |
|---|---|---|
| 원시 | 값(READ_LEAF나 연산자) | 스택에 남은 값을 그대로 넘긴다 |
| 객체/배열 | leafIndex(ELEM_AT이나 FIELD_AT) | 그 leafIndex부터 leaf 개수만큼을 조립해 넘긴다 |

위 store에서 `row: rows[cursor]`(cursor = 0)는 ELEM_AT에서 끝나 스택에 2가 남는다. 요소 하나가 2칸이라
leaf 2, 3을 조립해 `{ title: "A", score: 10 }`을 넘긴다.

요소가 없는 인덱스면 ELEM_AT이 `RangeError`를 throw하고 핸들러는 호출되지 않는다.

## 3. 부분 재평가

식이 읽는 leaf 하나가 바뀌면, 그 leaf를 읽지 않는 부분식은 계산하지 않고 cache의 지난번 값을 올린다.

```
(a + b) * (c - d)
```

| 위치 | 0 | 3 | 6 | 7 | 10 | 13 | 14 |
|---|---|---|---|---|---|---|---|
| 명령 | `a` | `b` | ADD | `c` | `d` | SUB | MUL |
| c가 바뀌면 | 건너뜀 | 건너뜀 | cache 값을 올림 | 읽음 | 읽음 | 계산 | 계산 |

건너뛸 곳은 trigger마다 미리 정해 둔다(`triggerNumberToSkipPastOps`). 키는 부분식이 시작하는 잎 위치, 값은 그
부분식의 끝 연산 위치다.

| 바뀐 trigger | 건너뛸 표 | 건너뛰는 부분식 |
|---|---|---|
| a, b | `{ 7: 13 }` | `c - d` |
| c, d | `{ 0: 6 }` | `a + b` |

표를 만들 때는 잎마다, 거기서 시작하는 부분식을 바깥 것부터 보며 바뀐 위치를 품지 않은 첫 부분식을
고른다. c(위치 7)가 바뀔 때 위치 0에서는

| 부분식 | 구간 | 7을 품는가 | |
|---|---|---|---|
| 식 전체 | 0~14 | 품는다 | 안쪽으로 |
| `a + b` | 0~6 | 안 품는다 | 건너뛴다 `{ 0: 6 }` |

끝 연산 다음 명령은 `끝 위치 + 그 명령의 바이트 수`다. `FIELD_AT`처럼 operand가 붙은 연산이 끝일 수
있어 `+ 1`이 아니다.

### trigger

store leaf를 읽는 명령을 "같은 leaf를 읽는가"로 묶은 것이 trigger다. 식 문법의 변수(a, rows)와는 다르다.
번호는 식에 처음 나오는 순서다.

| 식 | trigger |
|---|---|
| `a + a` | a는 한 trigger - 두 위치가 늘 함께 바뀐다 |
| `s + s.length` | `LOAD_VAR s`와 `LOAD_STRING_LENGTH s`는 둘 다 s의 값 leaf를 읽어 한 trigger |
| `xs[0] + xs.length` | `LOAD_ARRAY_LENGTH xs`는 길이 leaf(`sizeLeafIndex`)를 읽어 `LOAD_VAR xs`와 다른 trigger |
| `READ_LEAF`가 둘인 식 | 각각 따로 trigger - 읽는 leaf는 실행 중에 정해지지만 명령 위치는 고정 |
| `ELEM_AT` | 하나하나가 따로 trigger - 그 배열의 길이 leaf를 읽는다. 요소가 빠지거나 더해져도 배열 필드 leaf의 값(arrayInfoIndex)은 그대로라, 길이 leaf로 요소 위치가 바뀐 것을 안다 |
| `(a * b) + #0` | `LOAD_INPUT`도 trigger - 입력 식의 값이 바뀌면 그 trigger가 바뀐 것으로 보고 `a * b`를 건너뛴다. 같은 입력 자리를 두 번 읽으면 한 trigger |

입력 자리와 trigger 번호는 식에 나오는 순서에 따라 어긋난다. `#0 + a + #1`이면 trigger는 #0=0, a=1, #1=2다. 표의
`inputPositionToTriggerNumber`가 입력 자리 -> trigger 번호(`[0, 2]`)를 든다.

`${rows[cursor].score * 2}`에서 score leaf만 바뀌면 값 읽기 식이 leafIndex를 내는 앞부분을 건너뛴다. `READ_LEAF`
trigger의 건너뛸 표는 `{ 0: 2 }`이다.

| 위치 | 0 | 2 | 4 |
|---|---|---|---|
| 명령 | LOAD_INPUT 0 | FIELD_AT 1 | READ_LEAF |
| score가 바뀌면 | 건너뜀 | cache 값 3을 올림 | 다시 읽음 |

### 식 정의당 한 번과 노드마다

**식 정의당 한 번** - 식 바이트만으로 정해져, 같은 식을 쓰는 식 노드(`@for` 회차마다 생기는 것)가
공유한다. `ExprEvaluator`가 `globalExprIndex`(모듈 전체에서 유일한 식 번호)로 찾는 배열에 처음 필요할 때 한
번 만들어 둔다. 평가기는 VM마다 하나라 표도 VM마다 따로다.

| 무엇 | 사용처 |
|---|---|
| `triggerNumberToSkipPastOps` | trigger마다 건너뛸 표 |
| `triggerMaskToSkipPastOps` | 둘 이상의 trigger가 함께 바뀔 때의 표. 바뀐 trigger 조합이 처음 나올 때 만들어 담는다(4절) |
| `opInstrPosToCacheIndex`, `opCount` | 연산 위치 -> cache 칸 번호, 연산 수 |
| `triggerNumberToInstrPoses`, `instrPosToTriggerNumber` | trigger -> 읽는 위치, 위치 -> trigger. 어느 leaf를 어느 trigger가 읽었는지 모은다 |
| `inputPositionToTriggerNumber` | 입력 자리 -> trigger 번호. 입력 식의 값이 바뀌면 이 번호의 비트를 켠다 |
| `hasIndexAccess` | 식에 `READ_LEAF`나 `ELEM_AT`이 있는가. 다시 평가할 때 읽은 leaf를 모아 leaf 간선을 고칠지 정한다(5절) |
| `mightSkip` | 바뀐 trigger에 따라 건너뛸 부분식이 생길 수 있는가 |
| `sameStartOpChain` | 위의 표를 만들 때만 사용한다 |

**노드마다**

| 무엇 | 크기 | 드는 곳 |
|---|---|---|
| cache | 연산 수 | 풀의 인스턴스 |
| 입력 값(`inputValues`) | 입력 수 | 풀의 인스턴스 |
| leaf 간선 | trigger 수. trigger마다 읽는 leafIndex | 그래프(`leafIncoming`) |
| 바뀐 leaf 자리 비트 | 정수 하나. trigger 번호의 비트 | 그래프(`changedLeafPositions`) |
| 지난번 결과 | 값 하나. 바뀐 trigger가 없을 때 그대로 돌려준다 | 그래프(`values`) |

leaf 간선은 leaf 기준(leaf마다 읽는 trigger 목록)이 아니라 trigger 기준으로 든다. trigger 수는 식 정의가 정해
배열을 처음부터 맞는 크기로 잡고, 건너뛸 표는 정의의 것을 그대로 쓴다. 행마다 다른 것은 읽는 leafIndex뿐이다.
leaf 기준으로 들면 leaf마다 작은 배열이 생기고, 빈 배열에 push로 채운 배열은 V8이 늘어날 몫까지 잡아 많은
행에서 쓰지 않는 용량이 크게 남는다.

어느 trigger가 바뀌어도 건너뛸 부분식이 없는 식(`a - b`, `big > 50`, 위의 바깥 식)도 표는 만들고 `mightSkip`이
false다. 이런 식의 인스턴스는 `READ_LEAF`와 `ELEM_AT`이 없으면 cache를 두지 않고, 다시 평가할 때 읽기를 모으지
않고 처음부터 평가한다(`runFromScratch`). 읽는 leaf가 scope로 정해져 바뀌지 않기 때문이다. `READ_LEAF`나
`ELEM_AT`이 있으면 건너뛸 것이 없어도(`#0 ReadLeaf`) cache를 두고 `runPartial`로 평가해 leaf 간선을 고친다(5절).
trigger가 32개를 넘는 식은 trigger별 표를 만들지 않고 늘 처음부터 평가한다(4절).

## 4. 다시 평가

leaf가 바뀌면 그래프가 그 leaf를 읽는 식 노드를 찾아 다시 평가한다. 식 노드마다 구독 함수를 두지 않는다 - 그래프가
leaf마다 그 leaf를 읽는 노드(`leafOutgoing`)와, 노드마다 trigger 자리의 leafIndex(`leafIncoming`)를 숫자로 든다.

```
leaf 0 (rows)    --\
leaf 1 (cursor)  ---+--> 주소 식 노드의 바뀐 leaf 자리 비트
leaf 8 (rows 길이) -/       markLeafChanged: 바뀐 leaf를 읽는 trigger 자리의 비트를 켜고 낡음 표시
                           evaluateMarked: 표시를 모두 끝낸 뒤 평가
                           reevaluate with 그 비트의 건너뛸 표
```

1. **표시** - 통지 전 단계가 이번 flush에서 바뀐 leaf 전체를 넘기면, 그래프가 leaf마다 읽는 노드의 그 trigger
   자리 비트를 켜고 낡음 표시를 한다(`markLeafChanged`). 그 노드의 값을 활성 값 입력 간선으로 읽는 노드에도
   낡음 표시를 올린다. 입력 노드의 새 값은 아직 몰라 위로는 비트를 켜지 않는다.
2. **평가** - 표시를 모두 끝낸 뒤 표시한 노드를 요청한다(`evaluateMarked`). 계산 식 노드는 입력 노드를 먼저
   요청하고, 그 값을 풀에 담으며 지난 값과 다른 입력 자리를 비트로 모은다(`setInputValue`). 풀은 바뀐 leaf
   자리 비트에 바뀐 입력의 trigger 비트(`inputPositionToTriggerNumber`)를 더해 건너뛸 표를 고르고 다시
   평가한다(`runPartial`). 두 비트가 모두 0이면 평가하지 않고 지난 값을 돌려준다.

다시 평가한 값이 지난 값과 같으면 결과 leaf에 기록도 통지도 하지 않는다.

**식이 다른 식의 결과 leaf를 읽을 때** - 합성 인자로 식을 넘기면(`Comp(x={a * b})`, `PUSH_EXPR`) 자식 식이 부모 식의
결과 leaf를 입력 leaf처럼 읽는다. 둘 사이에 값 입력 간선이 없고 결과 leaf의 leaf 간선으로만 이어진다. 그래서 통지 전
단계(`evaluateChangedLeafReaders`)는 바뀐 leaf로 표시와 평가를 한 뒤, 이번에 기록한 결과 leaf를 바뀐 leaf로 다시
표시하고 평가한다. 평가 결과가 또 결과 leaf를 기록하면 더 없을 때까지 이어서 돈다. 식의 의존에 순환이 없어
끝난다. 읽는 leaf가 바뀌고 앞 식의 결과 leaf도 바뀐 식은 한 flush에서 두 번 평가한다(값은 나중 것이 맞다).

**`runExpr`는 런타임이 가진 스택 하나를 다시 쓴다.** 호출마다 스택 배열과 클로저를 만들면 모든 행이
다시 평가하는 갱신에서 행 수만큼 객체가 생겼다 버려진다. 없애도 클릭 시간은 그대로였고 할당량만 줄었다.
스택 높이는 호출마다 0부터 센다 - `ELEM_AT`가 범위 밖 에러로 멈추면 배열에 그때 값이 남는다.

**두 trigger가 한 leaf를 읽을 때** - 부모가 같은 leaf를 두 prop으로 넘긴 경우다. 자식 식 `${x + y}`에
부모가 x, y로 같은 leaf 23을 넘기면

```
leaf 간선   [23, 23]    x, y
```

leaf 23을 읽는 노드 목록에는 이 노드가 한 번만 든다. leaf 23이 바뀌면 두 자리의 비트를 함께 켜므로, 두 trigger를
하나도 품지 않은 부분식의 표를 쓴다(아래 "한 flush에서 읽는 leaf 여럿이 바뀔 때"와 같은 표다).

**한 flush에서 읽는 leaf 여럿이 바뀔 때** - 바뀐 leaf마다 그 자리의 비트를 켜 한 정수에 모으고, 노드는 표시를
모두 끝낸 뒤 한 번만 평가한다. 그 trigger들을 하나도 품지 않은 부분식만 건너뛰며 한꺼번에 평가한다. 평가할 때
낡음 표시를 지우므로 같은 flush에서 다시 평가하는 일은 없다(앞 식의 결과 leaf를 읽는 식은 예외다 - 위 문단).

```
((a + b) * c) - (d + e)       trigger a=0, b=1, c=2, d=3, e=4
a와 c가 함께 바뀌면            { 11: 17 }   d + e(위치 11~17)만 건너뛴다
a와 d가 함께 바뀌면            {}           건너뛸 부분식이 없어 처음부터 평가한다
```

trigger마다의 표(`triggerNumberToSkipPastOps`)를 합친 것이다. 바뀐 trigger는 trigger 번호를 비트로 모은 정수(a=0,
c=2가 바뀌면 `0b101`)로 다루고, 같은 식을 쓰는 모든 노드가 조합이 같으면 같은 표를 쓰므로
`triggerMaskToSkipPastOps`에 그 정수를 키로 담아 둔다. 조합이 처음 나올 때 한 번만 계산한다. 노드마다 하는
일은 비트를 켜는 것과 표를 찾는 것뿐이라 배열을 만들지 않는다. trigger가 32개를 넘는 식은 정수에 담을 수 없어
trigger별 표를 만들지 않고 처음부터 평가한다.

**가지를 떼고 붙일 때** - leaf 간선은 가지가 아니라 식 노드가 든다. 가지는 식 노드로 observer 간선을 걸 뿐이고,
가지가 떨어져도 식 노드의 leaf 간선은 그대로다. `${rows[cursor].score * 2}` 하나가 놓인 가지에서 결과 leaf가 9면

```
branch.leafIndices           [9 ]           통지 구독을 걸 leaf (결과 leaf)
branch.updateFns             [fn]           그 leaf의 통지 구독 함수
가지 블록 노드 --observer--> 바깥 식 노드 <--값 입력-- 값 읽기 식 노드 <--값 입력-- 주소 식 노드
                                            leaf 간선 [-1, 3]           leaf 간선 [0, 1, 8]
```

- 가지를 떼면 통지 구독만 푼다. 떨어진 동안 입력이 바뀌면 그래프가 식 노드에 낡음 표시와 비트를 쌓되, 가지가
  평가 대상이 아니라 평가하지 않는다.
- 가지를 붙이면 통지 구독을 다시 걸고, 가지가 observe하는 식 노드를 요청한다(`request`). 낡은 노드만 쌓인 비트로
  한 번 평가한다. 바뀐 trigger를 한꺼번에 평가하는 것은 "한 flush에서 읽는 leaf 여럿이 바뀔 때"와 같다.

## 5. 인덱스 접근과 leaf 간선 고치기

`cursor`가 바뀌면 값 읽기 식의 `READ_LEAF`가 읽는 leaf 자체가 바뀐다. leaf 간선도 새 leaf로 고쳐야 한다.

| cursor | 주소 식(ELEM_AT) | 값 읽기 식(FIELD_AT) | READ_LEAF가 읽는 leaf | 값 읽기 식의 leaf 간선 |
|---|---|---|---|---|
| 0 | 2 | 3 | 3 (10) | [-1, 3] |
| 1 | 4 | 5 | 5 (20) | [-1, 5] |

**읽는 leaf가 실행 중에 바뀌는 것은 `READ_LEAF`와 `ELEM_AT`뿐이다.** 다른 명령이 읽는 leaf는 scope로 정해진다 -
배열 조작은 값을 옮기지 leaf 자리를 옮기지 않는다(DECISIONS.md "배열 항목 식별자(key) - 도입 안 함"). `ELEM_AT`은
어느 배열의 길이 leaf를 읽을지가 실행 중에 정해진다. 바깥 식은 읽는 leaf가 그대로라 leaf 간선을 고칠 일이 없다.
컴파일러가 `READ_LEAF`를 값 읽기 식에만, `ELEM_AT`을 주소 식에만 두므로 leaf 간선을 고치는 식도 이 둘뿐이다.

**다시 평가할 때 실행한 읽기 명령을 모아 비교한다.** 표의 `hasIndexAccess`가 true인 식만 `runPartial`이 reads를
모은다. reads는 `[leafIndex, 명령 위치, ...]` 쌍이다. 풀이 쌍마다 `instrPosToTriggerNumber`로 trigger 번호를 찾아
`[trigger 번호, leafIndex]`로 그래프에 돌려주고(`rereadLeaves`), 그래프가 그 자리의 leaf 간선을 고친다
(`setLeafEdge`). 건너뛴 부분식 안의 명령은 실행되지 않아 reads에 없고, 읽는 leaf도 그대로다. cursor가 0에서 1로
바뀌면

1. 주소 식이 cursor trigger가 바뀐 것으로 다시 평가해 4를 낸다. 읽은 leaf는 그대로(0, 1, 8)라 leaf 간선도 그대로다.
2. 값 읽기 식은 입력 0의 값이 2에서 4로 바뀌어 입력 0의 trigger(`inputPositionToTriggerNumber[0]` = 0)가 바뀐
   것으로 다시 평가한다. `FIELD_AT`이 5를 내고 `READ_LEAF`가 leaf 5를 읽는다. reads는 `[5, 4]`다.
3. 위치 4는 trigger 1이다. leaf 간선 자리 1의 3과 5가 다르므로 5로 바꾸고
   - 이 노드에서 3을 읽는 자리가 더 없으니 leaf 3을 읽는 노드 목록에서 이 노드를 뺀다.
   - leaf 5를 읽는 노드 목록에 이 노드를 넣는다. 이미 있으면 그대로다.

`hasIndexAccess`가 false인 식은 reads를 모으지 않는다. 모으면 leaf를 읽을 때마다 배열에 push해 다시 평가가
느려졌다.

**중첩은 따로 다룰 것이 없다.** `${columns[lane].cards[seat].title}`은 인덱스 접근마다 주소 식과 값 읽기 식이 생기고,
안쪽 값 읽기 식이 바깥 주소 식의 입력이 된다.

| 식 | 명령 |
|---|---|
| 주소 1 | LOAD_VAR columns, LOAD_VAR lane, ELEM_AT |
| 값 읽기 1 | LOAD_INPUT(주소 1), FIELD_AT(cards), READ_LEAF - cards 배열 필드 leaf를 읽는다 |
| 주소 2 | LOAD_INPUT(값 읽기 1), LOAD_VAR seat, ELEM_AT |
| 값 읽기 2 | LOAD_INPUT(주소 2), FIELD_AT(title), READ_LEAF |

lane이 바뀌면 값 읽기 1이 cards leaf로, 그 값이 바뀌어 주소 2가 다른 cards 배열의 길이 leaf로, 값 읽기 2가 title
leaf로 각자 leaf 간선을 고친다.

### 배열 조작

**removeAt** - 목록만 당기고 요소 leaf는 옮기지 않는다.

```
removeAt(rows, 0)

elemStartLeafIndices   [2, 4, 6]  ->  [4, 6]
leaf 0 (rows)          0          ->  0
leaf 8 (rows 길이)     3          ->  2
```

cursor 0이 가리키는 요소는 A에서 B로 바뀌었지만, rows 필드 leaf 0의 값은 그대로다. 그래서 `removeArrayElementAt`이
길이 leaf 8에 새 길이를 `set`하고, rows 필드 leaf 0에 `notify`를 호출한다. 주소 식은 두 leaf를 모두 읽어 다시
평가하고, 값 읽기 식이 leaf 간선을 고친다.

```
set(leaf 8, 2), notify(leaf 0)
  -> 주소 식이 다시 평가           ELEM_AT 4
  -> 값 읽기 식이 다시 평가        FIELD_AT 5, READ_LEAF가 leaf 5를 읽음
  -> 값 읽기 식의 leaf 간선 자리 1을 3 -> 5
```

| 조작 | 처리 |
|---|---|
| `removeAt` | 위와 같이 길이 leaf `set`과 필드 leaf `notify` |
| `setArray` - 줄어듦 | 꼬리 요소를 반납하고 길이 leaf를 `set`, 필드 leaf에 `notify`. 반납된 자리를 가리키던 식이 다시 평가해 범위 밖 에러를 낸다 |
| `setArray` - 같거나 늘어남 | 겹치는 자리는 요소 leaf에 값을 기록한다. leaf 간선이 걸린 leaf에 새 값이 들어와 따로 할 일이 없다 |
| `swapAt` | 요소 목록에서 두 요소를 맞바꾸고 필드 leaf에 `notify`한다. 인덱스 접근 식이 다시 평가해 새 자리의 요소를 가리킨다 |
| `push` | 꼬리에 붙이고 길이 leaf를 `set`한다. 기존 인덱스가 가리키는 요소는 안 바뀐다 |

**범위 밖 인덱스는 에러다.** 요소가 없는 인덱스(범위 밖, 음수, 정수 아님)면 `ELEM_AT`이 `RangeError`를
throw한다. 다른 언어의 배열 접근처럼 핸들러가 인덱스를 범위 안에 두어야 한다.

| 범위 밖이 되는 때 | 에러가 올라오는 곳 |
|---|---|
| 처음 그릴 때 | `compile` 호출 |
| 핸들러가 인덱스를 `set`하거나 `removeAt`, `setArray`로 배열을 줄임 | 핸들러가 끝날 때(`dispatch`). 핸들러 안의 `try`로는 받지 못한다 |
| 핸들러 밖에서 `store.set` | 그 `set` 호출 |

핸들러 안의 통지는 핸들러가 끝날 때 칸마다 모아 보내므로(LEAF-STORE-LAYOUT.md 4절), 식이 다시 평가하며
`RangeError`를 throw하는 시점도 핸들러가 끝날 때다. 노드 평가가 예외를 throw해도 나머지 노드를 모두 평가하고,
첫 예외를 그 뒤에 다시 throw한다.

## 6. 버린 안

| 안 | 버린 이유 |
|---|---|
| 다시 평가할 때마다 건너뛸 부분식을 고른다 - 잎 위치마다 거기서 시작하는 부분식을 바깥 것부터 보며, 바뀐 leaf를 읽는 위치가 구간 안에 있는지 비교한다 | 비교 비용이 다시 평가할 때마다 들어, 다시 계산할 연산이 많으면 처음부터 평가하도록 비율 판단을 따로 두어야 했다. trigger마다 표를 미리 계산하면 비교도 비율 판단도 없다 |
| 식이 읽는 leaf마다 구독 함수를 따로 둔다 | 많은 행에서 함수가 수만 개 늘어 힙이 크게 늘었고, 명령 수가 아니라 메모리가 CPU 캐시를 넘쳐 다시 평가가 처음부터 평가보다 느려졌다 |
| 한 flush에서 읽는 leaf 여럿이 바뀌어도 leaf마다 따로 다시 평가한다 | 먼저 평가한 쪽이 다른 부분식의 cache에 든 옛 값을 섞어 쓴 중간 값이 DOM에 쓰였다. 환율+세율 동시 변경이 한 변경의 약 2배(14.1 대 7.3 ms) |
| 바뀐 trigger마다의 표를 `runExpr`가 위치마다 모두 비교한다 | 위치마다 반복이 들고, 바뀐 trigger 조합마다 합친 표를 한 번 계산해 담아 두는 쪽이 같거나 빨랐다(`rateAndTax` 9.4, `bulk` 22.3 ms) |
| 바뀐 trigger 조합의 합친 표를 다시 평가할 때마다 계산한다 | 1만 행이 같은 조합인데 행마다 계산해 `bulk`가 약 15% 느려졌다(23.1 대 26.6 ms). 조합마다 한 번만 만들어 모든 노드가 공유한다 |
| 바뀐 trigger의 목록을 배열로 모아 넘긴다 | 행마다 배열이 생겨 `전체 행 일괄 갱신`의 힙 증가가 4957에서 6890 KB로 늘었다. trigger 번호의 비트마스크로 넘기면 4243 KB다 |
| 건너뛸 표를 인스턴스마다 식 길이의 배열로 | 조회는 객체와 같거나 느렸고, 인스턴스마다 배열이 늘어 메모리만 커졌다 |
| 컴파일러가 명령어에 건너뛸 자리를 표시한다 - 부분식 앞에 `SKIP`(건너뛸 곳, cache 번호), 뒤에 `STORE` | 런타임 분석은 없어지지만 갱신 속도 이득이 없다. 건너뛸 것이 없을 때 처음부터 평가로 돌아가지 못해 최악의 경우 크게 느리다 |
| 결합/분배 법칙으로 식 모양 바꾸기 - `((a + b) + c) + d`를 `(a + b) + (c + d)`로, `x*b0 + x*b1`을 `x*(b0 + b1)`로 | number가 부동소수점이라 묶는 순서를 바꾸면 값이 달라진다(`(0.1 + 0.2) + 0.3` 대 `0.1 + (0.2 + 0.3)`) |
| `READ_LEAF`마다 그 leafIndex를 정하는 연산 위치를 표에 달아(`readLeafIndexOpsByVar`), 다시 평가한 뒤 그 연산의 cache에서 새 leafIndex를 꺼낸다 | 인덱스 접근을 주소 식과 값 읽기 식으로 떼어 내 `READ_LEAF`가 값 읽기 식에만 남았다. 실행한 읽기 명령을 leaf 간선과 비교하는 쪽이 표 없이 같은 일을 하고, 입력이 있는 식의 부분 재평가와도 한 경로가 된다 |
| 다시 평가할 때 모든 식이 읽은 leaf를 모아 비교한다 | 읽는 leaf가 바뀌지 않는 식까지 leaf를 읽을 때마다 push해 다시 평가가 느려졌다. `READ_LEAF`나 `ELEM_AT`이 있는 식(`hasIndexAccess`)만 모은다 |
| `ELEM_AT`에 인덱스 쪽 부분식 길이를 operand로 싣는다 | 포맷이 바뀌어 BYTECODE.md, codegen, 런타임, qubb 인스펙터가 함께 바뀌는데, 런타임이 표를 만들 때 이미 식을 훑고 있어 얻을 것이 없다 |

**보류** - 식 평가를 wasm으로. wasm 해석기가 JS 해석기보다 빨랐지만, 지금 병목은 식 계산이 아니라
메모리와 DOM 반영이라 넣지 않았다.

## 7. 잴 때

벤치는 레포 루트의 bench-expr/에 있다(`./bench-expr.sh`).

- 여러 구현을 한 프로세스에서 차례로 재면 V8의 최적화 상태가 섞여 같은 코드가 측정마다 크게
  흔들린다. 식과 구현 조합마다 프로세스(브라우저는 페이지)를 따로 띄운다.
- 라운드 최솟값은 GC 비용을 가린다. 중앙값과 p90을 같이 본다.
- 다음 프레임까지 재면 주사율에 묶여 차이가 안 보인다. DOM 반영 시점은 MutationObserver로 잰다.
- node에서 DOM 없이 재면 메모리 차이가 안 보인다. 노드 메모리를 바꾸는 변경은 브라우저에서 잰다.
- 클릭 시간에 안 보이는 차이가 할당량에서 보일 수 있다. 비교 표의 "힙 증가" 지표로 본다. Chrome을
  `--enable-precise-memory-info`로 띄워야 바이트 단위로 나온다. 같은 대상을 구현만 바꿔 잴 때는 URL에
  `tag`를 붙여(`quble.html?tag=before`) 결과를 나눠 담는다.
- 할당이 어디서 나오는지는 node에서 `node:inspector`의 `HeapProfiler.startSampling`으로 호출 지점별로
  나눠 본다. V8이 함수를 인라인하면 호출 경계가 지워져 여러 함수의 할당이 한 줄로 합쳐지므로, 출처를
  나눌 때만 `--no-turbo-inlining`으로 끈다. 인라인을 끄면 할당 자체가 달라질 수 있어(반복자 객체가
  생기는 것 등) 양은 인라인을 켠 측정으로 본다.

## 8. 남은 것

- **모든 행의 값이 바뀌는 갱신이 처음부터 평가보다 약간 느리다**(환율 변경). 식 계산 자체는 더
  빠른데, 프로파일에서 차이가 텍스트 반영과 `reevalExpr` 호출 쪽에서 난다. 원인은 모른다.
  `runExpr`의 호출마다 할당은 원인이 아니었다(4절 - 없앴지만 클릭 시간이 그대로).
