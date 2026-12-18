//! 모듈 <-> 바이트 직렬화. 리틀엔디안, 문자열은 u16 길이 접두 + UTF-8(BYTECODE.md #4).

use crate::module::{
    CompDef, ContextDef, EventDef, ExprDef, Field, FieldValue, Module, TernaryOperand, TypeEntry,
};
use crate::pool::{Const, ConstPool};

const MAGIC: &[u8; 4] = b"QBL\0";
const VERSION: u16 = 0;
// 청크 파일의 magic. 버전은 메인과 같은 VERSION을 쓴다.
const CHUNK_MAGIC: &[u8; 4] = b"QBC\0";

// def의 code_chunk가 이 값이면 코드가 메인 코드 영역에 있다(CompDef.code_chunk의 None).
const MAIN_CODE: u16 = 0xFFFF;

// 상수풀 엔트리 타입 태그(BYTECODE.md #4). 엔트리마다 앞에 1바이트.
const TAG_STR: u8 = 0;
const TAG_NUM: u8 = 1;
const TAG_BOOL: u8 = 2;

// 타입 테이블 엔트리 태그(BYTECODE.md #4). 엔트리마다 앞에 1바이트.
const TAG_SCALAR: u8 = 0;
const TAG_OBJECT: u8 = 1;
const TAG_ARRAY: u8 = 2;

// field ref 출처 태그(BYTECODE.md #4 <REF>). ref마다 앞에 1바이트.
const TAG_SCOPE: u8 = 0;
const TAG_CONST: u8 = 1;
const TAG_RAW: u8 = 2;
const TAG_EXPR: u8 = 3;

// 그래프 섹션 항목의 input_count가 이 값이면 삼항이다. 계산 식의 입력은 자기보다 번호가 작은 식이라
// 많아야 254개여서 겹치지 않는다(BYTECODE.md #4 expr_inputs).
const TERNARY_INPUT_COUNT: u8 = 255;

#[derive(Debug, PartialEq, Eq)]
pub enum DecodeError {
    BadMagic,
    BadVersion(u16),
    UnexpectedEof,
    BadUtf8,
    BadConstTag(u8),
    BadTypeTag(u8),
    BadRefTag(u8),
}

// ---- 인코딩 ----

pub fn encode(m: &Module) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(MAGIC);
    put_u16(&mut out, VERSION);

    // 상수풀 - 엔트리마다 타입 태그 1바이트 + 타입별 payload.
    put_u16(&mut out, m.pool.len() as u16);
    for constant in m.pool.entries() {
        put_const(&mut out, constant);
    }

    // 타입 테이블(모듈 전역) - 엔트리마다 태그 1바이트 + 태그별 payload.
    put_u16(&mut out, m.types.len() as u16);
    for ty in &m.types {
        put_type(&mut out, ty);
    }

    // 컴포넌트 테이블
    put_u16(&mut out, m.defs.len() as u16);
    for def in &m.defs {
        put_u16(&mut out, def.name_const_index);
        put_u16(&mut out, def.props_type_ref);
        put_u32(&mut out, def.code_off);
        put_u32(&mut out, def.code_len);
        put_u16(&mut out, def.code_chunk.unwrap_or(MAIN_CODE));
        put_u16(&mut out, def.lazy_chunks.len() as u16);
        for chunk in &def.lazy_chunks {
            put_u16(&mut out, *chunk);
        }
        // 이벤트 테이블 (BYTECODE.md #4) - event_count, [(name_const_index, fields)]
        put_u16(&mut out, def.events.len() as u16);
        for event in &def.events {
            put_u16(&mut out, event.name_const_index);
            put_fields(&mut out, &event.fields);
        }
        // 컨텍스트 테이블 - context_count, [(name_const_index, fields)]. fields는 이벤트와 같은 인코딩.
        put_u16(&mut out, def.contexts.len() as u16);
        for context in &def.contexts {
            put_u16(&mut out, context.name_const_index);
            put_fields(&mut out, &context.fields);
        }
        put_exprs(&mut out, &def.exprs);
        put_expr_inputs(&mut out, &def.exprs);
    }

    // 코드
    put_u32(&mut out, m.code.len() as u32);
    out.extend_from_slice(&m.code);

    out
}

fn put_u16(out: &mut Vec<u8>, v: u16) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn put_u32(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn put_str(out: &mut Vec<u8>, s: &str) {
    put_u16(out, s.len() as u16);
    out.extend_from_slice(s.as_bytes());
}

/// 상수풀 엔트리: 타입 태그 1바이트 + payload. Str=u16 길이+UTF-8, Num=f64 8바이트(LE),
/// Bool=u8(0/1). 런타임은 태그로 뒤 바이트 해석을 정한다.
fn put_const(out: &mut Vec<u8>, c: &Const) {
    match c {
        Const::Str(s) => {
            out.push(TAG_STR);
            put_str(out, s);
        }
        Const::Num(n) => {
            out.push(TAG_NUM);
            out.extend_from_slice(&n.to_le_bytes());
        }
        Const::Bool(b) => {
            out.push(TAG_BOOL);
            out.push(*b as u8);
        }
    }
}

/// 타입 테이블 엔트리: 태그 1바이트 + payload. Scalar는 payload 없음, Object는 field_count +
/// [(name_const_index, type_ref)], Array는 elem_type_ref. type_ref로 자식을 가리켜 중첩/공유를
/// 표현(BYTECODE.md #4).
fn put_type(out: &mut Vec<u8>, t: &TypeEntry) {
    match t {
        TypeEntry::Scalar => out.push(TAG_SCALAR),
        TypeEntry::Object(fields) => {
            out.push(TAG_OBJECT);
            put_u16(out, fields.len() as u16);
            for (name, type_ref) in fields {
                put_u16(out, *name);
                put_u16(out, *type_ref);
            }
        }
        TypeEntry::Array(elem_type_ref) => {
            out.push(TAG_ARRAY);
            put_u16(out, *elem_type_ref);
        }
    }
}

/// 필드 목록을 쓴다 - field_count, [(name_const_index, type_ref, ref)]. 이벤트 payload와
/// 컨텍스트가 같은 인코딩을 공유한다.
fn put_fields(out: &mut Vec<u8>, fields: &[Field]) {
    put_u16(out, fields.len() as u16);
    for field in fields {
        put_u16(out, field.name_const_index);
        put_u16(out, field.type_ref);
        put_ref(out, &field.value);
    }
}

/// 표현식 테이블 - expr_count:u8, [(len:u8, code)]. Calc는 code(후위 표기 ExprOp)를, Ternary는
/// len 0을 쓴다. 둘 다 u8이라 넘치면 조용히 잘린다. 막는 자리는 codegen이지만(소스 위치를 짚어
/// 에러를 낸다) 여기까지 온 것은 이미 버그라 개발 중에 걸리게 둔다.
fn put_exprs(out: &mut Vec<u8>, exprs: &[ExprDef]) {
    debug_assert!(exprs.len() <= u8::MAX as usize, "표현식이 255개를 넘었다");
    out.push(exprs.len() as u8);
    for expr in exprs {
        match expr {
            ExprDef::Calc { code, .. } => {
                debug_assert!(
                    code.len() <= u8::MAX as usize,
                    "표현식 하나가 255바이트를 넘었다"
                );
                out.push(code.len() as u8);
                out.extend_from_slice(code);
            }
            ExprDef::Ternary { .. } => out.push(0),
        }
    }
}

/// 그래프 섹션 - entry_count:u8, [(expr_index:u8, input_count:u8, payload)]. 간선이 있는 식과
/// 삼항만 싣는다. input_count가 TERNARY_INPUT_COUNT면 삼항이고 payload는 피연산자 셋, 아니면
/// 계산 식이고 payload는 입력 식 번호 input_count개다.
fn put_expr_inputs(out: &mut Vec<u8>, exprs: &[ExprDef]) {
    let has_inputs = |expr: &ExprDef| match expr {
        ExprDef::Calc { inputs, .. } => !inputs.is_empty(),
        ExprDef::Ternary { .. } => true,
    };
    out.push(exprs.iter().filter(|expr| has_inputs(expr)).count() as u8);
    for (expr_index, expr) in exprs.iter().enumerate() {
        if !has_inputs(expr) {
            continue;
        }
        out.push(expr_index as u8);
        match expr {
            ExprDef::Calc { inputs, .. } => {
                out.push(inputs.len() as u8);
                out.extend_from_slice(inputs);
            }
            ExprDef::Ternary { cond, then, else_ } => {
                out.push(TERNARY_INPUT_COUNT);
                put_ternary_operand(out, cond);
                put_ternary_operand(out, then);
                put_ternary_operand(out, else_);
            }
        }
    }
}

/// 삼항 피연산자 하나 - `<REF>`의 tag 0(Scope), 1(Const), 3(Expr)과 같은 인코딩.
fn put_ternary_operand(out: &mut Vec<u8>, operand: &TernaryOperand) {
    match operand {
        TernaryOperand::Leaf(scope_index, offset) => {
            out.push(TAG_SCOPE);
            out.push(*scope_index);
            out.push(*offset);
        }
        TernaryOperand::Const(index) => {
            out.push(TAG_CONST);
            put_u16(out, *index);
        }
        TernaryOperand::Expr(index) => {
            out.push(TAG_EXPR);
            out.push(*index);
        }
    }
}

/// field ref 하나 - 태그 1바이트 + payload. Scope는 (scope_index, offset) 두 u8, Const/Raw는 u16,
/// Expr는 expr_index u8.
fn put_ref(out: &mut Vec<u8>, value: &FieldValue) {
    match value {
        FieldValue::Scope(scope_index, offset) => {
            out.push(TAG_SCOPE);
            out.push(*scope_index);
            out.push(*offset);
        }
        FieldValue::Const(index) => {
            out.push(TAG_CONST);
            put_u16(out, *index);
        }
        FieldValue::Raw(value) => {
            out.push(TAG_RAW);
            put_u16(out, *value);
        }
        FieldValue::Expr(index) => {
            out.push(TAG_EXPR);
            out.push(*index);
        }
    }
}

/// 청크 파일 하나 - 헤더와 코드 바이트(docs/lazy-load.draft.md). def를 나누는 정보는 메인 모듈의
/// 컴포넌트 테이블에 있다.
pub fn encode_chunk(code: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(4 + 2 + 4 + code.len());
    out.extend_from_slice(CHUNK_MAGIC);
    put_u16(&mut out, VERSION);
    put_u32(&mut out, code.len() as u32);
    out.extend_from_slice(code);
    out
}

// ---- 디코딩 ----

/// 청크 파일에서 코드 바이트를 꺼낸다(encode_chunk 대칭).
pub fn decode_chunk(bytes: &[u8]) -> Result<&[u8], DecodeError> {
    let mut r = Reader { bytes, pos: 0 };
    if r.take(4)? != CHUNK_MAGIC {
        return Err(DecodeError::BadMagic);
    }
    let version = r.u16()?;
    if version != VERSION {
        return Err(DecodeError::BadVersion(version));
    }
    let code_len = r.u32()? as usize;
    r.take(code_len)
}

pub fn decode(bytes: &[u8]) -> Result<Module, DecodeError> {
    let mut r = Reader { bytes, pos: 0 };

    if r.take(4)? != MAGIC {
        return Err(DecodeError::BadMagic);
    }
    let version = r.u16()?;
    if version != VERSION {
        return Err(DecodeError::BadVersion(version));
    }

    // 상수풀
    let pool_count = r.u16()?;
    let mut entries = Vec::with_capacity(pool_count as usize);
    for _ in 0..pool_count {
        entries.push(r.constant()?);
    }
    let pool = ConstPool::from_entries(entries);

    // 타입 테이블(모듈 전역)
    let type_count = r.u16()?;
    let mut types = Vec::with_capacity(type_count as usize);
    for _ in 0..type_count {
        types.push(read_type(&mut r)?);
    }

    // 컴포넌트 테이블
    let def_count = r.u16()?;
    let mut defs = Vec::with_capacity(def_count as usize);
    for _ in 0..def_count {
        let name_const_index = r.u16()?;
        let props_type_ref = r.u16()?;
        let code_off = r.u32()?;
        let code_len = r.u32()?;
        let code_chunk = match r.u16()? {
            MAIN_CODE => None,
            chunk => Some(chunk),
        };
        let lazy_chunk_count = r.u16()?;
        let mut lazy_chunks = Vec::with_capacity(lazy_chunk_count as usize);
        for _ in 0..lazy_chunk_count {
            lazy_chunks.push(r.u16()?);
        }
        let event_count = r.u16()?;
        let mut events = Vec::with_capacity(event_count as usize);
        for _ in 0..event_count {
            let name_const_index = r.u16()?;
            events.push(EventDef {
                name_const_index,
                fields: read_fields(&mut r)?,
            });
        }
        let context_count = r.u16()?;
        let mut contexts = Vec::with_capacity(context_count as usize);
        for _ in 0..context_count {
            let name_const_index = r.u16()?;
            contexts.push(ContextDef {
                name_const_index,
                fields: read_fields(&mut r)?,
            });
        }
        let exprs = read_exprs(&mut r)?;
        defs.push(CompDef {
            name_const_index,
            props_type_ref,
            code_off,
            code_len,
            code_chunk,
            lazy_chunks,
            events,
            contexts,
            exprs,
        });
    }

    // 코드
    let code_len = r.u32()? as usize;
    let code = r.take(code_len)?.to_vec();

    Ok(Module::new(pool, types, defs, code))
}

/// 타입 테이블 엔트리를 읽는다 - 태그 1바이트 + payload(put_type 대응). 알 수 없는 태그는 거부.
fn read_type(r: &mut Reader) -> Result<TypeEntry, DecodeError> {
    let tag = r.u8()?;
    match tag {
        TAG_SCALAR => Ok(TypeEntry::Scalar),
        TAG_OBJECT => {
            let field_count = r.u16()?;
            let mut fields = Vec::with_capacity(field_count as usize);
            for _ in 0..field_count {
                let name = r.u16()?;
                let type_ref = r.u16()?;
                fields.push((name, type_ref));
            }
            Ok(TypeEntry::Object(fields))
        }
        TAG_ARRAY => Ok(TypeEntry::Array(r.u16()?)),
        other => Err(DecodeError::BadTypeTag(other)),
    }
}

/// 필드 목록을 읽는다 - field_count, [(name_const_index, type_ref, ref)]. put_fields 대칭.
fn read_fields(r: &mut Reader) -> Result<Vec<Field>, DecodeError> {
    let field_count = r.u16()?;
    let mut fields = Vec::with_capacity(field_count as usize);
    for _ in 0..field_count {
        let name_const_index = r.u16()?;
        let type_ref = r.u16()?;
        let value = read_ref(r)?;
        fields.push(Field {
            name_const_index,
            type_ref,
            value,
        });
    }
    Ok(fields)
}

/// field ref 하나 - 태그 1바이트 + payload(put_ref 대칭). 알 수 없는 태그는 거부.
fn read_ref(r: &mut Reader) -> Result<FieldValue, DecodeError> {
    let tag = r.u8()?;
    match tag {
        TAG_SCOPE => Ok(FieldValue::Scope(r.u8()?, r.u8()?)),
        TAG_CONST => Ok(FieldValue::Const(r.u16()?)),
        TAG_RAW => Ok(FieldValue::Raw(r.u16()?)),
        TAG_EXPR => Ok(FieldValue::Expr(r.u8()?)),
        other => Err(DecodeError::BadRefTag(other)),
    }
}

/// 표현식 테이블과 그래프 섹션을 읽어 식마다 ExprDef 하나로 합친다(put_exprs, put_expr_inputs 대칭).
/// 그래프 섹션에 없는 식은 입력이 없는 계산 식이다.
fn read_exprs(r: &mut Reader) -> Result<Vec<ExprDef>, DecodeError> {
    let expr_count = r.u8()?;
    let mut exprs = Vec::with_capacity(expr_count as usize);
    for _ in 0..expr_count {
        let len = r.u8()? as usize;
        exprs.push(ExprDef::Calc {
            code: r.take(len)?.to_vec(),
            inputs: vec![],
        });
    }
    let entry_count = r.u8()?;
    for _ in 0..entry_count {
        let expr_index = r.u8()? as usize;
        let input_count = r.u8()?;
        // 항목의 식 번호는 컴파일러가 낸 것이라 표현식 테이블 안에 있다고 본다.
        let expr = &mut exprs[expr_index];
        match (input_count, expr) {
            (TERNARY_INPUT_COUNT, expr) => {
                *expr = ExprDef::Ternary {
                    cond: read_ternary_operand(r)?,
                    then: read_ternary_operand(r)?,
                    else_: read_ternary_operand(r)?,
                };
            }
            (_, ExprDef::Calc { inputs, .. }) => *inputs = r.take(input_count as usize)?.to_vec(),
            (_, ExprDef::Ternary { .. }) => unreachable!("표현식 테이블은 Calc로만 채웠다"),
        }
    }
    Ok(exprs)
}

/// 삼항 피연산자 하나(put_ternary_operand 대칭). 알 수 없는 태그는 BadRefTag로 거부.
fn read_ternary_operand(r: &mut Reader) -> Result<TernaryOperand, DecodeError> {
    let tag = r.u8()?;
    match tag {
        TAG_SCOPE => Ok(TernaryOperand::Leaf(r.u8()?, r.u8()?)),
        TAG_CONST => Ok(TernaryOperand::Const(r.u16()?)),
        TAG_EXPR => Ok(TernaryOperand::Expr(r.u8()?)),
        other => Err(DecodeError::BadRefTag(other)),
    }
}

struct Reader<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], DecodeError> {
        let end = self.pos.checked_add(n).ok_or(DecodeError::UnexpectedEof)?;
        let slice = self
            .bytes
            .get(self.pos..end)
            .ok_or(DecodeError::UnexpectedEof)?;
        self.pos = end;
        Ok(slice)
    }

    fn u16(&mut self) -> Result<u16, DecodeError> {
        let b = self.take(2)?;
        Ok(u16::from_le_bytes([b[0], b[1]]))
    }

    fn u32(&mut self) -> Result<u32, DecodeError> {
        let b = self.take(4)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn u8(&mut self) -> Result<u8, DecodeError> {
        Ok(self.take(1)?[0])
    }

    fn f64(&mut self) -> Result<f64, DecodeError> {
        let b = self.take(8)?;
        Ok(f64::from_le_bytes([
            b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
        ]))
    }

    fn string(&mut self) -> Result<String, DecodeError> {
        let len = self.u16()? as usize;
        let b = self.take(len)?;
        std::str::from_utf8(b)
            .map(|s| s.to_string())
            .map_err(|_| DecodeError::BadUtf8)
    }

    /// 상수풀 엔트리: 태그 1바이트로 타입을 정하고 payload를 읽는다(put_const의 역).
    fn constant(&mut self) -> Result<Const, DecodeError> {
        match self.u8()? {
            TAG_STR => Ok(Const::Str(self.string()?)),
            TAG_NUM => Ok(Const::Num(self.f64()?)),
            TAG_BOOL => Ok(Const::Bool(self.u8()? != 0)),
            other => Err(DecodeError::BadConstTag(other)),
        }
    }
}
