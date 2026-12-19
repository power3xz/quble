// qubb 바이트를 TModule로 디코드한다. 포맷은 core/BYTECODE.md.

// FieldValue ref 출처 태그(Rust serialize <REF>와 대칭). ref마다 태그 1바이트 + payload.
// 슬롯 해석방법(STORE/CONST)과 다른 층이다 - Scope 슬롯의 실제 kind는 argumentSourcePairs가 정한다.
const FV_SCOPE = 0;
export const FV_CONST = 1;
export const FV_RAW = 2;
export const FV_EXPR = 3;

// 타입 테이블 엔트리 태그(BYTECODE.md #4). Rust read_type 대칭.
const TYPE_SCALAR = 0;
const TYPE_OBJECT = 1;
const TYPE_ARRAY = 2;

// def의 code_chunk가 이 값이면 코드가 메인 코드 영역에 있다. Rust serialize MAIN_CODE 대칭.
const MAIN_CODE = 0xffff;

export type TField = [number, number];
export type TType = { tag: "scalar" } | { tag: "object"; fields: TField[] } | { tag: "array"; elemTypeRef: number };
export type TRef = { tag: number; ref: number; offset: number };
export type TFieldEntry = { nameConstIndex: number; typeRef: number; ref: TRef };
export type TEventEntry = { nameConstIndex: number; fields: TFieldEntry[] };
// 조립 step 하나 - [STEP_*, key, elemSteps?]. STEP_* 상수와 의미는 vm.ts.
export type TStep = [number, string | null, TStep[]?];
// 식 하나로 들어오는 입력(BYTECODE.md #5.4). 계산 식은 LoadInput i의 i번째 입력 식 번호(localExprIndex) 목록이고,
// 삼항은 피연산자 셋이다. 삼항 피연산자는 <REF>와 같은 인코딩이라 TRef(FV_SCOPE, FV_CONST, FV_EXPR)로 읽는다.
// 갈래 필드를 then으로 두면 객체가 thenable이 되어 await가 Promise로 취급하므로 thenBranch로 둔다.
export type TExprInputs =
  | { kind: "calc"; inputs: number[] }
  | { kind: "ternary"; cond: TRef; thenBranch: TRef; elseBranch: TRef };
type TComponentDef = {
  nameConstIndex: number;
  propsTypeRef: number;
  codeOff: number;
  codeLen: number;
  // 코드가 있는 곳. null이면 이 모듈의 코드 영역, 숫자면 그 번호의 청크 - 그때 codeOff/codeLen은 그 청크의
  // 코드 안에서의 구획이다(docs/lazy-load.draft.md).
  codeChunk: number | null;
  // lazy def를 그리기 전에 받아야 할 청크 번호들. 코드가 청크에 있는 lazy def에서만 비어 있지 않다.
  lazyChunks: number[];
  events: TEventEntry[];
  contexts: TEventEntry[];
  // 이 컴포넌트가 쓰는 표현식들(후위 표기 바이트). IF_EXPR의 expr_index(localExprIndex)가 이 배열의 인덱스.
  // 삼항은 평가기가 평가하지 않아 길이 0이다.
  exprBytecodes: Uint8Array[];
  // 식마다 들어오는 입력. 인덱스가 localExprIndex다. 그래프 섹션에 없는 식은 입력이 없는 계산 식이다.
  exprInputs: TExprInputs[];
};
export type TModule = {
  code: Uint8Array;
  constpool: (string | number | boolean)[];
  types: TType[];
  compiledSteps: TStep[][];
  leafCounts: number[];
  defs: TComponentDef[];
  // compId -> 그 def의 첫 globalExprIndex. globalExprIndex = globalExprBase[compId] + localExprIndex다.
  //   def 0이 식 3개, def 1이 식 2개면 [0, 3]이고 def 1의 localExprIndex 1은 globalExprIndex 4다.
  globalExprBase: number[];
  // globalExprIndex -> 식 바이트. defs[].exprBytecodes와 같은 객체다.
  exprBytes: Uint8Array[];
  // globalExprIndex -> 식의 입력. defs[].exprInputs와 달리 삼항 피연산자와 계산 식 입력의 식 번호가 globalExprIndex다.
  exprInputs: TExprInputs[];
  // 설치한 청크 번호. installChunk가 넣는다.
  installedChunks: Set<number>;
};

class Reader {
  bytes: Uint8Array;
  pos: number;
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.pos = 0;
  }
  take(n: number): Uint8Array {
    const subarray = this.bytes.subarray(this.pos, this.pos + n);
    if (subarray.length !== n) {
      throw new Error("unexpected eof");
    }
    this.pos += n;
    return subarray;
  }
  u8(): number {
    return this.take(1)[0];
  }
  u16(): number {
    const s = this.take(2);
    return s[0] | (s[1] << 8);
  }
  u32(): number {
    const s = this.take(4);
    return (s[0] | (s[1] << 8) | (s[2] << 16) | (s[3] << 24)) >>> 0;
  }
  f64(): number {
    const s = this.take(8);
    return new DataView(s.buffer, s.byteOffset, 8).getFloat64(0, true);
  }
  str(): string {
    const len = this.u16();
    return new TextDecoder().decode(this.take(len));
  }
  // 상수풀 엔트리: 태그 1바이트로 타입을 정해 payload를 읽는다(Rust put_const의 역).
  // 런타임 값이 그대로 JS 값(string/number/boolean)이라 소비 지점은 타입을 다시 안 본다.
  constant(): string | number | boolean {
    const tag = this.u8();
    if (tag === 0) {
      return this.str();
    }
    if (tag === 1) {
      return this.f64();
    }
    if (tag === 2) {
      return this.u8() !== 0;
    }
    throw new Error(`bad const tag ${tag}`);
  }
}

// 타입 테이블 엔트리 하나를 읽는다. Scalar는 payload 없음, Object는 field_count +
// [(nameConstIndex, typeRef)], Array는 elem_type_ref. typeRef로 자식을 가리켜 중첩/공유(Rust put_type 대칭).
//
// @param r Reader
// @returns { tag: "scalar" } | { tag: "object", fields } | { tag: "array", elemTypeRef }
const readType = (reader: Reader): TType => {
  const tag = reader.u8();
  if (tag === TYPE_SCALAR) {
    return { tag: "scalar" };
  }
  if (tag === TYPE_OBJECT) {
    const count = reader.u16();
    const fields: TField[] = [];
    for (let i = 0; i < count; i++) {
      fields.push([reader.u16(), reader.u16()]);
    }
    return { tag: "object", fields };
  }
  if (tag === TYPE_ARRAY) {
    return { tag: "array", elemTypeRef: reader.u16() };
  }
  throw new Error(`bad type tag ${tag}`);
};

// field ref 하나를 읽는다 - 태그 1바이트 + payload(Rust read_ref 대칭). Scope는 부모 슬롯
// 위치(scopeIndex, offset), Const/Raw는 값 하나(u16), Expr는 localExprIndex(u8). offset은 Scope만
// 의미 있어 나머진 0.
//
// @param r Reader
// @returns { tag, ref, offset } - ref: Scope=scopeIndex/Const=상수풀 인덱스/Raw=값/Expr=localExprIndex
const readRef = (reader: Reader): TRef => {
  const tag = reader.u8();
  if (tag === FV_SCOPE) {
    return { tag: FV_SCOPE, ref: reader.u8(), offset: reader.u8() };
  }
  if (tag === FV_CONST) {
    return { tag: FV_CONST, ref: reader.u16(), offset: 0 };
  }
  if (tag === FV_RAW) {
    return { tag: FV_RAW, ref: reader.u16(), offset: 0 };
  }
  if (tag === FV_EXPR) {
    return { tag: FV_EXPR, ref: reader.u8(), offset: 0 };
  }
  throw new Error(`bad ref tag ${tag}`);
};

// 필드 목록을 읽는다 - field_count, [(nameConstIndex, typeRef, ref)]. 이벤트 payload와
// 컨텍스트가 같은 인코딩(Rust read_fields 대칭). 슬롯을 안 펼쳐 field당 ref 하나.
//
// @param r Reader
// @returns [{ nameConstIndex, typeRef, ref }]
const readFields = (reader: Reader): TFieldEntry[] => {
  const count = reader.u16();
  const fields: TFieldEntry[] = [];
  for (let i = 0; i < count; i++) {
    const nameConstIndex = reader.u16();
    const typeRef = reader.u16();
    const ref = readRef(reader);
    fields.push({ nameConstIndex, typeRef, ref });
  }
  return fields;
};

// 그래프 섹션 항목의 input_count가 이 값이면 삼항이다(Rust serialize TERNARY_INPUT_COUNT 대칭).
const TERNARY_INPUT_COUNT = 255;

// 그래프 섹션 - entry_count, [(expr_index, input_count, payload)]을 읽어 식마다 입력 하나로 편다(Rust read_exprs 대칭).
// input_count가 TERNARY_INPUT_COUNT면 payload는 피연산자 셋, 아니면 입력 식 번호 input_count개다.
//
// @param exprCount 이 def의 식 수. 그래프 섹션에 없는 식은 입력이 없는 계산 식으로 채운다
const readExprInputs = (reader: Reader, exprCount: number): TExprInputs[] => {
  const exprInputs: TExprInputs[] = [];
  for (let i = 0; i < exprCount; i++) {
    exprInputs.push({ kind: "calc", inputs: [] });
  }
  const entryCount = reader.u8();
  for (let i = 0; i < entryCount; i++) {
    const exprIndex = reader.u8();
    const inputCount = reader.u8();
    if (inputCount === TERNARY_INPUT_COUNT) {
      exprInputs[exprIndex] = {
        kind: "ternary",
        cond: readRef(reader),
        thenBranch: readRef(reader),
        elseBranch: readRef(reader),
      };
    } else {
      exprInputs[exprIndex] = { kind: "calc", inputs: Array.from(reader.take(inputCount)) };
    }
  }
  return exprInputs;
};

// def 하나의 exprInputs에서 식 번호를 localExprIndex에서 globalExprIndex로 옮긴 사본. 잎과 상수 피연산자는 그대로다.
//   globalExprBase가 1이면 { kind: "calc", inputs: [1] } -> { kind: "calc", inputs: [2] }
const rebaseExprInputs = (exprInputs: TExprInputs[], globalExprBase: number): TExprInputs[] =>
  exprInputs.map((entry) =>
    entry.kind === "calc"
      ? { kind: "calc", inputs: entry.inputs.map((input) => input + globalExprBase) }
      : {
          kind: "ternary",
          cond: rebaseExprRef(entry.cond, globalExprBase),
          thenBranch: rebaseExprRef(entry.thenBranch, globalExprBase),
          elseBranch: rebaseExprRef(entry.elseBranch, globalExprBase),
        },
  );

// 식을 가리키는 ref면 식 번호에 globalExprBase를 더한 사본, 아니면 그대로.
const rebaseExprRef = (ref: TRef, globalExprBase: number): TRef =>
  ref.tag === FV_EXPR ? { tag: FV_EXPR, ref: ref.ref + globalExprBase, offset: 0 } : ref;

// 컴파일된 qubb 바이트. 진입점(mount/resume)과 번들러 플러그인이 같은 타입으로 주고받는다.
// THandlerMap은 값에 실리지 않는 타입 정보다 - 플러그인이 낸 x.qubc.d.ts가 그 컴포넌트의 핸들러 맵 타입
// (THandlers)을 채워, 바이트코드를 받는 쪽이 핸들러 키와 컨텍스트 타입을 추론한다.
export type TQubleBytecode<THandlerMap = unknown> = Uint8Array & { readonly __handlers?: THandlerMap };

// qubb 바이트를 TModule로 디코드한다(core/BYTECODE.md 포맷).
export const decode = (bytes: TQubleBytecode): TModule => {
  const r = new Reader(bytes);
  const magic = r.take(4);
  if (!(magic[0] === 0x51 && magic[1] === 0x42 && magic[2] === 0x4c && magic[3] === 0x00)) {
    throw new Error("bad magic"); // "QBL\0"
  }
  const version = r.u16();
  if (version !== 0) {
    throw new Error(`bad version ${version}`);
  }

  const poolCount = r.u16();
  const constpool = [];
  for (let i = 0; i < poolCount; i++) {
    constpool.push(r.constant());
  }

  // 타입 테이블(모듈 전역) - type_count, [ (tag, payload) ]. Rust read_type 대칭.
  const typeCount = r.u16();
  const types = [];
  for (let i = 0; i < typeCount; i++) {
    types.push(readType(r));
  }

  const defCount = r.u16();
  const defs = [];
  const globalExprBase: number[] = [];
  const exprBytes: Uint8Array[] = [];
  const globalExprInputs: TExprInputs[] = [];
  for (let i = 0; i < defCount; i++) {
    const nameConstIndex = r.u16();
    // 이 comp props를 묶은 Object 타입(types 인덱스). defs[0]이 진입점 풀필 구조.
    const propsTypeRef = r.u16();
    const codeOff = r.u32();
    const codeLen = r.u32();
    const codeChunkRaw = r.u16();
    const codeChunk = codeChunkRaw === MAIN_CODE ? null : codeChunkRaw;
    const lazyChunkCount = r.u16();
    const lazyChunks = [];
    for (let i = 0; i < lazyChunkCount; i++) {
      lazyChunks.push(r.u16());
    }
    // 이벤트 테이블 (BYTECODE.md #4) - event_count, [(nameConstIndex, fields)]
    const eventCount = r.u16();
    const events = [];
    for (let i = 0; i < eventCount; i++) {
      events.push({ nameConstIndex: r.u16(), fields: readFields(r) });
    }
    // 컨텍스트 테이블 - context_count, [(nameConstIndex, fields)]. fields는 이벤트와 같은 인코딩.
    const contextCount = r.u16();
    const contexts = [];
    for (let i = 0; i < contextCount; i++) {
      contexts.push({ nameConstIndex: r.u16(), fields: readFields(r) });
    }
    // 표현식 테이블 - expr_count:u8, [(len:u8, code)]. IF_EXPR의 expr_index가 이 배열의 인덱스.
    const exprCount = r.u8();
    const exprBytecodes = [];
    for (let i = 0; i < exprCount; i++) {
      exprBytecodes.push(r.take(r.u8()));
    }
    const exprInputs = readExprInputs(r, exprCount);
    globalExprBase.push(exprBytes.length);
    globalExprInputs.push(...rebaseExprInputs(exprInputs, exprBytes.length));
    exprBytes.push(...exprBytecodes);
    defs.push({
      nameConstIndex,
      propsTypeRef,
      codeOff,
      codeLen,
      codeChunk,
      lazyChunks,
      events,
      contexts,
      exprBytecodes,
      exprInputs,
    });
  }

  const codeLen = r.u32();
  const code = r.take(codeLen);
  // compiledSteps: type_ref -> 조립 step 열 캐시. 발생 시점에 lazy로 채운다(안 터지는 이벤트의
  // 타입은 컴파일 안 함 - lazy build 결). 같은 type_ref는 한 번만 컴파일(dedup 이점 유지).
  // leafCounts: type_ref -> leaf 칸 수 캐시(refToSourcePairs가 객체를 몇 칸 펼칠지).
  return {
    constpool,
    types,
    defs,
    code,
    compiledSteps: [],
    leafCounts: [],
    globalExprBase,
    exprBytes,
    exprInputs: globalExprInputs,
    installedChunks: new Set(),
  };
};

// 청크 파일에서 코드 바이트를 꺼낸다. Rust decode_chunk 대칭(docs/lazy-load.draft.md).
export const decodeChunk = (bytes: Uint8Array): Uint8Array => {
  const r = new Reader(bytes);
  const magic = r.take(4);
  if (!(magic[0] === 0x51 && magic[1] === 0x42 && magic[2] === 0x43 && magic[3] === 0x00)) {
    throw new Error("bad chunk magic"); // "QBC\0"
  }
  const version = r.u16();
  if (version !== 0) {
    throw new Error(`bad chunk version ${version}`);
  }
  return r.take(r.u32());
};

// chunk번 청크의 코드를 모듈 코드 뒤에 이어 붙이고, 그 청크에 든 def들이 붙인 자리를 가리키게 한다. Rust
// Module::install_chunk 대칭. 코드 버퍼를 새로 만들므로 module.code를 미리 잡아 둔 쪽은 다시 읽어야 한다.
export const installChunk = (module: TModule, chunk: number, code: Uint8Array): void => {
  const base = module.code.length;
  const joined = new Uint8Array(base + code.length);
  joined.set(module.code);
  joined.set(code, base);
  module.code = joined;
  module.installedChunks.add(chunk);
  for (const def of module.defs) {
    if (def.codeChunk === chunk) {
      def.codeOff += base;
      def.codeChunk = null;
    }
  }
};
