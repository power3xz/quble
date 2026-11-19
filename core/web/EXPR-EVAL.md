# 표현식 평가

값 자리 식(텍스트 보간, 속성값)과 `@if` 조건 식을 런타임이 어떻게 세고, 식이 읽는 leaf가 바뀌면
어떻게 다시 세는지 그림으로 본다. payload/context 값의 식은 발화 때 한 번 세고 구독하지 않는다(2절 끝). 계약이 아니라 현재 구현 설명이라 코드가 바뀌면 따라 고친다. 바이트
형식은 core/BYTECODE.md #4 `<EXPR>`에 있다.

| 파일 | 맡은 일 |
|---|---|
| expr-opcode.ts | opcode와 명령 크기 |
| expr-skip-table.ts | 식 정의마다 한 번 만드는 표(`buildSkipTable`) |
| expr-eval.ts | 평가(`runExpr`, `evalExpr`, `reevalExpr`) |
| expr-layer.ts | 식 인스턴스와 파생 구독(`ExprInstancePool`), 구독 옮기기(`resubscribeMovedLeaves`) |
| region.ts | 가지를 떼고 붙일 때 식 인스턴스를 떼고 붙이기(`teardownBranchSubs`, `restoreBranchSubs`) |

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
`elemStartLeafIndices`가 `[2, 4, 6]`으로 든다.

| leaf | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 |
|---|---|---|---|---|---|---|---|---|
| 값 | 0 | 0 | "A" | 10 | "B" | 20 | "C" | 30 |
| 뜻 | rows(arrayInfoIndex) | cursor | rows[0].title | rows[0].score | rows[1].title | rows[1].score | rows[2].title | rows[2].score |

컴파일러는 인덱스 접근을 떼어 내 이 식을 셋으로 나눈다. `#k`는 그 식의 입력 자리 k에 든 식의 값을 올리는
`LOAD_INPUT k`다.

| 식 | 하는 일 | 명령(위치) |
|---|---|---|
| 주소 식 `rows[cursor]` | 요소가 시작하는 leafIndex를 낸다 | LOAD_VAR rows(0), LOAD_VAR cursor(3), ELEM_AT(6) |
| 값 읽기 식 `#0.score` | 주소에 필드 거리를 더해 그 leaf를 읽는다. 입력 0은 주소 식 | LOAD_INPUT 0(0), FIELD_AT 1(2), READ_LEAF(4) |
| 바깥 식 `#0 * 2` | 입력 0은 값 읽기 식 | LOAD_INPUT 0(0), LOAD_SMALL_INT 2(2), MUL(4) |

같은 scope에서 `rows[cursor].title`도 읽으면 두 값 읽기 식이 주소 식 하나를 함께 입력으로 받는다. 식 전체가
인덱스 접근 하나(`${rows[cursor].score}`)면 값 읽기 식이 곧 그 식이다.

스택에는 값이 오르는데, **주소 식과 값 읽기 식의 앞부분은 값 대신 leafIndex를 올린다.** 요소 위치는 인덱스를
세어 봐야 정해지기 때문이다.

| 식 | 명령 | 스택 | 비고 |
|---|---|---|---|
| 주소 | LOAD_VAR rows | [0] | rows 필드 leaf의 값 = arrayInfoIndex 0 |
| 주소 | LOAD_VAR cursor | [0, 0] | cursor |
| 주소 | ELEM_AT | [2] | `elemStartLeafIndices[0]` = 2 |
| 값 읽기 | LOAD_INPUT 0 | [2] | 주소 식의 값 |
| 값 읽기 | FIELD_AT 1 | [3] | 2 + score의 offset 1 |
| 값 읽기 | READ_LEAF | [10] | leaf 3의 값 |
| 바깥 | LOAD_INPUT 0 | [10] | 값 읽기 식의 값 |
| 바깥 | LOAD_SMALL_INT 2 | [10, 2] | |
| 바깥 | MUL | [20] | |

평가하며 두 가지를 모은다.

**cache** - 연산마다 결과 한 칸. 식 길이가 아니라 연산 수만큼 잡는다. 건너뛸 부분식이 생길 수 있거나
`READ_LEAF`가 있는 식의 인스턴스만 둔다(3절 끝). 위 셋 가운데 값 읽기 식만 둔다.

| 값 읽기 식의 연산 | FIELD_AT(2) | READ_LEAF(4) |
|---|---|---|
| cache | 3 | 10 |

**reads** - 읽은 leaf와 읽은 명령의 위치. 인스턴스는 여기서 구독할 leaf(`readLeaves`)를 얻는다. cache가 있는
인스턴스는 변수마다 읽은 leaf(`varNumberToLeafIndex`)를 들고, 못 읽은 변수(범위 밖 에러로 식이 중간에 멈춘
경우)와 `LOAD_INPUT` 변수는 leaf를 읽지 않아 -1이다. cache가 없는 인스턴스는 읽은 leaf를 중복 없이 든다.

| 식 | 읽은 leaf | 읽은 위치 | `readLeaves` |
|---|---|---|---|
| 주소 | 0, 1 | 0, 3 | [0, 1] |
| 값 읽기 | 3 | 4 | [-1, 3] - 변수 LOAD_INPUT, READ_LEAF 순 |
| 바깥 | 없음 | | [] |

### payload/context 값

`SEND({ row: rows[cursor] })`처럼 payload/context 값에 온 식은 이벤트가 발화할 때 `assembledValue`가
한 번 센다. cache도 reads도 없이 세고 구독하지 않는다 - 핸들러가 받는 것은 발화 시점의 값이다. 바인딩
때(`toAssembled`)는 식 바이트와 그때의 슬롯(`argumentSourcePairs` - 만든 뒤 바뀌지 않아 참조로 든다)만 들어 둔다. 슬롯은 leaf를
가리키므로 인덱스가 나중에 바뀌어도(`set`, `removeAt`이 당긴 회차 번호) 발화 때 현재 값을 읽는다.

결과 타입(field의 `type_ref`)에 따라 식이 끝나는 곳과 발화 때 하는 일이 나뉜다.

| 결과 타입 | 식이 끝나는 곳 | 발화 때 |
|---|---|---|
| 원시 | 값(READ_LEAF나 연산자) | 스택에 남은 값을 그대로 넘긴다 |
| 객체/배열 | leafIndex(ELEM_AT이나 FIELD_AT) | 그 leafIndex부터 leaf 개수만큼을 조립해 넘긴다 |

위 store에서 `row: rows[cursor]`(cursor = 0)는 ELEM_AT에서 끝나 스택에 2가 남는다. 요소 하나가 2칸이라
leaf 2, 3을 조립해 `{ title: "A", score: 10 }`을 넘긴다.

요소가 없는 인덱스면 ELEM_AT이 `RangeError`를 던지고 핸들러는 호출되지 않는다.

## 3. 부분 재평가

식이 읽는 leaf 하나가 바뀌면, 그 leaf를 읽지 않는 부분식은 계산하지 않고 cache의 지난번 값을 올린다.

```
(a + b) * (c - d)
```

| 위치 | 0 | 3 | 6 | 7 | 10 | 13 | 14 |
|---|---|---|---|---|---|---|---|
| 명령 | `a` | `b` | ADD | `c` | `d` | SUB | MUL |
| c가 바뀌면 | 건너뜀 | 건너뜀 | cache 값을 올림 | 읽음 | 읽음 | 계산 | 계산 |

건너뛸 곳은 변수마다 미리 정해 둔다(`varNumberToSkipPastOps`). 키는 부분식이 시작하는 잎 위치, 값은 그
부분식의 끝 연산 위치다.

| 바뀐 변수 | 건너뛸 표 | 건너뛰는 부분식 |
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

### 변수

store leaf를 읽는 명령을 "같은 leaf를 읽는가"로 묶은 것이 변수다.

| 식 | 변수 |
|---|---|
| `a + a` | a는 한 변수 - 두 위치가 늘 함께 바뀐다 |
| `s + s.length` | `LOAD_VAR s`와 `LOAD_STRING_LENGTH s`는 둘 다 s의 값 leaf를 읽어 한 변수 |
| `xs[0] + xs.length` | `LOAD_ARRAY_LENGTH xs`는 길이 leaf(`sizeLeafIndex`)를 읽어 `LOAD_VAR xs`와 다른 변수 |
| `READ_LEAF`가 둘인 식 | 각각 따로 변수 - 읽는 leaf는 실행 중에 정해지지만 명령 위치는 고정 |
| `(a * b) + #0` | `LOAD_INPUT`도 변수 - 입력 식이 다시 셀 인스턴스가 되면 그 변수가 바뀐 것으로 보고 `a * b`를 건너뛴다. 같은 입력 자리를 두 번 읽으면 한 변수 |

입력 자리와 변수 번호는 식에 나오는 순서에 따라 어긋난다. `#0 + a + #1`이면 변수는 #0=0, a=1, #1=2다. 표의
`inputPositionToVarNumber`가 입력 자리 -> 변수 번호(`[0, 2]`)를 든다.

`${rows[cursor].score * 2}`에서 score leaf만 바뀌면 값 읽기 식이 leafIndex를 내는 앞부분을 건너뛴다. `READ_LEAF`
변수의 건너뛸 표는 `{ 0: 2 }`이다.

| 위치 | 0 | 2 | 4 |
|---|---|---|---|
| 명령 | LOAD_INPUT 0 | FIELD_AT 1 | READ_LEAF |
| score가 바뀌면 | 건너뜀 | cache 값 3을 올림 | 다시 읽음 |

### 식 정의당 한 번과 인스턴스마다

**식 정의당 한 번** - 식 바이트만으로 정해져, 같은 식을 쓰는 인스턴스(`@for` 회차마다 생기는 것)가
공유한다. `ExprEvaluator`가 `globalExprIndex`(모듈 전체에서 유일한 식 번호)로 찾는 배열에 처음 필요할 때 한
번 만들어 둔다. 평가기는 VM마다 하나라 표도 VM마다 따로다.

| 무엇 | 사용처 |
|---|---|
| `varNumberToSkipPastOps` | 변수마다 건너뛸 표 |
| `varMaskToSkipPastOps` | 둘 이상의 변수가 함께 바뀔 때의 표. 바뀐 변수 조합이 처음 나올 때 만들어 담는다(4절) |
| `opInstrPosToCacheIndex`, `opCount` | 연산 위치 -> cache 칸 번호, 연산 수 |
| `varNumberToInstrPoses`, `instrPosToVarNumber` | 변수 -> 읽는 위치, 위치 -> 변수. 어느 leaf를 어느 변수가 읽었는지 모은다 |
| `inputPositionToVarNumber` | 입력 자리 -> 변수 번호. 입력 식이 다시 셀 인스턴스가 되면 이 번호의 비트를 켠다 |
| `hasIndexAccess` | 식에 `READ_LEAF`가 있는가. 다시 셀 때 읽은 leaf를 모아 구독을 옮길지 정한다(5절) |
| `mightSkip` | 바뀐 변수에 따라 건너뛸 부분식이 생길 수 있는가 |
| `sameStartOpChain` | 위의 표를 만들 때만 사용한다 |

**인스턴스마다**

| 무엇 | 크기 |
|---|---|
| cache | 연산 수 |
| 구독 함수 | 하나(4절) |
| `readLeaves` | 변수 수. 변수마다 읽는 leafIndex(`varNumberToLeafIndex`) |
| 지난번 결과 | 값 하나. 바뀐 leaf를 읽는 변수가 없을 때 그대로 돌려준다 |

인스턴스는 leaf 기준(leaf마다 읽는 변수 목록과 건너뛸 표)이 아니라 변수 기준으로 든다. 변수 수는 식
정의가 정해 배열을 처음부터 맞는 크기로 잡고, 건너뛸 표는 정의의 것을 그대로 쓴다. 행마다 다른 것은
읽는 leafIndex뿐이다. leaf 기준으로 들면 leaf마다 작은 배열이 생기고, 빈 배열에 push로 채운 배열은
V8이 늘어날 몫까지 잡아 많은 행에서 쓰지 않는 용량이 크게 남는다.

어느 변수가 바뀌어도 건너뛸 부분식이 없는 식(`a - b`, `big > 50`, 위의 주소 식과 바깥 식)도 표는 만들고
`mightSkip`이 false다. 이런 식의 인스턴스는 `READ_LEAF`가 없으면 cache를 두지 않고, 다시 셀 때 읽기를 모으지 않고
처음부터 센다(`runFromScratch`). 읽는 leaf가 scope로 정해져 바뀌지 않기 때문이다. `READ_LEAF`가 있으면 건너뛸
것이 없어도(`#0 ReadLeaf`) cache를 두고 `runPartial`로 세어 구독을 옮긴다(5절). 표가 null인 것은 변수가 32개를
넘는 식뿐이다(4절).

## 4. 구독

**식 인스턴스마다 파생 구독 함수는 하나다.** 식이 읽는 leaf마다 같은 함수를 건다. 구독 층이 flush마다
이 함수를 한 번 호출하며 이번 flush에서 바뀐 leaf 전체(`changedLeaves`)를 넘기고, 함수는 그중 식이 읽는
변수를 골라 건너뛸 표를 정한다. 함수가 돌려준 값을 결과 leaf에 기록하고 통지하는 것은 구독 층이다
(SUBSCRIPTION-LAYERS.md 2절).

```
leaf 0 (rows)    --\
leaf 1 (cursor)  ---+--> runPartial(changedLeaves)
leaf 3 (score)   --/       changedVarMask = changedLeaves를 읽는 변수의 비트
                           reeval with 그 변수들의 건너뛸 표
```

다시 센 값이 결과 leaf의 값과 같으면 구독 층이 기록도 통지도 하지 않는다.

**식이 다른 식의 결과 leaf를 읽을 때** - 합성 인자로 식을 넘기면(`Comp(x={a * b})`, `PUSH_EXPR`) 자식 식이 부모 식의
결과 leaf를 입력 leaf처럼 읽는다. 둘 사이에 그래프 간선이 없고, 그 결과 leaf는 flush가 받은 `changedLeaves`에 없어서
표시되지 못한다. 그래서 `flush`는 바뀐 leaf로 push와 pull을 돈 뒤, 이번에 기록한 결과 leaf를 읽는 식을 같은 방식으로 한 번 더
표시하고 센다(`flushResultLeafReaders`). 센 결과가 또 결과 leaf를 기록하면 더 없을 때까지 이어서 돈다. 식의 의존에 순환이 없어
끝난다. 읽는 leaf가 바뀌고 앞 식의 결과 leaf도 바뀐 식은 한 flush에서 두 번 센다(값은 나중 것이 맞다).

leaf마다 함수를 따로 두면 많은 행에서 함수가 수만 개 늘어, 명령 수가 아니라 메모리가 CPU 캐시를
넘쳐 다시 세기가 처음부터 세기보다 느려졌다. 같은 이유로 함수가 잡는 변수도 줄인다 - 건너뛸 부분식이
없는 식에는 cache도 표도 잡지 않고 처음부터 세는 함수를 따로 만든다(`ExprInstancePool.create`).

**`runExpr`는 런타임이 가진 스택 하나를 다시 쓴다.** 호출마다 스택 배열과 클로저를 만들면 모든 행이
다시 세는 갱신에서 행 수만큼 객체가 생겼다 버려진다. 없애도 클릭 시간은 그대로였고 할당량만 줄었다.
스택 높이는 호출마다 0부터 센다 - `ELEM_AT`가 범위 밖 에러로 멈추면 배열에 그때 값이 남는다.

**두 변수가 한 leaf를 읽을 때** - 부모가 같은 leaf를 두 prop으로 넘긴 경우다. 자식 식 `${x + y}`에
부모가 x, y로 같은 leaf 23을 넘기면

```
varNumberToLeafIndex   [23, 23]    x, y
```

leaf 23은 한 번만 구독한다. leaf 23이 바뀌면 x, y가 함께 바뀌므로, 두 변수를 하나도 품지 않은 부분식의
표를 쓴다(아래 "한 flush에서 읽는 leaf 여럿이 바뀔 때"와 같은 표다).

**한 flush에서 읽는 leaf 여럿이 바뀔 때** - 함수가 받은 `changedLeaves`에서 `varNumberToLeafIndex`로 식이 읽는 변수를
모두 모아, 그 변수들을 하나도 품지 않은 부분식만 건너뛰며 한꺼번에 센다. 구독 층이 함수를 flush마다 한
번만 호출하므로 같은 flush에서 다시 세는 일은 없다(앞 식의 결과 leaf를 읽는 식은 예외다 - 위 문단).

```
((a + b) * c) - (d + e)       변수 a=0, b=1, c=2, d=3, e=4
a와 c가 함께 바뀌면            { 11: 17 }   d + e(위치 11~17)만 건너뛴다
a와 d가 함께 바뀌면            {}           건너뛸 부분식이 없어 처음부터 센다
```

변수마다의 표(`varNumberToSkipPastOps`)를 합친 것이다. 바뀐 변수는 변수 번호를 비트로 모은 정수(a=0, c=2가
바뀌면 `0b101`)로 다루고, 같은 식을 쓰는 모든 인스턴스가 조합이 같으면 같은 표를 쓰므로
`varMaskToSkipPastOps`에 그 정수를 키로 담아 둔다. 조합이 처음 나올 때 한 번만 계산한다. 행마다 하는
일은 `varNumberToLeafIndex`를 훑어 정수를 만드는 것과 표를 찾는 것뿐이라 배열을 만들지 않는다. 변수가 32개를
넘는 식은 정수에 담을 수 없어 표를 만들지 않고(`buildSkipTable`이 `null`), 처음부터 센다.

**가지를 떼고 붙일 때** - 파생 구독은 가지가 아니라 식 인스턴스가 든다. 가지는 식 인스턴스 번호만 들고,
가지가 붙고 떨어질 때 식 인스턴스가 입력 leaf의 구독을 걸고 푼다. `${rows[cursor].score * 2}` 하나가 놓인
가지에서 결과 leaf가 9면

```
branch.leafIndices           [9 ]           통지 구독을 걸 leaf (결과 leaf)
branch.updateFns             [fn]           그 leaf의 통지 구독 함수
branch.exprInstanceIndices   [2 ]           식 인스턴스 번호
                              |
                              v
식 인스턴스 2의 varNumberToLeafIndex     [0, 1, 3]      파생 구독을 걸 입력 leaf (rows, cursor, score)
```

- 가지를 떼면 통지 구독을 푼다. 식 인스턴스는 그 인스턴스를 든 가지가 모두 떨어졌을 때 입력 leaf의
  파생 구독을 푼다(공유한 인스턴스는 다른 가지가 붙어 있을 수 있다).
- 가지를 붙이면 둘 다 다시 건다. 식 인스턴스는 파생 구독이 풀렸던 적이 있으면 입력 leaf 전체를 바뀐 leaf로
  넘겨 함수를 한 번 호출해 풀린 동안 놓친 값을 따라잡는다. 바뀐 변수를 한꺼번에 세는 것은 "한 flush에서 읽는
  leaf 여럿이 바뀔 때"와 같다.

따라잡는 호출이 인덱스 접근의 구독을 옮기면 `readLeaves`가 바뀐다. 그래서 `attach`는 호출하기 전에 입력
leaf를 모아 둔다. 함수가 받은 leaf를 읽는 변수가 없으면 지난번 결과를 그대로 돌려준다.

## 5. 인덱스 접근과 구독 옮기기

`cursor`가 바뀌면 값 읽기 식의 `READ_LEAF`가 읽는 leaf 자체가 바뀐다. 구독도 새 leaf로 옮겨야 한다.

| cursor | 주소 식(ELEM_AT) | 값 읽기 식(FIELD_AT) | READ_LEAF가 읽는 leaf | 값 읽기 식이 구독하는 leaf |
|---|---|---|---|---|
| 0 | 2 | 3 | 3 (10) | 3 |
| 1 | 4 | 5 | 5 (20) | 5 |

**읽는 leaf가 실행 중에 바뀌는 것은 `READ_LEAF`뿐이다.** 다른 명령이 읽는 leaf는 scope로 정해진다 - 배열 조작은
값을 옮기지 leaf 자리를 옮기지 않는다(DECISIONS.md "배열 항목 식별자(key) - 도입 안 함"). 주소 식의 rows,
cursor와 바깥 식은 읽는 leaf가 그대로라 구독을 옮길 일이 없다. 컴파일러가 `READ_LEAF`를 값 읽기 식에만 두므로
구독을 옮기는 식도 값 읽기 식뿐이다.

**다시 셀 때 실행한 읽기 명령을 모아 비교한다.** 표의 `hasIndexAccess`가 true인 식만 `runPartial`이 reads를 모은다.
reads는 `[leafIndex, 명령 위치, ...]` 쌍이다. 쌍마다 `instrPosToVarNumber`로 변수 번호를 찾아 `readLeaves`의 그
자리와 비교한다(`resubscribeMovedLeaves`). 건너뛴 부분식 안의 명령은 실행되지 않아 reads에 없고, 읽는 leaf도
그대로다. cursor가 0에서 1로 바뀌면

1. 주소 식이 cursor 변수가 바뀐 것으로 처음부터 세어 4를 낸다. 값 읽기 식은 입력 0의 변수(`inputPositionToVarNumber[0]`
   = 0)가 바뀐 것으로 표시된다.
2. 값 읽기 식이 변수 0의 건너뛸 표(`{}`)로 다시 센다. `FIELD_AT`이 5를 내고 `READ_LEAF`가 leaf 5를 읽는다. reads는
   `[5, 4]`다.
3. 위치 4는 변수 1이다. `readLeaves[1]`의 3과 5가 다르므로 5로 바꾸고
   - 3을 읽는 변수가 더 없으니 3의 구독을 푼다.
   - 5에 구독을 건다. 같은 인스턴스를 같은 leaf에 두 번 걸어도 하나다.

`hasIndexAccess`가 false인 식은 reads를 모으지 않는다. 모으면 leaf를 읽을 때마다 배열에 push해 다시 세기가
느려졌다.

**중첩은 따로 다룰 것이 없다.** `${columns[lane].cards[seat].title}`은 인덱스 접근마다 주소 식과 값 읽기 식이 생기고,
안쪽 값 읽기 식이 바깥 주소 식의 입력이 된다.

| 식 | 명령 |
|---|---|
| 주소 1 | LOAD_VAR columns, LOAD_VAR lane, ELEM_AT |
| 값 읽기 1 | LOAD_INPUT(주소 1), FIELD_AT(cards), READ_LEAF - cards 배열 필드 leaf를 읽는다 |
| 주소 2 | LOAD_INPUT(값 읽기 1), LOAD_VAR seat, ELEM_AT |
| 값 읽기 2 | LOAD_INPUT(주소 2), FIELD_AT(title), READ_LEAF |

lane이 바뀌면 값 읽기 1이 cards leaf의 구독을, 그 값이 바뀌어 값 읽기 2가 title leaf의 구독을 각자 옮긴다.

### 배열 조작

**removeAt** - 목록만 당기고 요소 leaf는 옮기지 않는다.

```
removeAt(rows, 0)

elemStartLeafIndices   [2, 4, 6]  ->  [4, 6]
leaf 0 (rows)          0          ->  0
```

cursor 0이 가리키는 요소는 A에서 B로 바뀌었지만, 식이 읽는 leaf(0, 1, 3)는 하나도 값이 바뀌지 않았다.
`set`은 값이 같으면 구독 함수를 호출하지 않으므로, `removeArrayElementAt`이 rows 필드 leaf에 `notify`를
호출한다. 주소 식이 rows 변수가 바뀐 것으로 받아 위와 같은 경로로 다시 세고, 값 읽기 식이 구독을 옮긴다.

```
notify(leaf 0)
  -> 주소 식이 처음부터 셈           ELEM_AT 4
  -> 값 읽기 식이 다시 셈            FIELD_AT 5, READ_LEAF가 leaf 5를 읽음
  -> resubscribeMovedLeaves 3 -> 5
```

| 조작 | 처리 |
|---|---|
| `removeAt` | 위와 같이 `notify` |
| `setArray` - 줄어듦 | 꼬리 요소를 반납하고 `notify`. 반납된 자리를 가리키던 식이 다시 세어 범위 밖 에러를 낸다 |
| `setArray` - 같거나 늘어남 | 겹치는 자리는 요소 leaf에 값을 기록한다. 구독 중인 leaf에 새 값이 들어와 따로 할 일이 없다 |
| `swapAt` | 두 요소 leaf에 값을 맞바꿔 기록한다. 구독 중인 leaf에 새 값이 들어와 따로 할 일이 없다 |
| `push` | 꼬리에 붙여 기존 인덱스가 가리키는 요소가 안 바뀐다 |

`notify`는 다시 셀 식이 있을 때만 호출한다. 배열 필드 leaf를 구독하는 것은 그 배열을 인덱스로 읽는 주소 식뿐이라,
호출할 때마다 그 식이 모두 다시 센다.

**범위 밖 인덱스는 에러다.** 요소가 없는 인덱스(범위 밖, 음수, 정수 아님)면 `ELEM_AT`이 `RangeError`를
던진다. 다른 언어의 배열 접근처럼 핸들러가 인덱스를 범위 안에 두어야 한다.

| 범위 밖이 되는 때 | 에러가 올라오는 곳 |
|---|---|
| 처음 그릴 때 | `compile` 호출 |
| 핸들러가 인덱스를 `set`하거나 `removeAt`, `setArray`로 배열을 줄임 | 핸들러가 끝날 때(`dispatch`). 핸들러 안의 `try`로는 받지 못한다 |
| 핸들러 밖에서 `store.set` | 그 `set` 호출 |

핸들러 안의 통지는 핸들러가 끝날 때 칸마다 모아 보내므로(LEAF-STORE-LAYOUT.md 4절), 식이 다시 세어
`RangeError`를 throw하는 시점도 핸들러가 끝날 때다. 통지 중 구독자가 예외를 throw해도 나머지 칸은 모두
통지하고, 첫 예외를 그 뒤에 다시 throw한다.

## 6. 버린 안

| 안 | 버린 이유 |
|---|---|
| 다시 셀 때마다 건너뛸 부분식을 고른다 - 잎 위치마다 거기서 시작하는 부분식을 바깥 것부터 보며, 바뀐 leaf를 읽는 위치가 구간 안에 있는지 비교한다 | 비교 비용이 다시 셀 때마다 들어, 다시 계산할 연산이 많으면 처음부터 세도록 비율 판단을 따로 두어야 했다. 변수마다 표를 미리 계산하면 비교도 비율 판단도 없다 |
| 식이 읽는 leaf마다 구독 함수를 따로 둔다 | 많은 행에서 힙이 크게 늘어 다시 세기가 처음부터 세기보다 느려졌다(4절) |
| 한 flush에서 읽는 leaf 여럿이 바뀌어도 leaf마다 따로 다시 센다 | 먼저 센 쪽이 다른 부분식의 cache에 든 옛 값을 섞어 쓴 중간 값이 DOM에 쓰였다. 환율+세율 동시 변경이 한 변경의 약 2배(14.1 대 7.3 ms) |
| 바뀐 변수마다의 표를 `runExpr`가 위치마다 모두 비교한다 | 위치마다 반복이 들고, 바뀐 변수 조합마다 합친 표를 한 번 계산해 담아 두는 쪽이 같거나 빨랐다(`rateAndTax` 9.4, `bulk` 22.3 ms) |
| 바뀐 변수 조합의 합친 표를 다시 셀 때마다 계산한다 | 1만 행이 같은 조합인데 행마다 계산해 `bulk`가 약 15% 느려졌다(23.1 대 26.6 ms). 조합마다 한 번만 만들어 모든 인스턴스가 공유한다 |
| 바뀐 변수의 목록을 배열로 모아 넘긴다 | 행마다 배열이 생겨 `전체 행 일괄 갱신`의 힙 증가가 4957에서 6890 KB로 늘었다. 변수 번호의 비트마스크로 넘기면 4243 KB다 |
| 건너뛸 표를 인스턴스마다 식 길이의 배열로 | 조회는 객체와 같거나 느렸고, 인스턴스마다 배열이 늘어 메모리만 커졌다 |
| 컴파일러가 명령어에 건너뛸 자리를 표시한다 - 부분식 앞에 `SKIP`(건너뛸 곳, cache 번호), 뒤에 `STORE` | 런타임 분석은 없어지지만 갱신 속도 이득이 없다. 건너뛸 것이 없을 때 처음부터 세기로 돌아가지 못해 최악의 경우 크게 느리다 |
| 결합/분배 법칙으로 식 모양 바꾸기 - `((a + b) + c) + d`를 `(a + b) + (c + d)`로, `x*b0 + x*b1`을 `x*(b0 + b1)`로 | number가 부동소수점이라 묶는 순서를 바꾸면 값이 달라진다(`(0.1 + 0.2) + 0.3` 대 `0.1 + (0.2 + 0.3)`) |
| `READ_LEAF`마다 그 leafIndex를 정하는 연산 위치를 표에 달아(`readLeafIndexOpsByVar`), 다시 센 뒤 그 연산의 cache에서 새 leafIndex를 꺼낸다 | 인덱스 접근을 주소 식과 값 읽기 식으로 떼어 내 `READ_LEAF`가 값 읽기 식에만 남았다. 실행한 읽기 명령을 `readLeaves`와 비교하는 쪽이 표 없이 같은 일을 하고, 입력이 있는 식의 부분 재평가와도 한 경로가 된다 |
| 다시 셀 때 모든 식이 읽은 leaf를 모아 비교한다 | 읽는 leaf가 바뀌지 않는 식까지 leaf를 읽을 때마다 push해 다시 세기가 느려졌다. `READ_LEAF`가 있는 식(`hasIndexAccess`)만 모은다 |
| `ELEM_AT`에 인덱스 쪽 부분식 길이를 operand로 싣는다 | 포맷이 바뀌어 BYTECODE.md, codegen, 런타임, qubb 인스펙터가 함께 바뀌는데, 런타임이 표를 만들 때 이미 식을 훑고 있어 얻을 것이 없다 |

**보류** - 식 평가를 wasm으로. wasm 해석기가 JS 해석기보다 빨랐지만, 지금 병목은 식 계산이 아니라
메모리와 DOM 반영이라 넣지 않았다.

## 7. 잴 때

벤치는 레포 루트의 bench-expr/에 있다(`./bench-expr.sh`).

- 여러 구현을 한 프로세스에서 차례로 재면 V8의 최적화 상태가 섞여 같은 코드가 측정마다 크게
  흔들린다. 식과 구현 조합마다 프로세스(브라우저는 페이지)를 따로 띄운다.
- 라운드 최솟값은 GC 비용을 가린다. 중앙값과 p90을 같이 본다.
- 다음 프레임까지 재면 주사율에 묶여 차이가 안 보인다. DOM 반영 시점은 MutationObserver로 잰다.
- node에서 DOM 없이 재면 메모리 차이가 안 보인다(4절). 인스턴스 메모리를 바꾸는 변경은 브라우저에서
  잰다.
- 클릭 시간에 안 보이는 차이가 할당량에서 보일 수 있다. 비교 표의 "힙 증가" 지표로 본다. Chrome을
  `--enable-precise-memory-info`로 띄워야 바이트 단위로 나온다. 같은 대상을 구현만 바꿔 잴 때는 URL에
  `tag`를 붙여(`quble.html?tag=before`) 결과를 나눠 담는다.
- 할당이 어디서 나오는지는 node에서 `node:inspector`의 `HeapProfiler.startSampling`으로 호출 지점별로
  나눠 본다. V8이 함수를 인라인하면 호출 경계가 지워져 여러 함수의 할당이 한 줄로 합쳐지므로, 출처를
  나눌 때만 `--no-turbo-inlining`으로 끈다. 인라인을 끄면 할당 자체가 달라질 수 있어(반복자 객체가
  생기는 것 등) 양은 인라인을 켠 측정으로 본다.

## 8. 남은 것

- **모든 행의 값이 바뀌는 갱신이 처음부터 세기보다 약간 느리다**(환율 변경). 식 계산 자체는 더
  빠른데, 프로파일에서 차이가 텍스트 반영과 `reevalExpr` 호출 쪽에서 난다. 원인은 모른다.
  `runExpr`의 호출마다 할당은 원인이 아니었다(4절 - 없앴지만 클릭 시간이 그대로).
