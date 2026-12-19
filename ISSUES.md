# Issues

알려진 문제를 추적한다. 증상/재현만 적고 해결책은 정해지면 채운다(방법 미정이면 비워 둔다).

"해결됨"에는 증상이 있던 문제를 고친 것(버그 수정 등)만 남긴다. 미뤄 둔 구현이 개발되어 풀린
항목은 지우고, 완료는 ROADMAP.md에 기록한다.

## 해결됨

- **해체한 인스턴스를 호출자가 쥐고 있으면 인스턴스당 약 5.2KB가 남았다(ea2c991에서 측정)** - `destroy`는 vm을 가리키는 클로저를
  끊지만, 인스턴스 객체가 직접 가리키는 그릇은 비우기만 하고 놓지 않는다. 남는 것은 `regionPool`, `branchPool`,
  `scopeParentPool`, `exprInstances`(각 약 230~290B), `exprGraph`(약 1000B), `snapshot` 클로저(약 170B, `store`와
  `arrayPool`을 가리킨다)다. 그릇이 비어도 큰 것은 클래스 필드에 화살표 함수를 넣어 객체마다 함수가 따로 생기기
  때문이다. 그릇을 모두 끊으면 799B가 남는다. 재현: `destroy-memory.test.ts`의 "destroy한 인스턴스를 쥐고 있어도
  VM을 붙들지 않는다"(todo)가 해체한 `event_toggle` 인스턴스 1000개를 쥐고 인스턴스당 힙을 잰다.

  **해결:** `destroy`가 인스턴스의 풀, `store`, `runtimeGraph`, `snapshot` 필드를 `null`로 바꿔 놓는다. 타입은
  그대로라 해체한 인스턴스에서 읽으면 `null`이다. 재현 테스트의 todo를 뗐다(6b891b1).

- **본문이 떨어지는 flush에서 떠나는 본문(`@if` 본문, 개수 `@for`의 행)의 식을 한 번 셌다** - store의 통지 전
  단계가 아직 붙어 있는 본문의 식 인스턴스를 다시 센 뒤에, 통지 구독이 본문을 뗐기 때문이다. 화면은 맞게 본문이
  떨어지지만 그 식이 throw한 에러가 `set`을 부른 쪽(핸들러면 dispatch)으로 올라갔다.
  - `@if (i < n) { p() { ${rows[i].x} } }`에서 rows 길이와 n이 3이고 i가 2일 때 i를 3으로 바꾸면
    `RangeError`(`index 3 out of range (length 3)`)였다.
  - `@for (k of n) { p() { ${rows[k].x} } }`에서 rows 길이와 n이 3일 때, 핸들러 하나가 `removeAt(rows, 2)`와
    n = 2를 함께 하면(순서 무관) `RangeError`(`index 2 out of range (length 2)`)였다.

  **해결:** 가지가 식 인스턴스를 실을 때 vm이 간선을 건다. `@if` 가지는 조건 식 인스턴스에서 label then/else,
  개수 `@for`의 행 k는 행 수 식 인스턴스에서 label k, 배열 `@for`의 행은 부모 가지의 간선을 물려받는다
  (`core/web/expr-graph.ts`, `region.ts`의 `TBranch.edgeStartNode`). 통지 전 단계의 pull은 시작점의 새 값이
  label과 맞지 않으면 끝점을 평가하지 않는다. 조건이 leaf 하나인 `@if`와 숫자 prop `@for`는 본문에 식
  인스턴스가 생길 때 컴파일러가 `IF_EXPR`/`FOR_COUNT_EXPR`로 내 시작점이 될 식 인스턴스를 둔다(BYTECODE.md
  5.2절). 재현은 `flush-leaving-body.test.ts`가 본다.

- **같은 칸을 여러 번 쓰거나 한 행의 여러 칸을 바꾸면 칸마다 통지가 나가 중간 값이 DOM에 쓰였다** -
  핸들러 하나가 같은 칸을 여러 번 `set`하거나 `setArray`로 한 행의 여러 칸을 바꾸면 `leaf-store.ts`의
  `set`이 칸마다 구독자를 바로 불러, 식이 아직 안 바뀐 칸과 섞인 값을 계산해 DOM에 썼다. bench-expr
  1000행의 DOM 변경 기록으로 재현했다 - 환율 연속 3회 변경(같은 칸 세 번) 3003회, 전체 행 일괄 갱신(칸
  4개를 바꾸는 `setArray`) 약 8946회. **해결:** `store.batch(fn)`이 batch 안의 통지를 칸별로 모았다가
  가장 바깥 batch가 끝날 때 칸마다 한 번 보내고, `dispatch`가 핸들러 호출을 `batch`로 감싼다. 같은
  측정이 각각 1001회, 3006회(행당 3회로 실제로 바뀌는 칸의 최소치)로 줄었다(LEAF-STORE-LAYOUT.md 4절).
  범위 밖 인덱스 에러가 올라오는 시점이 핸들러 끝으로 바뀐다(EXPR-EVAL.md 5절).

- **서로 다른 하위 식을 읽는 칸이 한 핸들러에서 함께 바뀌면 식이 섞인 중간 값을 DOM에 썼다** - 식 인스턴스의
  구독 함수는 하나라 읽는 칸마다 불리고, 불릴 때 바뀐 칸 하나의 건너뛸 표로 부분 재평가했다. 그 칸을
  읽지 않는 하위 식은 cache의 옛 값을 써서, `(a + b) * (c - d)`에서 a와 c가 한 핸들러에서 함께 바뀌면
  새 a와 옛 c가 섞인 값이 DOM에 쓰이고 c의 통지가 다시 썼다. bench-expr "환율+세율 동시 변경"(금액 식에서
  `tax`와 `rate`가 서로 다른 하위 식)이 재현이었고, 10000행에서 환율 변경 한 번의 약 2배(headless DOM 반영
  14.1 ms 대 7.3 ms)였다. **해결:** store가 구독 함수에 셋째 인자로 그 비우기에서 바뀐 칸 전체
  (`flushLeaves`)를 넘기고(LEAF-STORE-LAYOUT.md 4절), 식은 첫 호출에서 읽는 칸 중 바뀐 변수들을 하나도 품지
  않은 부분식만 건너뛰며 한꺼번에 센다. 같은 비우기의 나머지 호출은 건너뛴다. 바뀐 변수 조합마다 건너뛸
  표를 식 정의에 한 번 만들어 모든 행이 공유한다(EXPR-EVAL.md 4절). 같은 측정이 9.5 ms 안팎으로 줄었다
  (10000행, headless). 한 핸들러에서 a와 c를 바꿔 DOM 쓰기가 한 번인 것은 `expr-partial-reeval.test.ts`가 본다.

- **같은 배열을 두 `@for`가 순회하면 중간 제거가 한쪽에서 어긋났다** - 배열 하나를 두 곳에서
  순회하면(`for_shared_array.fixture.qubc`) `removeAt(0)` 후 두 목록에서 사라진 요소가 달랐다.
  개수는 양쪽 다 줄지만 한쪽은 지운 요소가, 다른 쪽은 마지막 요소가 빠졌다(`t0,t1,t2` -> 한쪽
  `t1,t2` / 다른 쪽 `t0,t1`). `TArrayInfo.forRegionIndex`가 region을 하나만 들어 `reactiveArrayFor`가
  순회할 때마다 덮어썼고, 등록된 그 하나만 `removeBranchAt`으로 지정 회차를 뗐다. 나머지 `@for`는
  길이 칸(`sizeLeafIndex`) 구독의 `truncateFor`가 꼬리를 떼 개수만 우연히 맞았다. **해결:**
  `forRegionIndices` 배열로 순회하는 `@for`를 전부 들고 `removeAt`/`setArrayInto`가 각각에 건다.
  인덱스 칸(`indexLeafIndices`)은 배열이 그대로 소유한다 - 자리 번호라 `@for`가 여럿이어도 값이
  같고, 회차들이 같은 칸을 함께 구독해 뒤 당김이 양쪽에 반영된다.

- **주석 문법 없음** - 렉서가 `/`를 self-close 토큰으로만 보고 주석을 건너뛰지 않아 `.qubc`
  소스에 설명을 달 수 없었다(비ASCII를 쓰면 `unexpected character`로 터졌다). **해결:** `//`와
  `/* */`를 렉서가 건너뛴다(SYNTAX #1.1). 주석은 앞 공백 여부를 그대로 통과시킨다 - 공백을
  세우면 `img(class="x"/**//)`처럼 붙여 쓴 주석이 `/` 앞 공백을 대신해 self-close 검증이 뚫린다.

- **루트 store에서 배열 요소 경로로 못 내려감** - `store.items[2].title` 같은 접근이 안 됐다
  (`leafTree`가 배열을 칸 leafIndex 하나로 두고 멈췄다). **해결:** 배열 칸도 노드로 낸다
  (`arrayNode`). 요소 주소는 컴파일타임 offset이 아니라 `elemStartLeafIndices`가 들고
  push/removeAt으로 계속 바뀌므로, 요소 노드를 미리 펴지 않고 **인덱스로 접근하는 그 순간에** 만든다
  (Proxy). 노드가 `NODE_BASE`에 배열 칸 leafIndex를 실어 push/removeAt/setArray가 거기서 요소
  목록에 닿는다. 타입은 `TLeafIndex<T[]>`에서 `TLeafArray<T>`로 갈리고, 요소가 객체면 객체 노드,
  스칼라면 leaf로 파생된다. `length`도 지금 개수를 준다.

- **라이브 NodeList 순회로 노드 누락 (@for 다중 노드에서 발각)** - runtime-interpreter.ts가 fragment의
  자식을 부모에 붙일 때 `for (const node of fragment.childNodes) parent.appendChild(node)`로
  돌았다. `childNodes`는 라이브라 `appendChild`가 노드를 fragment에서 떼어낼 때마다 컬렉션이
  줄어 인덱스가 밀리고, 매 순회 한 노드씩 건너뛴다. 단일 노드 컴포넌트에선 안 드러났고, `@for`가
  여러 노드를 조립하면서 발각됐다. 중첩마다 누락이 곱해져 10x100x100=10만이 6250으로, 발화
  인덱스도 `$2`가 건너뛴 값으로 나왔다. (재현: `components/forstress.qubc` 또는 RENDER로
  진입한 자식의 최상위 `@for`가 여러 카드를 낼 때.) **해결:** 두 조립 지점(RENDER 자식 붙이기,
  `@for` 회차 붙이기)을 `while (fragment.firstChild) parent.appendChild(fragment.firstChild)`
  스냅샷 순회로 바꿨다. 다른 `childNodes` 사용처는 이미 `Array.from`으로 스냅샷을 떠 안전했다.

- **void 요소 구분 없음** - `input`/`img` 등 void 요소도 자식/닫는 태그를 갖는 일반 요소처럼
  렌더됐다(`input(@input:EDIT) { ${value} }` -> `<input>A</input>`). **해결:** self-close 문법
  (`tag(attrs /)`, SYNTAX #3.1.1)을 구현하고 void 집합을 컴파일러가 알게 했다. void 요소는
  self-close 필수 - 자식 블록/무슨 자식이든 컴파일 에러. 자식 없는 요소/컴포넌트는 모두
  self-close로만 쓴다(빈 블록 `{}` 금지, 처음엔 엄격하게 - DESIGN #4.5). 자식 없는 요소는
  `ELEM_OPEN..ELEM_CLOSE_OPEN..ELEM_END`로 그대로 나가 새 opcode 없이 `<input>`(내용 없음)으로
  렌더된다.

- **핸들러가 set/get할 수 있는 prop이 이벤트 payload에 선언한 것뿐** - 핸들러의 `props`를 런타임이
  이벤트 payload 필드로만 채워, payload에 없는 prop은 핸들러에서 못 바꿨다(d.ts는 전체 prop을
  타이핑해 TS는 통과하고 런타임에서만 조용히 깨졌다). 엮인 결정은 prop 이름을 런타임에 어떻게
  공급하느냐였다. **해결:** 이름을 런타임으로 넘기지 않는 쪽으로 갔다 - 모든 comp props 타입을
  Object로 intern해(`def.props_type_ref`) 발화 comp의 전체 props를 leafIndex 중첩 객체로 주고,
  루트 절대 경로는 `store`로 함께 노출한다(같은 메커니즘). 이름은 컴파일타임에 소진되고 런타임은
  leafIndex만 본다. 리터럴(CONST) 접근은 set 대상이 없어 Proxy가 throw.

- **pathCache 문자열 키 메모리** - leaf-store가 경로 문자열을 키로 leafIndex를 lazy 발급해
  (`Map<path-string, leafIndex>`), 배열 요소마다 경로 문자열이 영구 누적됐다. 실측으로 캐시 자체는
  작았고(경로당 ~47B, 같은 규모의 DOM이 ~100배) 진짜 걸림돌은 **회수 없음**이었다 - 발급이 증가만
  해서 지나간 경로가 안 지워졌다. **해결:** 경로 기반 해소가 사라져 캐시가 없어졌고(leafIndex는
  컴파일타임 슬롯과 `alloc`으로 직접 받는다), 누적도 배열 항목 제거 시 크기별 free list로 회수하게
  됐다.

- **DOM 입력값을 핸들러가 못 읽음** - `@input:EDIT`으로 이벤트는 걸리는데 그 요소의 현재 값
  (React의 `e.target.value`)에 도달할 길이 없었다. payload 식은 props 변수/리터럴만 참조해
  (SYNTAX.md #2.4) 선언 시점 store 값에 묶이고, 타이핑한 값은 어디에도 안 실렸다. **해결:**
  payload 문법을 늘리지 않고 핸들러 ctx에 발화한 DOM `Event`를 그대로 넘긴다(`ctx.event`,
  vm.ts dispatch). 값은 `event.target.value`로 읽고, 필요하면 `set`으로 store에 되먹여
  형제 보간을 갱신한다 - 입력 요소 자신은 재대입하지 않는 **uncontrolled** 방식이다(DOM이 표시값의
  주인, store는 되먹인 값만 가짐). payload는 여전히 store 값이라 타이핑 값과 다르고, 그 구분까지
  테스트가 못박는다(`core/web/event-dom-types.test.ts`).

- **codegen 진단이 엔트리 파일 기준으로 위치를 셈** - `use`한 파일에서 난 codegen 에러가 엔트리
  파일의 엉뚱한 줄을 짚었다(`board.qubc`를 컴파일하면 `column.qubc`의 에러가 `board.qubc`에 있는
  것처럼). `CodegenError`가 `range`(바이트 오프셋)만 들고 출처 파일을 몰라, 그 오프셋을 엔트리
  소스에 대고 셌다. codegen 단계 에러 전부가 해당. **해결:** lex/parse가 쓰던 `Sourced<E>`를
  codegen에도 적용 - `FlatComp`가 출처를 들고 `generate`의 컴포넌트 루프에서 에러에 붙인다.

- **핸들러 타입 공급이 d.ts 파일 방식 (LSP 아님)** - 확장이 `.qubc`를 컴파일해 짝
  `x.qubc.d.ts`(`Handlers` 인터페이스)를 디스크에 쓰고, handlers.ts가 `import type { Handlers }
  from './x.qubc'`로 받아 키/payload/context를 타입으로 강제했다. 한계: (1) import 한 줄이
  필요하다 - `.ts`<->`.d.ts` 같은 basename 자동 짝은 TS가 안 묶고(실험으로 확인), Svelte식
  "옆에 두면 자동"은 비-TS 소스(`.svelte`) 모듈 해석이라 우리 `.ts` 핸들러엔 안 통한다.
  (2) d.ts가 디스크 부산물이다(gitignore). (3) 생성이 handlers.ts 열림/`.qubc` 저장 시 매번 풀
  컴파일이다. **해결:** TS Language Service plugin으로 갔다(`editors/ts-plugin`). 짝 `.qubc`를
  컴파일한 d.ts를 handlers.ts 스냅샷 **앞에** 한 줄로 얹고 `export const handlers`에 타입을
  표기한다 - tsserver만 그 스냅샷을 보고 디스크와 화면은 원본 그대로다. 이름 `handlers`가 규약이
  됐고(`export default` 폐기), 세 한계가 모두 사라졌다.

- **핸들러 타입이 에디터 안에서만 붙었다** - 위 plugin 방식의 맞바꿈이었다. 주입이 tsserver
  안에서만 일어나므로 `tsc`나 CI에서는 handlers.ts가 타입 없이 남았고, 그래서 그 파일은 타입을
  **손으로 적어** 쓰고 있었다 - 주입된 것과 어긋나 편집기에서는 오히려 오류가 났다(출처가 둘).
  **해결:** `editors/ts-plugin/typecheck-handlers.ts`. `tsc` 대신 LanguageService를 세우고 plugin을
  올려, 편집기가 보는 것과 같은 주입본에 진단을 묻는다(`typecheck` 스크립트가 돌린다).
  tsconfig의 `plugins`는 language service 전용이라 `tsc`로는 안 되는 것을 확인했다. 손으로 적던
  타입은 없앴다 - `handlers` 리터럴이 주입된 표기를 문맥으로 받아 키마다 ctx가 추론된다.

- **`@for` 회차 안의 `@with` 컨텍스트가 회차를 넣고 빼도 남아 쌓였다** - `ENTER_CONTEXT`마다 필드를 leafIndex로
  풀어 `createdContexts`에 append하고 `EXIT_CONTEXT`는 활성 스택에서만 뺐다. 회차가 사라져도 항목이 남아,
  자식 컴포넌트가 `@with`를 여는 `@for`에서 회차를 넣고 빼면 힙이 계속 늘었다. **해결:** `createdContexts`를
  없앴다. 활성 컨텍스트는 정의와 스코프만 들고(`TActiveContext`), 필드는 `contextFieldsOf`가 처음 바인딩할
  때 푼다. 발화는 바인딩이 복사해 둔 필드만 읽으므로 따로 회수할 것이 없고, 항목은 걸음 스택과 바인딩,
  지연 실행 사본만 붙들어 GC가 거둔다(`churn-memory.test.ts`).

## 미해결

- **공유 식이 없는 행은 식 인스턴스 풀 도입 뒤 main보다 메모리를 더 쓰고 mount가 느리다** - bench-expr
  1000행에서 공유 식이 없는 orders는 heap과 mount가, orders-deep은 heap과 "환율+세율 동시 변경" 클릭이
  main(ef53364)보다 크다. 행마다 공유 식이 든 orders-shared는 mount, heap, 클릭 모두 main보다 작다.
  재현: `BENCH_N=1000 ./bench-expr-quick.sh ef53364`와 `BENCH_N=1000 ./bench-expr-quick.sh <expr-layer 머지 커밋>`을
  이어서 재고 `bench-compare.mjs`로 비교한다.

- **확장이 클린 클론에서 `npm install`부터 못 한다** - `editors/vscode`의 `dependencies`에
  `"quble-ts-plugin": "0.0.1"`이 있는데 레지스트리에 없는 이름이라 404다. 실물은 `npm run
  build`가 `node_modules/quble-ts-plugin`에 직접 놓으므로, build를 먼저 돌리면 install이 된다
  (README도 그 순서). install보다 build가 앞서는 뒤집힌 구조다. 세 요구가 서로 물려 있다:
  (1) `dependencies`에 이름이 있어야 VSCode가 tsserver의 `pluginProbeLocations`에 확장 경로를
  넣는다(없으면 조용히 실패), (2) `npm install`이 그 spec으로 뭔가 설치할 수 있어야 한다
  (`file:../ts-plugin`이면 된다), (3) vsce 포장 시점에는 **실물**이어야 한다 - 링크면
  `npm list`가 링크 너머 devDependencies를 훑다 실패한다(ts-plugin의 `@types/node`가 루트와
  버전이 달라 hoist되지 않고 자기 밑에 남는 것이 방아쇠). `file:`은 (2)를 만족하고 (3)에서
  걸리며, `0.0.1`은 그 반대다.
  시도해 본 것(2026-08-07, 전부 막힘): `--no-dependencies`는 node_modules를 통째로 빼고
  `.vscodeignore` negated glob으로도 안 되살아난다. 워크스페이스 멤버로 넣으면 vsce가
  워크스페이스 루트를 패키지 루트로 봐서 레포 전체(7만여 파일)를 담으려 든다. 플러그인을
  node_modules 밖에 두는 것도 안 된다 - tsserver가 node_modules 체인으로만 찾는다.

- **props가 전부 필수** - 자식이 선언한 prop을 하나라도 안 넘기면 `MissingArg`다(슬롯은 안
  채워도 된다 - SYNTAX #3.3). 기본값이 있거나 없으면 안 그리는 prop을 표현할 방법이 없어
  호출부가 매번 다 넘겨야 한다. 선택적 prop을 들이려면 문법(`tone?: string`), 타입 표기,
  안 넘어온 값의 런타임 표현, d.ts 매핑이 함께 정해져야 한다.

- **안 쓰는 `use`가 트리셰이킹 안 됨** - `use`로 import했지만 template에서 합성(RENDER)하지
  않는 컴포넌트가 qubb에 def로 포함된다. 컴파일러가 도달성 분석 없이 use된 컴포넌트를 전부
  방출한다. (재현: 아무 `.qubc`에서 합성 호출만 지우고 `use` 줄은 남긴 뒤 컴파일하면 그 이름이
  qubb에 그대로 있다.)

- **버블 차단 끄는 옵션 미정** - 위임 리스너는 `stopPropagation`을 디폴트로 호출해 버블을
  끊는다(vm.ts). 끄거나 캡처 단계로 거는 옵션(modifier 등)은 실수요가 안 잡혀 보류 -
  필요가 구체화되면 그 모양에 맞춰 설계한다.

- **같은 컨텍스트명 중첩** - 방향성: 맥락(컨텍스트)이라는 정보는 그 성격상 같은 이름이 중복으로
  쌓이지 않는 게 맞다. `@with Area`가 합성 경계를 넘어 중첩되면(`Outer`의 `@with Area` 안에 합성된
  `Inner`가 또 `@with Area`) 활성 스택에 같은 이름이 쌓인다. **지금 처리:** `context.Area`는 가장
  안쪽 것으로 통째 덮어쓰고(필드 머지/바깥 보존 안 함), 런타임이 push 시 같은 이름을 발견하면
  console.warn으로 알린다. 컴파일타임 금지는 불가 - 독립 컴파일/머지하면 합성 경계 너머 중첩을
  codegen이 못 본다. 더 나은 방법(안정적 식별/중복 방지 메커니즘)은 나중에 고민한다.

- **지연 로드(lazy load) 미구현** - 지연 build는 하지만(비활성 `@if` 가지는 켜질 때 해석),
  그 가지의 자식 def는 이미 qubb에 통째로 들어있다. "가지 켜질 때 그 코드를 그제서야 받는" 진짜
  지연 로드가 없다. 걸림돌: 떼어낸 조각이 전역 인덱스(상수풀/def ID/resId/leafIndex)를 어떻게
  물려받나 - "한 모듈 = 하나의 전역 인덱스 공간" 전제를 조각화가 깬다. 포맷 전반에 걸친 문제.
  해법 방향: C의 `.o`/동적 링킹처럼 조각은 절대 인덱스 대신 심볼+재배치 표식을 남기고, 로드
  시점에 간접 테이블(import table)로 해소 - 인덱스별 문제를 한 메커니즘으로 통일.

- **playground manifest 중복 로드** - 진입 페이지가 초기 data를 만들려고 manifest를 읽고
  `mount`가 같은 것을 또 읽는다.

- **playground가 `quble-web`을 선언 안 함** - `../web/runtime.ts`를 상대경로로 쓰면서
  `dependencies`에 없다.

- **wasm 크기 - dts를 feature로 가를지 미정** - `qb_handlers_dts`가 wasm을 42KB 늘렸는데
  playground는 d.ts를 안 쓴다.

- **browser.ts의 wasm URL 기본값 미정** - `node.ts`와 달리 URL을 항상 받아야 한다.
  `new URL(..., import.meta.url)`이 esbuild에서 안 된다.

- **quble-dts 바이너리를 지울지 미정** - 확장이 wasm으로 옮기면서 레포 안에서 부르는 곳이 없다.

- **`compile_src`/`compile_file`의 접미사 미정** - dts 쪽은 `_from_path`로 바꿨는데 컴파일 쪽은
  그대로다.

- **재귀 컴포넌트의 이벤트 이름을 어떻게 만들지 미정** - 컴포넌트가 자기 자신을 (다른 컴포넌트를
  거쳐서라도) 합성하면 fullname이 경로를 누적하므로 깊이마다 새 이름이 생겨 이름이 끝없이 늘어난다.

- **HTML 중첩 검사가 놓치는 구조 변경** - `nesting.rs`는 SYNTAX.md 3.1.2의 규칙만 본다. `li` 안의 `li`,
  `dt`/`dd`끼리 겹침, `h1`~`h6` 안의 `h1`~`h6`처럼 파서가 형제로 바꾸는 중첩은 통과해 resume이 실패한다.
  호출한 컴포넌트가 다시 슬롯에 넘기는 내용도 바깥 조상과는 비교하지 않는다.

- **표현식을 세다 throw한 뒤 입력을 되돌려도 화면이 고쳐지지 않는 경우가 있다** - 삼항에서 확인했다(`&&`/`||`는
  오른쪽이 식이면 삼항으로 나가므로 같다). throw한 뒤 표현식 평가가 어떤 상태로 남아야 하는지 정해져 있지 않다.
  아래는 모두 `rows`가 `[{ x: 1 }, { x: 5 }, { x: 3 }]`(길이 3)이고 화면에 `${ok && rows[cursor].x > 0}`을 그리는
  컴포넌트다. `ok`와 `cursor`는 핸들러가 바꾸는 props다.

  재현 1 - `ok`가 false, `cursor`가 5인 상태로 시작한다. 화면은 false다(`ok`가 false라 `rows[5]`를 읽지 않는다).
  1. `ok`를 true로 바꾼다. `rows[5]`를 읽어 `RangeError`(`index 5 out of range (length 3)`)가 나고, 화면은 false
     그대로다.
  2. `cursor`를 0으로 바꾼다. `rows[0].x`가 1이라 화면이 true가 되어야 하는데 false 그대로다.

  재현 2 - `ok`가 true, `cursor`가 1인 상태로 시작한다. 화면은 true다(`rows[1].x`가 5).
  1. `ok`를 false로 바꾼다. 화면은 false다.
  2. `cursor`를 5로 바꾼다. `ok`가 false라 `rows[5]`를 읽지 않아 에러 없이 화면은 false 그대로다.
  3. `ok`를 true로 바꾼다. `rows[5]`를 읽어 `RangeError`가 나고, 화면은 false 그대로다.
  4. `cursor`를 0으로 바꾼다. 화면이 true가 되어야 하는데 false 그대로다.

  두 재현 모두 `ok`를 한 번 더 뒤집으면 맞는 값이 된다. `ok`가 true인 채로 `cursor`만 범위 밖으로 갔다 돌아오는 경우는
  돌아온다. `&&`가 식 하나로 나가던 때(오른쪽을 삼항으로 내리기 전)는 재현 1의 2단계에서 화면이 true가 됐다.

- **`@if` 안의 `@slot()`에 슬롯 콘텐츠가 들어가지 않는다** - 자식 컴포넌트가 `@if` 가지 안에서 `@slot()`을 쓰면,
  조건이 처음부터 참이어도, 껐다 켜도 그 자리가 빈다. 재현:

  ```
  component P {
    props { hosted: bool, count: number }
    template { div() { Host(open={hosted}) { span(class="c") { ${count} } } } }
  }
  component Host {
    props { open: bool }
    template { div(class="host") { @if (open) { @slot() } } }
  }
  ```

  `{ hosted: true, count: 3 }`로 그리면 `<div class="host">` 안에 블록 앵커만 있고 span이 없다. `core/web/vm.ts`의
  `openIfBlock`이 가지를 해석할 때(`buildThen`, `buildElse`) `interpret`에 슬롯 콘텐츠를 넘기지 않아, 가지 안의
  `FILL_SLOT_PLACEHOLDER`가 빈 목록을 본다. `@for` 회차를 해석하는 `buildIteration`도 넘기지 않아 `@for` 안의
  `@slot()`도 같을 것으로 보이나 재현하지 않았다.
