# bench-expr

template 식의 갱신 비용을 quble, React, React + memo, Svelte 5, Solid에서 같은 앱으로 잰다. 식 평가 방식(부분
재평가, 인덱스 접근의 구독 다시 걸기)은 core/web/EXPR-EVAL.md에 있고, 측정 방법의 원칙은 그 문서 7절
"잴 때"에 있다. 측정 수치는 런타임이 바뀌면 낡으므로 여기 적지 않는다.

## 실행

레포 루트에서 `./bench-expr.sh`. 의존 설치, `quble/` 아래 `.qubc` 컴파일, 데이터 생성, vite 빌드를 하고
http://localhost:8143 에 서버를 띄운다. quble은 레포의 `core/web` 런타임과 quble 바이너리를 그대로 쓴다.

1. 첫 화면(비교 표)에서 테스트(orders, orders-deep, orders-toggle, orders-shared), 행 수(1k, 5k, 10k), 압축(없음, gzip, brotli)을 고른다.
2. 대상 이름을 누르면 새 탭에 그 대상만 뜬다. 그 탭에서 **측정**을 누른다.
3. 측정을 마치면 로드와 클릭 결과가 함께 브라우저 localStorage에 저장되어 비교 표에 들어온다. 새로고침만
   해서는 저장된 결과가 바뀌지 않는다. 다른 브라우저나 기기에는 공유되지 않는다.

같은 대상을 구현만 바꿔 잴 때는 URL에 `tag`를 붙여 결과를 나눠 담는다(`quble.html?n=10000&tag=before`).
비교 표가 같은 대상의 tag별 결과를 나란히 보여 준다.

### 빠른 측정 - `./bench-expr-quick.sh [git ref] [orders|orders-deep|orders-toggle|orders-shared]`

커밋 하나(기본 HEAD)의 quble 런타임을 headless Chromium으로 재고 기록으로 남긴다. 테스트를 생략하면 orders와
orders-deep을 잰다(orders-toggle, orders-shared는 이름을 줘야 잰다). 1분 안쪽에 끝나고 창이 뜨지 않는다.

- 런타임(`core/web`)만 커밋 것이다. 커밋을 임시 worktree로 꺼내 빌드해 서버(8144)에 띄운다. 작업 트리의
  커밋 안 한 런타임 변경은 재지 않는다.
- 벤치 앱(페이지, 행 템플릿, 시나리오, `tests.json`)은 지금 작업 트리 것으로 덮는다. 어떤 커밋이든 같은 벤치
  앱으로 재므로 서로 비교할 수 있다. `.qubb`와 데이터도 지금 컴파일러로 만든다.
- `bench-expr/quick.mjs`가 `quble.html`(orders-deep이면 `quble-deep.html`, orders-toggle이면
  `quble-toggle.html`, orders-shared면 `quble-shared.html`)을 5회 연다. 페이지마다 하네스가 잰 mount 시간과 클릭 열(orders-toggle은 다섯)의 DOM
  반영 시간(30회 중앙값)을 읽고, mount 뒤 GC를 강제해 JS 힙을 읽는다.
- 행 수는 환경 변수 `BENCH_N`(1000, 5000, 10000, 기본 1000)으로 고른다.
- 기록은 `bench-results/<커밋>.expr.json`(orders), `<커밋>.expr-deep.json`(orders-deep),
  `<커밋>.expr-toggle.json`(orders-toggle), `<커밋>.expr-shared.json`(orders-shared)에 남는다. 10000이 아닌 행 수는 `.1k`, `.5k`가 붙는다
  (`<커밋>.expr.1k.json`). orders-toggle은 행 수와 무관한 고정 데이터라 `BENCH_N`을 정해도 같은 앱을 잰다. 커밋끼리는
  `BENCH_N=... node bench-compare.mjs <expr|expr-deep|expr-toggle|expr-shared> <ref> <ref>`로 비교한다.

`TARGET=solid ./bench-expr-quick.sh`처럼 환경 변수 `TARGET`(기본 quble)으로 다른 대상을 같은 방식으로 잰다.
이 기록은 커밋이 아니라 대상 이름으로 `bench-results/<대상>.expr.json`(`.expr-deep.json`)에 남고, 커밋 비교는
하지 않는다. 대상의 코드는 커밋과 무관하게 지금 작업 트리 것이다.

클릭은 하네스 그대로 누르므로 클릭마다 다음 프레임을 기다린다. 측정 시간 대부분이 여기서 든다.

따로 잰 기록끼리 비교하므로 잰 시각 사이의 기계 상태 차이가 섞인다. 비교할 커밋은 이어서 잰다.

## 테스트와 버전

테스트는 넷이다. 각 대상은 테스트마다 자기 페이지가 있고, 같은 테스트의 대상끼리만 비교한다.

| 테스트 | 행 | 파일 |
|---|---|---|
| `orders` | 아래 "재는 앱"의 기본 행 | `quble/orders.qubc`, `src/react.jsx`, `src/react-memo.jsx`, `src/Orders.svelte`, `src/solid.tsx` |
| `orders-deep` | 기본 행에 정적 하위 트리와 깊은 값 자리가 낀 행(노드 54개, 값 자리 13개). 값 자리 사이를 찾아가는 비용이 드러나게 만들었다 | `quble/orders-deep.qubc`, `src/react-deep.jsx`, `src/react-memo-deep.jsx`, `src/OrdersDeep.svelte`, `src/solid-deep.tsx` |

`orders`와 `orders-deep`의 props, 이벤트, 툴바, 시나리오는 같다. 대상마다 DOM이 같은지(`orders-deep`은 다섯 구현
모두)를 맞춰 둔다.

`orders-toggle`은 quble만 잰다. 켰다 끄는 두 목록(A 100행, B 10행)을 담고, 가지가 꺼졌다 다시 켜질 때 놓친 값을
따라잡는 동작(quble 런타임에만 있다)의 비용을 잰다. 행마다 변수 보간, 식 보간, 속성 변수, 속성 식을 하나씩 두고,
`orders`와 같은 행 삼항(아래 "재는 앱"의 표시)을 하나 둔다. 시나리오는 `A 켜기`, `A 켜기, 환율 바뀜`, `B 켜기`,
`B 켜기, 환율 바뀜`, `A 켜기, 표시 바뀜`의 다섯이고, 켜기 전에 끄는 클릭(과 환율 변경이나 표시 전환)을 한 번 하되
그 시간은 재지 않는다. `A 켜기, 표시 바뀜`은 꺼진 동안 행 삼항의 cond가 뒤집힌 목록을 켠다. 파일은 `quble/orders-toggle.qubc`, `src/quble-toggle.ts`,
`src/quble-toggle-handlers.ts`다.

`orders-shared`도 quble만 잰다. 기본 행에 props만 읽는 식 열 개(`rate * 2`, `rate + tax`, `(100 + tax) * rate / 100`
외 일곱)를 더해, 같은 식을 모든 행이 식 인스턴스 하나로 공유하는 비용과 이득을 잰다. mount에서 행마다 공유 식을
다시 세는지가 드러나도록 식을 열 개로 두었다. props, 이벤트, 툴바, 시나리오는
`orders`와 같다. 파일은 `quble/orders-shared.qubc`, `src/quble-shared.ts`다.

`tests.json`이 테스트별 버전을 가진다. 하네스가 결과와 기록에 이 버전을 적는다. **같은 테스트의 측정 조건을
바꾸면(행 템플릿, 데이터, 시나리오, 하네스의 재는 방식) 그 테스트의 버전을 올린다.** 버전이 다른 결과는
같은 조건으로 잰 게 아니므로 비교 표에서 흐리게 보이고 막대와 최소 표시에서 빠지며, `bench-compare.mjs`는 퍼센트
대신 `(버전 다름)`을 낸다. 버전 필드가 생기기 전 결과는 "버전 없음"이다.

## 재는 앱

주문 목록 N행(`orders`). 행마다 단순 값 셋(id, 가격, 수량)과 식 여섯, 링크(`a`의 `href`가 행의 `url`) 하나를
둔다. 표시는 삼항이고 두 갈래가 모두 식이다. cond `net`은 루트 값이라 표시 전환 한 번에 모든 행이 다른 갈래를 고른다.
등급도 삼항이고, cond가 식이며 두 갈래는 행의 값이다.

```
금액  (row.price * row.qty - row.discount) * (100 + tax) / 100 * rate
표시  net ? (row.price * row.qty - row.discount) * rate : row.price * rate
등급  row.price * row.qty > limit ? row.price : row.qty
재고  row.stock - row.qty
비교  row.price - rows[pivot].price
경고  row.qty > 0 && row.stock - row.qty < 5 && row.price * row.qty > threshold
```

데이터(`gen-data.mjs`)는 시드가 고정이라 매번 같고, 다섯 대상이 같은 `data-<N>.json`을 받는다.

## 재는 것

**로드**
- 네트워크: 대상 페이지가 받은 파일별 바이트(전송, 압축된 본문, 원본 본문). 서버(`serve.mjs`)가 고른 압축으로
  응답하고 캐시를 끈다.
- mount 시간과 첫 paint까지의 시간.
- mount 뒤 JS 힙 - 빠른 측정만 잰다.

**클릭** - 버튼 열을 각각 예열 5회 뒤 30회 눌러 중앙값과 p90을 낸다. 값을 바꾸는 버튼은 payload로
다음 값을 받아 핸들러에서 쓴다(핸들러가 직접 계산하지 않는다).

| 버튼 | 바뀌는 것 |
|---|---|
| 행 +1 | 행 하나의 수량. 누를 때마다 다른 행을 고른다 |
| 환율 변경 | 모든 행의 금액 식 |
| 기준 변경 | 모든 행의 경고 식을 다시 세지만 값은 거의 그대로 |
| 기준 행 이동 | 모든 행의 비교 식이 다른 행의 가격을 읽게 된다(인덱스 접근의 구독 다시 걸기) |
| 기준 행 가격 변경 | 기준 행의 가격 하나. 모든 행의 비교 식이 다시 센다 |
| 환율+세율 동시 변경 | 한 핸들러가 환율과 세율을 함께 바꾼다. 금액 식에서 두 값이 서로 다른 하위 식이라, 읽는 leaf 둘이 한꺼번에 바뀌는 경우를 본다 |
| 환율 연속 3회 변경 | 한 핸들러가 환율을 세 번 바꾼다. 같은 leaf를 여러 번 쓸 때 통지가 한 번인지 본다 |
| 전체 행 일괄 갱신 | 한 핸들러가 `setArray`로 모든 행의 가격, 수량, 할인, 재고, 링크 주소를 바꾼다. 데이터는 정적 파일(`bulk-<N>.json`)에서 받는다 |
| 표시 전환 | 표시 삼항의 cond `net`. 모든 행이 다른 갈래를 고른다. 예열에서 두 갈래를 모두 고르므로, 처음 고를 때의 생성 비용이 아니라 갈래를 바꾸는 비용을 잰다 |
| 한도 변경 | 등급 삼항의 cond 식이 읽는 `limit`. 50000과 50001을 오가 모든 행의 cond 식을 다시 세지만 그 값은 거의 그대로다. cond 값이 그대로일 때 삼항까지 다시 세는지 본다 |

클릭마다 세 값을 잰다.
- **DOM 반영**: 클릭부터 MutationObserver가 불릴 때까지. React와 Svelte가 microtask로 미루는 갱신까지
  들어간다.
- **+ 레이아웃**: DOM 반영 시점에 `offsetHeight`를 읽어 스타일과 레이아웃을 바로 계산시킨 시간까지.
- **힙 증가**: 클릭 직전부터 DOM 반영 시점까지 늘어난 JS 힙. 클릭 한 번의 할당량이다.

## 재지 않는 것

- paint. 다음 프레임까지 재면 주사율(16.7ms)에 묶여 대상 사이 차이가 안 보여 일부러 뺐다.
- 행 생성, 교체, 삭제 같은 목록 구조 변경 - `bench-krausest`가 잰다.
- 컴포넌트 합성, 슬롯, `@if` 가지 교체, `@with` 컨텍스트.

## 결과를 읽을 때

**측정 중에는 대상 탭을 앞에 둔다.** 탭이 뒤로 가면 `requestAnimationFrame`이 멈춰 측정이 진행되지 않는다.

**힙 증가는 Chrome을 `--enable-precise-memory-info`로 띄워야 바이트 단위로 나온다.** 그렇지 않으면 값이
거칠게 끊긴다. Chrome이 아니면 `-`로 나온다. 측정 사이에 GC가 끼면 작아지거나 음수가 되므로 중앙값으로 본다.

**대상마다 갱신 방식이 다르다.**
- React(memo 없음)는 상태가 바뀌면 모든 행을 다시 렌더한다. 행은 `rows.map` 안에 인라인으로 쓴다(quble,
  Svelte와 같은 조건을 맞추려 별도 Row 컴포넌트를 두지 않는다).
- React + memo는 바뀐 행만 다시 렌더하지만, 환율과 기준처럼 모든 행의 props가 바뀌면 memo가 소용없다.
  `memo`는 컴포넌트를 감싸므로 이 대상만 `Row` 컴포넌트를 둔다.
- Svelte 5는 template 식마다 effect(읽은 값이 바뀌면 다시 도는 함수)를 하나씩 만든다. 식이 읽는 값 중
  하나라도 바뀌면 그 식을 처음부터 센다.
- Solid는 값 자리마다 effect 하나를 만든다. 행은 `createStore`의 프록시라 읽은 필드가 바뀐 자리의 식만
  처음부터 다시 센다. 한 핸들러에서 여러 값을 바꾸는 버튼은 `batch`로 묶는다. 전체 행 일괄 갱신은
  `reconcile`로 두 데이터를 번갈아 넣는다.
- quble은 식이 읽는 leaf가 바뀌면 바뀐 부분만 다시 센다(부분 재평가).

**같은 대상을 여러 번 재면 값이 흔들린다.** 비교할 결과는 같은 브라우저, 같은 압축, 같은 행 수에서 이어서
잰 것끼리 본다.
