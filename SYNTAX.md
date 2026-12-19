# Quble 문법 레퍼런스 (v0)

DESIGN.md에 흩어진 문법을 한곳에 정리한다. 이 문서는 **표층 문법(surface syntax)**만
다룬다. 실행 위치/타입/반응성 같은 의미론은 DESIGN.md와 process.md를 따른다.

> 표기: `EXPR`=표현식 슬롯, `IDENT`=식별자, `...`=반복, `[ ]`=선택적.

---

## 1. 파일 구조

```
use Button from "./Button"          // 다른 컴포넌트 import (여러 개: use A, B from "...")
use lazy Chart from "./Chart"       // 렌더링할 때 코드를 받는 컴포넌트 import
use "./Card.module.css"             // 에셋 - 이름 없이 경로만

component IDENT {
  props    { ... }   // 선택
  derived  { ... }   // 선택
  contexts { ... }   // 선택
  events   { ... }   // 선택
  template { ... }   // 필수
}
```

한 파일에 `use ...`들과 컴포넌트 선언(들). 블록 순서는 위 관례를 따른다.

`use lazy`로 가져온 컴포넌트는 그 파일의 모든 사용 자리에서 동적 로드된다 - 코드가 별도 청크로 빠지고
클라이언트가 그 자리를 처음 그릴 때 받는다. 사용 자리마다 고르지 않는다.

- `lazy`는 `use` 바로 뒤에서만 키워드다. 다른 자리(`props { lazy: string }`)에서는 이름이다.
- 컴포넌트 import에만 붙는다. 에셋(`use lazy "./x.css"`)에 붙이면 컴파일 에러다.
- 같은 컴포넌트를 다른 곳에서 일반 `use`로도 가져와 lazy를 거치지 않고 그리면 메인에 들어가고, lazy 표시는
  효과가 없다.

청크를 나누는 규칙과 런타임 동작은 core/BYTECODE.md #4.1.

### 1.1 주석

`// 줄 끝까지`와 `/* 여러 줄 */`. 어디든 올 수 있고 토큰을 내지 않는다. 블록 주석은 중첩을 세지
않고 첫 `*/`에서 닫으며, 안 닫으면 컴파일 에러다.

주석은 **앞뒤 공백에 투명하다** - 공백을 만들지도, 지우지도 않는다. `/` 앞 공백 강제(#3.1.1)가
주석 때문에 느슨해지지 않는다는 뜻이다:

```
img(class="x" /* 설명 *//)   // OK - 주석 앞에 공백이 있다
img(class="x"/* 설명 *//)    // 에러 - 공백이 없고, 주석이 그 자리를 대신하지 않는다
```

---

## 2. 선언 블록

### 2.1 `props`

```
props {
  title: string,
  completed: bool,
  priority: number,
  tags: string[],
  assignee: { name: string, id: number }
}
```

쉼표로 구분된 `이름: 타입` 목록. 타입은 **필수**(표기 강제). 구분자 쉼표는 필드 사이에
**필수**이나 마지막 필드 뒤는 생략 가능하고 trailing 쉼표도 허용한다(TS 규칙). 객체 타입의
필드도 같다.

타입은 quble이 온전히 소유하는 재귀 문법이다:

```
Type   = Prim | Array | Object | Ref | Util
Prim   = "bool" | "number" | "string"
Array  = Type "[]"                              // string[], number[][]
Object = "{" (이름 ":" Type ("," 이름 ":" Type)* ","?)? "}"
Ref    = 컴포넌트이름                            // 그 컴포넌트의 props를 객체로 참조
Util   = ("Omit" | "Pick") "<" Type "," 키 ("|" 키)* ">"   // 키는 '작은따옴표'
```

원시 3종(`bool`/`number`/`string`)이 잎이고, 배열/객체로 재귀 조합한다. d.ts가 TS
타입으로 매핑한다(`bool`->`boolean`, `T[]`->`T[]`, 객체->`{...}`).

**명명 타입 참조(Ref)** - 다른 컴포넌트 이름을 타입으로 쓰면 그 컴포넌트의 props를
객체로 참조한다(`sec: Section`). 순환 참조는 컴파일 에러.

**유틸 타입(Omit/Pick)** - 안쪽 타입(객체로 환원되는 것)의 필드를 키로 가감한다.
`Omit<Section, 'title'>`은 Section props에서 `title`을 뺀 것, `Pick<Section, 'title' | 'on'>`은
나열한 키만 고른 것(유니온 키). 키는 **작은따옴표**로 쓴다(값 리터럴과 자리가 다르다).
나열한 키가 안쪽에 없으면 컴파일 에러.

### 2.2 `derived`

```
props {
  title: string,
  completed: bool,
  priority: number
}
derived {
  urgent = priority > 3 && !completed,
  badge = urgent ? "urgent" : "normal"
}
template {
  span { ${badge} }
}
```

식에 이름을 붙이는 블록이다. `이름 = 표현식` 목록이고 구분자 쉼표는 항목 사이에 **필수**, 마지막 항목
뒤는 생략하거나 trailing 쉼표를 둔다(#2.1과 같은 규칙). 타입은 적지 않으며 표현식(#5.2)의 타입 검사
결과로 정해진다.

- 본문에서 props와 다른 derived를 읽는다. 선언 순서는 상관없다. 회차변수(`@for`)는 읽을 수 없다.
- derived끼리 서로를 읽는 순환 참조, props와 같은 이름은 컴파일 에러.
- template 보간, `contexts` 값, `events` 페이로드 값에서 props처럼 읽는다. 읽기 전용이라 핸들러가 쓸 수 없다.
- 의미는 사용처에 정의한 식을 그대로 쓴 것과 같다. 이름만 붙을 뿐 계산이나 구독이 따로 생기지 않는다.

### 2.3 `contexts`

```
contexts {
  ActionArea  { section: "actions", tracking: "todo_action", userId: assignee }
  ContentArea { section: "content", priority: priority, completed: completed }
  MetaArea    { section: "meta", dueDate: dueDate }
}
```

`ContextName { key: EXPR, ... }`. 각 컨텍스트는 자기 이름공간을 가진다. 값에는 리터럴과
props 참조(`assignee`, `priority`)가 오며, **객체 prop을 통째로** 넘길 수도 있다(events
페이로드와 같음 - `PlanContext { plan, general }`의 `general`이 객체면 핸들러가
`context.PlanContext.general`을 중첩 객체로 받는다). `@with`로 활성화된다. 필드 사이 쉼표는
**필수**이고 마지막 필드 뒤는 생략하거나 trailing 쉼표를 둔다.

### 2.4 `events`

```
events {
  TOGGLE({ id, completed: !completed, timestamp: Date.now() })
  EDIT({ id, title })
  DELETE({ id, title, confirmRequired: true })
  TAG_CLICK({ tagName, todoId: id })
}
```

`EVENT_NAME({ 페이로드 스키마 })`. 페이로드는 객체 리터럴 형태:
- 단축 `id` (= `id: id`)
- `key: EXPR` (`completed: !completed`, `timestamp: Date.now()`)
- 리터럴 `confirmRequired: true`

필드 사이 쉼표는 **필수**이고 마지막 필드 뒤는 생략하거나 trailing 쉼표를 둔다.

페이로드 값은 **스칼라뿐 아니라 객체 prop을 통째로** 넘길 수 있다 - `SAVE({ heading, general })`에서
`general`이 객체 prop(`{ open, a, b }`)이면 핸들러는 `data.general`을 그 중첩 객체로 받는다. 값 자리에
객체가 오면 핸들러에 조립된 객체가, 스칼라면 스칼라가 간다.

이벤트명은 대문자 스네이크 관례. `@click:TOGGLE`이 이 `TOGGLE`을 참조한다.

> 의미론 주의: events 페이로드 값은 **이벤트 발생(클라이언트) 시점에 읽는다**. template
> 보간과 실행 위치가 다르다.

---

## 3. template - 요소 문법

### 3.1 요소

```
tag(attr=VALUE ...) { ... children ... }
```

```
div(class="todo-item") { ... }
h3(@click:EDIT) { ${title} }
p() { ${description} }                       // 속성 없으면 빈 ()
```

- 속성은 공백 구분: `Badge(text={tag} variant="outline" @click:TAG_CLICK)`
- 속성 값: 문자열 `"..."` 또는 표현식 `{EXPR}` (#5)
- 클래스 배열: class 속성 값 자리에서만 쓰는 문법이다. 다른 자리의 `[`는 문법 에러다.
  `div(class={["row", row.cls, "danger": sel, "is-open": count > 0]})`
  - `"row"` - 큰따옴표 문자열은 늘 붙는 class.
  - `row.cls` - 따옴표 없는 요소는 string 식이고 그 값이 class가 된다. number, bool은 에러.
  - `"danger": sel` - 큰따옴표 문자열 뒤에 `:`와 bool 식을 두면 조건부 class다. 식이 참일 때만
    붙는다. 리터럴만으로 늘 거짓인 조건(`false`, `1 > 2`)은 에러이고, 늘 참인 조건(`true`,
    `2 > 1`)은 늘 붙는 class와 같다.
  - 요소 사이에 공백 하나를 넣어 잇는다. 빈 값인 요소는 건너뛰어 그 자리에 공백이 생기지 않는다.
    요소 값 안의 공백은 그대로 둔다. 빈 배열은 `class=""`다.
  - 구분자 콤마는 필수다. 마지막 요소 뒤에는 콤마를 둬도 되고 생략해도 된다.

### 3.1.1 self-close (자식 없는 요소)

자식이 없는 요소는 여는 태그 안 끝에 `/`를 두어 self-close로 닫는다. 자식 블록(`{}`)을
쓰지 않는다.

```
img(src="a.png" alt="사진" /)
input(type="text" @input:EDIT /)
br( /)                                      // 속성 없어도 ( /)
hr( /)
```

- **`/` 앞 공백 필수** - 속성 유무와 무관하게 예외 없다(`img(... /)`, `br( /)`). 괄호 안은
  공백 구분이라(`attr @event` 사이 공백처럼) `/`도 한 토큰이라 앞 공백으로 가른다. (처음엔
  엄격하게 강제하고, 필요가 생기면 나중에 완화 - DESIGN #4.5.)
- **축약 없음** - 속성이 없어도 `()`를 생략하지 않는다(`br(/)`가 아니라 `br( /)`).
- `/`는 여는 태그(괄호) 안 마지막 토큰이다. 속성은 `이름=값`/`@event:NAME` 형태라 단독
  `/`와 안 겹쳐 파싱 모호성이 없다.

**자식이 없으면 self-close가 필수** - 요소/컴포넌트 모두. 빈 블록(`div() {}`,
`Comp() {}`)은 **컴파일 에러**다(처음엔 엄격하게, 필요가 생기면 나중에 완화 - DESIGN #4.5).
자식이 있으면 `{}`를 쓴다. **void 요소**(`area base br col embed hr img input link meta source
track wbr`)는 애초에 자식을 못 가지므로 항상 self-close이고, 자식 블록을 쓰면 컴파일
에러(컴파일러가 void 집합을 안다).

### 3.1.2 중첩 제한

HTML 파서가 구조를 바꾸는 중첩은 **컴파일 에러**다. SSR이 낸 HTML을 브라우저가 파싱하면 CSR이 만든
트리와 달라져 resume이 실패하기 때문이다. 호출한 컴포넌트의 최상위 element와 슬롯 내용도 호출 자리의
조상과 비교한다.

- `p`가 열려 있을 때 `div`, `ul`, `table`, `h1`~`h6`처럼 `p`를 닫는 태그(`span` 등을 사이에 둬도 같다.
  `button`, `td`, `th`, `table` 안쪽부터는 새로 센다)
- `a` 안의 `a`, `button` 안의 `button`, `form` 안의 `form`
- `table`의 자식은 `thead`/`tbody`만, `thead`/`tbody`의 자식은 `tr`만, `tr`의 자식은 `td`/`th`만,
  `select`의 자식은 `option`만. 이 요소들 바로 아래의 텍스트와 `${}`도 안 된다.
- `tr`은 `thead`/`tbody` 안에만, `td`/`th`는 `tr` 안에만, `thead`/`tbody`는 `table` 안에만 놓인다.

### 3.1.3 SVG

`svg`와 그 안의 요소를 HTML 요소와 같은 문법으로 쓴다. 쓸 수 있는 태그는 core/BYTECODE.md
"SVG 태그 테이블"이다.

```
svg(viewBox="0 0 24 24") { path(d="M5 12l5 5L20 7" /) }
```

- `svg` 안에 `div` 같은 HTML 태그를 두면 컴파일 에러다.
- `svg` 밖에 `rect`, `path` 같은 SVG 전용 태그를 두면 컴파일 에러다. 루트가 SVG 전용 태그인 컴포넌트는
  정의할 수 있고, 호출한 자리를 비교한다(3.1.2와 같다).
- `a`는 `svg` 안에서는 SVG 요소이고, 컴포넌트 최상위에서는 HTML 요소다.

### 3.2 컴포넌트 합성 / 별칭

```
Component( /)                // 별칭 없음 -> 타입명이 경로 마디
Alias: Component( /)         // 별칭 바인딩 -> Alias가 경로 마디

CompleteButton: Button(text="완료" variant="primary" @click:TOGGLE /)
TagBadge: Badge(text={tag} variant="outline" @click:TAG_CLICK /)
```

자식(슬롯) 없는 합성은 self-close로 닫는다(#3.1.1). 슬롯을 정의한 컴포넌트는 자식 블록을
가질 수 있다(#3.3):

```
MyTodoCard: Card(title="할일 목록" variant="primary") {
  p(class="description") { "오늘 완료해야 할 작업들" }
  TodoItem(id="1" title="문서 작성" completed={false} /)
}
```

### 3.3 슬롯

**정의**(컴포넌트 안) - `@slot`은 자식 콘텐츠가 들어갈 자리다.

```
@slot()          // 무기명
@slot(Header)    // 기명
```

괄호는 **필수**다. 렉서가 개행을 토큰으로 내지 않아, 괄호가 없으면 `@slot` 다음 줄의 형제
노드를 슬롯 이름으로 먹는지 아닌지 가릴 수 없다.

한 컴포넌트는 **무기명 하나 또는 기명 여럿** 중 하나만 쓴다 - 섞으면 컴파일 에러.
둘을 섞지 않으므로 "이름 없는 노드가 어디로 가는가"라는 암묵 규칙이 없다.
같은 자리를 두 번 선언하는 것(`@slot()` 둘, 같은 이름 둘)도 에러다 - 콘텐츠는 한 덩이라
어느 자리로 갈지 정할 수 없다.

**사용**(합성처) - 정의 쪽이 무기명이냐 기명이냐에 따라 갈린다.

```
// 무기명 - 합성 블록이 통째로 그 자리에 들어간다
MyTodoCard: Card(title="할일 목록") {
  p(class="description") { "오늘 완료해야 할 작업들" }
  TodoItem(id="1" title="문서 작성" /)
}

// 기명 - `이름 << 노드`로 슬롯을 지목한다
MyCard: Card(title="...") {
  Header << h1(class="hd") { ${title} }
  Body   << TodoList( /)
}
```

`<<` 오른쪽은 노드 하나, 또는 블록(`Name << { ... }`)으로 여러 노드.

정의된 슬롯을 **안 채워도 된다**(props와 다르다 - props는 전부 필수). 안 채운 자리는 비어서
렌더된다. 채우는 순서는 무관하다 - `Header << ... Body << ...`와 `Body << ... Header << ...`는
같은 결과다(방출 순서는 정의 쪽 선언 순서로 정규화된다).

슬롯 콘텐츠는 **쓰는 쪽 컨텍스트로 해석된다** - 코드는 합성 블록 안에 있지만 보간
(`${title}`)은 정의한 컴포넌트가 아니라 **쓰는 쪽 props**를 본다. 이벤트 fullname의 경로도
쓰는 쪽 기준이다(콘텐츠를 쓴 자리가 곧 그 노드의 트리 위치 - DESIGN #1.2 path 축).

---

## 4. template - 디렉티브

| 문법 | 의미 |
|---|---|
| `@with Context { ... }` | 블록 내 이벤트에 컨텍스트 메타데이터 주입 |
| `@if (EXPR) { ... }` | 조건부 렌더링 |
| `@if (EXPR) { ... } @else { ... }` | 조건부 + 대체 |
| `@for (IDENT [, IDENT] of EXPR) { ... }` | 반복 렌더링 (EXPR = 정수, 숫자 prop, 또는 배열). 둘째 IDENT = 회차 인덱스변수 |
| `@click:EVENT` | DOM 이벤트 -> 컴포넌트 이벤트 위임 (속성 위치) |
| `${EXPR}` | 표현식 보간 (자식 위치) |

예시:

```
@with ContentArea {
  div(class="todo-content") {
    h3(@click:EDIT) { ${title} }
    @if (description) { p() { ${description} } }
    @if (tags.length > 0) {
      div(class="tags") {
        @for (tag of tags) {
          TagBadge: Badge(text={tag} variant="outline" @click:TAG_CLICK)
        }
      }
    }
  }
}

@with ActionArea {
  @if (completed) {
    UndoButton: Button(text="되돌리기" variant="secondary" @click:TOGGLE)
  } @else {
    CompleteButton: Button(text="완료" variant="primary" @click:TOGGLE)
  }
}
```

`@for`의 선택적 둘째 변수는 **회차 인덱스**다 - `@for (tag, i of tags)`의 `i`는 몸체에서
`${i}`로 쓰거나 그냥 회차 번호로 참조한다. 배열을 중간에서 제거하면 뒤 회차의 인덱스가 당겨져
`${i}` 표시가 자동 갱신된다(요소는 안 움직이고 인덱스만 재정렬 - "값 고정, 위치 이동"). 인덱스변수
없이도(`@for (tag of tags)`) 이벤트 핸들러는 회차 인덱스를 `$0`(중첩이면 안쪽 `$1`)로 늘 받는다
(#6) - 인덱스변수는 그 회차 번호에 몸체용 이름을 붙이는 것뿐이다.

---

## 5. 값 자리 요약

값(EXPR)이 등장하는 위치:

1. `${EXPR}` - template 자식 보간
2. `attr={EXPR}` - 속성 값
3. `prop={EXPR}` - 합성 인자
4. `@if (EXPR)` / `@for (_ of EXPR)` - 디렉티브 조건/이터러블
5. `key: EXPR` - contexts 값, events 페이로드 값

**`=` 뒤는 따옴표 문자열이거나 `{}`다.** 속성 값과 합성 인자가 그렇다 - 맨 리터럴
(`count=42`)은 안 된다. 문자열은 `"a"`, 그 밖의 값은 `{42}`/`{true}`/`{x}`로 쓴다
(`{"a"}`도 같은 값이다 - 리터럴도 식이다).

**텍스트 자리는 `${}`다.** 자식 블록의 `{`와 눈으로 구별된다. `$`와 `{` 사이에 공백은
못 넣는다.

나머지 자리는 표시가 없다. `@if`는 `()`가, `key:`는 `:`가 값 자리를 이미 열어 뒀다.

쓸 수 있는 형태는 **prop 참조(`title`), 경로 접근(`assignee.name`), 연산자가 붙은 식
(`count * 2`)** 이다(#5.2). 식을 쓸 수 있는 자리는 `@if` 조건, 텍스트 보간/속성값, 합성 인자,
payload/context 값이다. 호출은 어느 자리에서도 지원하지 않는다. 텍스트 보간/속성값에는 leaf(원시값)만
올 수 있다 - 객체/배열을 통째로 두면 컴파일 에러다. payload/context 값은 객체/배열도 받는다. 합성
인자는 참조와 경로 접근이면 객체/배열도 받고, 연산자나 인덱스 접근이 낀 식이면 원시값만 받는다.

### 5.1 문자열 리터럴

큰따옴표 문자열은 **한 줄에서 닫는다.** 개행을 만나면 그 자리에서 컴파일 에러다.

```
p() { "한 줄" }                 // O
p() { "여러
       줄" }                    // X - 개행에서 에러
```

여러 줄 문자열은 없다. 필요해지면 전용 리터럴을 넣는다.

작은따옴표는 타입 키(`Omit<T, 'title'>`)에만 쓰는 자리라 같은 제약이 걸린다.

### 5.2 표현식

`@if` 조건, 값 자리(텍스트 보간/속성값), 합성 인자, payload/context 값에서 연산자를 쓴다.

```
@if (count > 0) { ... }
@if (isPaid && !isCancelled) { ... }
@if (tags.length > 0) { ... }
@if (shipped == total) { ... } @else { ... }

p() { ${count * 2} }
p() { ${note.length} }
span(id={count * 10})

Total(total={price * qty} limit={limit} /)   // 식을 합성 인자로 넘긴다
Label(text={ok ? "yes" : "no"} /)
```

**연산자.** 우선순위와 결합은 JS와 같다.

| 갈래 | 연산자 | 피연산자 | 결과 |
| --- | --- | --- | --- |
| 산술 | `+` `-` `*` `/` `%` | number | number |
| 대소 비교 | `<` `<=` `>` `>=` | number | bool |
| 같음 비교 | `==` `!=` | 양쪽이 같은 타입 | bool |
| 논리 | `&&` `\|\|` | bool | bool |
| 단항 | `!` | bool | bool |
| 단항 | `-` | number | number |

괄호로 묶을 수 있다.

**`&&`/`||`는 왼쪽이 결과를 정하면 오른쪽을 읽지 않는다.** 오른쪽의 인덱스가 범위 밖이어도 `RangeError`가 나지 않아
가드로 쓸 수 있다.

```
p() { ${i < rows.length && rows[i].x > 0} }   // i가 rows.length 이상이면 rows[i]를 읽지 않는다
```

**삼항 `c ? a : b`.** 조건은 bool, 두 갈래는 같은 원시 타입(number, string, bool)이고 그 타입이 결과다.
우선순위와 결합은 JS와 같다 - 이항 연산자보다 늦게 묶이고, 이어지는 삼항은 오른쪽으로 묶인다.

```
p() { ${count > 0 ? count : "none"} }   // X - `?:` needs both sides to be the same type, found number and string
p() { ${count ? "some" : "none"} }      // X - `?:` expects bool, found number
p() { ${ok || ready ? "go" : "wait"} }  // 조건은 `ok || ready`
p() { ${a ? "x" : b ? "y" : "z"} }      // `a ? "x" : (b ? "y" : "z")`
```

**피연산자는 참조/경로/리터럴/`.length`/인덱스 접근.** 호출은 없다.

**배열 인덱스 접근 `a[i]`.** 인덱스는 number 식이다. 요소의 필드로 내려가거나 중첩할 수 있다.
결과는 텍스트 보간/속성값에서는 원시 셋이어야 하고, payload/context 값에서는 객체/배열도 된다.

```
p() { ${rows[cursor].title} }
p() { ${rows[cursor + 1].score * 2} }
span(id={columns[lane].cards[seat].title})
@if (rows[cursor].score > 15) { ... }

p() { ${rows[key].title} }   // X - `[]` expects number, found string
p() { ${title[0]} }          // X - `title` is string, not an array
```

인덱스가 배열 길이를 넘는지는 컴파일러가 알 수 없다. 핸들러가 인덱스를 범위 안에 두어야 한다.
요소가 없는 인덱스(범위 밖, 음수, 정수 아님)를 읽으면 런타임에 `RangeError`가 난다.

**`@if` 조건은 bool이어야 한다.** number나 문자열이 참/거짓으로 새지 않는다.

```
@if (count) { ... }        // X - expected bool, found number
@if (count > 0) { ... }    // O
```

**값 자리는 원시 셋(bool/number/string)을 받는다.** 텍스트로도 속성으로도 문자열로 나가고,
객체/배열은 통째로 찍을 수 없어 컴파일 에러다.

```
p() { ${user} }            // X - expected bool/number/string, found object
p() { ${count > 0} }       // O - "true"/"false"로 찍힌다
```

**HTML bool 속성에 bool 값이 오면 false는 속성을 떼고 true는 빈 값으로 붙인다.** bool 속성은 값과
상관없이 붙어 있으면 켜진 것이라 `"false"`로 적으면 켜진다. 대상은 HTML 명세의 bool 속성(`disabled`,
`checked`, `hidden`, `readonly`, `selected` 등 25개, 목록은 `core/web/dom-tables.ts`의 `BOOL_ATTRS`)이다.
그 밖의 속성은 bool도 `"true"`/`"false"` 문자열로 붙는다(`aria-expanded="false"`처럼 문자열이 뜻을 갖는다).

```
button(disabled={busy}) { ... }        // busy가 false면 disabled가 붙지 않는다
button(aria-expanded={open}) { ... }   // open이 false면 aria-expanded="false"
```

**payload/context 값의 식은 발화할 때 평가한다.** 템플릿 식과 달리 값이 바뀌어도 다시 세지
않고, 핸들러가 받는 것은 발화 시점의 값이다. 결과가 객체/배열이면 그 요소를 통째로 넘긴다.

```
events {
  SAVE({ next: count + 1, row: rows[cursor], tags: rows[cursor].tags })
}
contexts { Area { closed: !open } }
```

인덱스가 범위 밖이면 발화할 때 `RangeError`가 나고 핸들러는 호출되지 않는다.

**`+`는 숫자 덧셈만.** 문자열을 잇는 연산은 없다.

**`.length`는 배열과 문자열의 길이.** 같은 이름의 실제 필드가 있으면 그 필드가 먼저다
(`props { user: { length: number } }`면 `user.length`는 그 필드를 읽는다).

**소스 리터럴만으로 된 조건이 안 그려지는 가지를 만들면 컴파일 에러다.** 죽은 코드를 남기지
않는다. 참조가 하나라도 끼면(사용처가 리터럴로 넘긴 prop 포함) 값을 컴파일타임에 모르므로
해당 없다.

```
@if (1 > 0) { A }                  // O - 조건이 사라지고 A만 남는다
@if (1 > 0) { A } @else { B }      // X - B가 절대 안 그려진다
@if (1 < 0) { A }                  // X - A가 절대 안 그려진다
```

---

## 6. 핸들러 (별도 .ts)

```ts
const handlers = {
  "MyTodoCard.TodoItem.CompleteButton.TOGGLE": (data, { get, set, context }) => {
    set(leafIndex, value);
  },
  // @for 안에서 발화하면 fullname에 회차 세그먼트가 붙고, 회차 번호는 $N으로 들어온다.
  "Item[$0].PICK": (data, { $0 }) => { ... },
  // 이름 세그먼트를 만드는 컴포넌트 없이 @for 직속 element면 익명 세그먼트.
  "[$0].SELECT": (data, { $0 }) => { ... },
};
```

- 키는 **풀네임**(use-site에서 바깥->안쪽 경로 누적, 컨텍스트는 경로에 안 낌).
  `@for` 안이면 `[$N]`이 접미되고, `N`은 중첩까지 누적된 깊이다(`Mid.Col[$0].Card[$1].PICK`).
- 시그니처는 `(data, ctx)`. `data`는 events 선언대로 조립된 payload.
- `ctx`가 담는 것:
  - `get(leafIndex)` / `set(leafIndex, value)` - 상태 읽기/쓰기.
  - `setObject(objectNode, values)` - 객체 노드 통째 교체(안 준 필드는 `undefined`).
  - `setArray(arrayNode, elems)` - 배열 내용 통째 교체(겹치는 앞자리는 회차 DOM을 유지).
  - `push(...)` / `removeAt(...)` - 배열 요소 추가/제거.
  - `swapAt(arrayNode, i, j)` - 두 요소의 자리 맞바꾸기(회차 DOM이 요소를 따라 옮겨 가 입력값, 포커스도 따라간다).
  - `props` - 발화한 컴포넌트 기준 상대 props. `store` - 루트 기준 절대 상태 트리.
    스칼라는 leafIndex, 객체/배열은 노드다 - 필드(`props.ghost.style`)와 인덱스
    (`props.items[2].title`, `props.items.length`)로 내려간다.
  - `context` - `@with`로 주입된 컨텍스트(`context.Area.userId`).
  - `event` - 발화시킨 DOM 이벤트 객체(`event.target.value`로 입력값).
  - `$0`, `$1`, ... - `@for` 회차 인덱스(깊이별).
- 핸들러 본문은 **클라이언트 전용** - 호스트 JS에 위임 가능.