# ROADMAP

Quble의 피처 진행 상황을 도메인별로 묶었다. (일상 리팩토링/네이밍 정리 등 개발 사이클에서
반복되는 작업은 로드맵에 넣지 않는다.)

확정 설계는 DESIGN.md, 바이트코드 명세는 core/BYTECODE.md, 보류 아이디어는 IDEAS.md.

## 바이트코드 / 실행

- [x] 바이트코드 + VM 파이프라인 (compile -> qubb -> render)
- [x] 클라이언트 런타임 - qubb 계약을 JS가 해석해 DOM을 만든다.
- [x] SSR 렌더러 - 같은 qubb 계약을 Rust가 해석해 HTML을 낸다(`quble-ssr`). JS 런타임이 그린 DOM과
  같은 HTML이 나오는지 픽스처마다 비교한다.
- [x] 실행 재개 (resume, ~=hydration) - 클라가 SSR이 만든 HTML을 새로 만들지 않고, 기존
  노드에 구독/핸들러만 붙여 SSR이 멈춘 실행을 resume한다. 인터프리터가 노드 공급자(`TNodeSource`)로
  SSR 노드를 받는다. 시작 상태는 data로 `plantRoot`를 하거나, SSR이 낸 펴진 데이터(flat data)로
  `plantRoot` 없이 시작한다.
- [x] SSG - 빌드할 때 `quble-ssr`로 SSR HTML(펴진 데이터 포함)을 정적 파일로 낸다. 서버 없는 정적
  호스팅(GitHub Pages)에서 SSR 결과를 쓰기 위함. playground의 셸이 이것으로 빌드된다.
- [x] HTML 중첩 검사 - HTML 파서가 구조를 바꾸는 중첩(`p` 안의 `div`, `table` 바로 아래 `tr` 등)을
  컴파일 에러로 막아 SSR HTML과 CSR 트리가 달라지지 않게 한다.
- [x] 전역 상수풀 (흔한 속성명을 스펙 상수로 분리)
- [ ] 컴파일 타겟 - 같은 AST(IR)에서 qubb뿐 아니라 react/svelte/vue 컴포넌트로 코드
  생성. **동기:** quble를 실무에 점진 도입하기 위함 - 작성은 quble로 하되 산출을 기존
  프레임워크로 내보내, 네이티브 런타임 리스크 없이 실무에서 사용성을 검증한다. quble가
  성숙하면 그때 qubb 런타임을 도입. (소스 레벨 통합 = 빌드타임.) React는 `experiments/react`에서
  실험했다(웹, Next.js, React Native). svelte/vue는 미착수.
- [ ] 마이크로프론트엔드 - 점진 통합의 런타임 축. 빌드는 분리한 채 실행 시점에 트리를
  합친다(빌드타임 통합의 의존성 부담을 피하는 대신 런타임 복잡도를 떠안음). 양방향:
  quble가 다른 프레임워크 안에 들어가는 방식 / 다른 프레임워크가 quble 안에 들어오는
  방식. 방법 미정.
- [x] 컴포넌트 동적 로드 - `use lazy`로 가져온 컴포넌트의 코드를 청크 파일로 빼고, 클라이언트가 그
  컴포넌트를 처음 렌더링할 때 받아 온다. SSR은 다 그리고 클라이언트는 사용한 청크를 받은 뒤 resume한다.
  playground도 청크를 나눈다. 설계는 core/BYTECODE.md #4.1.

## 템플릿 / 렌더링

- [x] `@for` - 반복. 횟수/스칼라 배열/객체 배열, 중첩, 회차변수/회차 인덱스, 항목 추가/제거/자리 맞바꾸기.
- [x] `@if` / `@else` - 조건 분기. 클라 @if 블록의 가지 블록 swap + 비활성 가지 lazy build(REACTIVITY.md #8).
  중첩/형제/else 없는 if, 합성 경계를 넘는 if(RENDER 인라인 재진입으로 자식 if가 부모 블록 트리에 합류)까지. (SSR은 분기 평가 후 활성 가지만 렌더.)
- [x] `${expr}` - 표현식.
  - [x] `@if` 조건 - 산술/비교/논리/단항, `.length`, JS와 같은 우선순위, bool 강제(SYNTAX #5.2).
  - [x] 텍스트 보간/속성값 - `@if` 조건이 쓰던 평가기/opcode를 그대로 쓴다. 잎 하나는 기존
    `*_VAR` 경로, 연산자가 붙은 것만 식 테이블을 거친다(`TEXT_EXPR`/`ATTR_*_EXPR`). 받는 타입은
    원시 셋.
  - [x] payload/context 값 - 연산자, 인덱스 접근, `.length`. 발화 때 한 번 평가하고 구독하지
    않는다. 결과가 객체/배열이면(`rows[cursor]`) 그 요소를 조립해 넘긴다(`FieldValue::Expr`).
  - [x] 합성 인자 - 연산자, 인덱스 접근, `.length`. 부모가 식 인스턴스를 만들어 결과 leaf를 자식에 넘긴다(`PUSH_EXPR`).
    결과가 원시일 때만 받는다. 자식이 그 값을 자기 식 안에서 읽어도 따라오도록 flush가 결과 leaf를 읽는 식도 센다
    (core/web/EXPR-EVAL.md).
  - [x] 배열 인덱스 접근 `a[i]` - 텍스트 보간, 속성값, `@if` 조건. 중첩(`a[i].b[j]`)까지.
    인덱스나 배열이 바뀌면 읽는 leaf의 구독을 다시 건다(core/web/EXPR-EVAL.md).
  - [x] 삼항 `? :` - 텍스트 보간, 속성값, `@if` 조건, 합성 인자, payload/context 값. 두 갈래가 같은 원시 타입일 때만.
    cond로 고른 갈래만 세고, 식인 갈래는 처음 고를 때 식 인스턴스를 만든다(core/web/SUBSCRIPTION-LAYERS.md).
    payload/context 값은 발화 때 인스턴스 없이 한 번 센다. `@for` 반복 대상은 식을 받지 않아 삼항도 쓸 수 없다.
  - [x] `&&`/`||` 단락 - 오른쪽이 식이면 컴파일러가 삼항으로 내려, 왼쪽이 결과를 정하면 오른쪽 식을 인스턴스로
    만들지도 구독하지도 않는다.
- [ ] 컴포넌트 스타일링 - 외부 CSS를 어떻게 표현/격리할지(DESIGN.md 부록 B가 `import styles
  from "...module.css"` + `class=[...]`를 예시).
  - [x] 외부 CSS 로드 - `use "./x.css"`로 참조한 리소스를 컴파일러가 산출하고 컴포넌트가 그려질 때
    로드(`LOAD_RES`, BYTECODE.md #5).
  - [x] 런타임 로드 - 주입받은 URL(resmap)로 실제 적용. SSR은 `<link>` 인라인, 클라는 `LOAD_RES`에서 `<link>` 삽입.
  - [x] 정적 class 배열 - `class={["a", "b"]}`를 컴파일타임에 공백으로 이어 정적 값으로.
    바이트코드는 `class="a b"`와 같다(런타임이 배열을 모른다).
  - [x] 동적 class 배열 - `class={["row", row.cls, "on": c]}`. 참조가 섞이면 식 하나로 낮추고
    `JOIN`/`CONST_IF`로 잇는다(BYTECODE.md #4).
  - [ ] 격리. 방법 미정.
- [ ] SVG
  - [x] 요소 마크업 - `svg`와 그 하위 요소를 템플릿에 직접 작성한다.
  - [ ] SVG 가져오기 - `use svg Icon from "./check.svg"`처럼 파일이나 URL로 가져와 `Icon( /)`으로
    사용한다.

## 데이터

- [x] 데이터 흐름 - provided/props, 반응성. 다른 피처의 전제. 모델: [REACTIVITY.md](REACTIVITY.md) (leafIndex/fullname으로 배열 요소 식별/반응성/events를 꿴 결론).
  - [x] props 변수 보간 - 텍스트(`${name}` -> `TEXT_VAR`)/속성(`class={x}` -> `ATTR_*_VAR`). 같은 scope offset 공간.
  - [x] 반응성 (값 변경 시 DOM 갱신) - pub/sub, `set(leafIndex, v)`, 구독자=함수, Proxy 없음. 텍스트/속성/공유 검증.
  - [x] 타입 표기 - props/payload의 형태를 적는다. 스칼라/객체/배열은 물론 다른 컴포넌트의
    props를 타입으로 참조하고(`x: Section`) `Omit`/`Pick`으로 덜어낸다. 순환 참조는 컴파일
    에러. qubb는 타입을 모듈 전역 테이블로 싣는다.
    - [x] 표기와 qubb 적재.
    - [x] 합성 인자 검사 - 변수 바인딩(`p={x}`)과 리터럴(`p="lit"`) 모두 자식 prop 타입과
      구조가 같은지 본다.
    - [x] 보간 검사 - `${...}`와 속성값은 원시 셋(bool/number/string)만 받는다. 객체/배열은
      컴파일 에러(`only primitive values go in value position`).
  - [x] props 주소 트리 - 스칼라는 leafIndex, 객체/배열은 노드다. 객체는 필드로
    (`props.ghost.style`), 배열은 인덱스로(`props.items[2].title`) 내려간다. 통째 교체는
    `setObject`/`setArray`.
  - [x] leafIndex 할당기 / free list - 배열 항목 제거 시 회수하고 다음 할당이 재사용.
  - [x] 통지 배치 - 핸들러 안의 쓰기를 모아 끝날 때 leaf마다 한 번 통지(core/web/LEAF-STORE-LAYOUT.md).
    한 flush에서 바뀐 leaf 전체를 구독 함수가 받아, 식이 읽는 leaf 여럿이 바뀌어도 한 번에 다시 센다(core/web/EXPR-EVAL.md).
- [x] derived (파생 값) - 컴포넌트 정의부에서 props로부터 계산되는 값을 선언하고, 다른 파생 값의 계산에도
  쓴다. 컴파일러가 사용처에 식으로 펼치므로 바이트코드는 그대로다. 순환 참조는 컴파일 에러다(SYNTAX.md #2.2).

## 합성 / 이벤트

- [x] 합성 - 컴포넌트 호출(`Comp(p={var})`), 다중 정의, use-site 바인딩(`PUSH_ARG`+`RENDER`로 부모->자식 path 전달). 공유 검증.
- [x] fullname - 합성 경로를 누적한 이벤트 식별자(`Toggle.TOGGLE`). 별칭 없으면 타입명이 마디.
- [x] 별칭 - `Alias: Comp(...)`로 경로 마디를 별칭으로(분리), 생략 시 타입명 공유.
- [x] 슬롯 - 자식 콘텐츠 주입(무기명 `@slot()` / 기명 `@slot(Name)`, 사용쪽 `Name << 노드`).
  콘텐츠는 부모 def에 남고 자식 자리에서 끼운다 - 해석은 쓴 곳(부모) 기준, 부착은 자식 자리.
  미채움 허용, 채우는 순서는 선언 순서로 정규화. 문법은 SYNTAX #3.3.
- [x] contexts / events - 핸들러(fullname에 묶임), 이벤트 위임 (`@click:EVENT`), `@with` 컨텍스트 주입(`provided`/`context`). 모델: [REACTIVITY.md](REACTIVITY.md) #6/#7.

## 전송 / 보안

- [ ] 변조 감지 - SRI식 콘텐츠 해시 (전송 계층, 후순위).
- [ ] 버전 분리 - 지금은 버전이 하나뿐인데, 둘로 나눠야 한다: qubb 파일 포맷 버전과,
  그 포맷을 읽는 런타임 버전. 같은 포맷을 읽는 런타임이 여럿일 수 있다(성능 개선판 등).
  런타임은 "내가 읽을 수 있는 포맷 버전"을 알고, qubb 파일은 자기 포맷 버전을 적어 둬서
  맞는지 본다. 옛 포맷 qubb를 새 포맷으로 바꿔 주는 변환 도구도 필요. (qubb를 저장해 두거나
  조각으로 따로 배포하기 시작하면 필요해진다. 그전엔 다시 컴파일하면 되니 후순위.)

## 빌드 / 배포

- [ ] 메타데이터 - 앱 실행에 필요한 파일(qubb, CSS, 핸들러)과 그 관계를 명세 하나로 낸다.
- [ ] 앱 빌드 - 명령 하나로 앱을 배포 가능한 산출물로 만든다.
- [ ] 배포 - 빌드 산출물을 정적 호스팅이나 서버에 올린다.

## 개발 환경

- [x] 컴파일 바이너리 (`quble <qubc>` -> dist/qubb)
- [x] dev 서버 (`quble-serve <path>`) - 컴파일해 메모리에서 바로 서빙(qubb/resmap/res). dist 안 거침.
- [x] bench 비교 환경 (qubb vs React lazy chunk 네트워크 비용)
- [x] qubb 인스펙터 - qubb를 qubc로 디컴파일 + 컴포넌트 선택/arg 입력으로 실시간 렌더. 임의 qubb url 로드 지원.
- [x] VSCode `.qubc` 신택스 하이라이팅 (`editors/vscode/`) - 현행 문법만 칠한다.
- [x] 핸들러 타입 - `.qubc`에서 뽑은 `Handlers`를 TS plugin(`editors/ts-plugin`)이 편집 중인
  handlers.ts에 주입해 이벤트별 payload/context를 타입 강제(잘못된 fullname은 컴파일 에러).
  `export const handlers`가 규약이고 import도 디스크 d.ts도 없다. 에디터 밖(`tsc`/CI)은
  plugin을 올린 LanguageService로 검사한다(`typecheck-handlers.ts`).
- [x] playground - 브라우저에서 `.qubc`를 편집해 바로 컴파일/렌더한다. 여러 파일을 탭으로
  두고 `use`로 엮는다. 핸들러도 브라우저에서 작성한다(Blob URL로 평가). 컴파일 실패는
  인라인 진단으로 보인다. 핸들러 키 자리에 fullname 자동완성이 뜬다.
- [x] Storybook 실험 (`experiments/storybook`) - `.qubc` 컴포넌트를 qubb 런타임 그대로
  Storybook에 올린다. 핸들러가 받는 fullname은 Actions 패널에 남는다.
- [x] 컴파일 에러의 에디터 표시 - `.qubc`가 컴파일 실패하면 그 자리에 인라인 진단(빨간
  밑줄/문제 패널). LSP 서버 없이 확장이 동봉한 wasm으로 직접 컴파일한다. 진단은 하나다
  (컴파일러가 첫 에러에서 멈춘다).
