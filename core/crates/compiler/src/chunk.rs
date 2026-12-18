//! 청크 나누기 - def마다 코드를 메인에 둘지 어느 청크에 둘지 정한다(docs/lazy-load.draft.md "청크 나누기").
//!
//! 루트(def 0)에서 일반 호출만 따라가 도달하는 def는 메인이다. 나머지 중 lazy 호출의 대상(lazy 루트)에서
//! 도달하는 def는 "자기에게 도달하는 lazy 루트의 집합"이 같은 것끼리 청크 하나로 묶는다. 어느 쪽으로도
//! 도달하지 않는 def(엔트리 파일의 다른 컴포넌트)는 메인에 남긴다.

use std::collections::HashMap;

use crate::ast::Node;
use crate::flatten::FlatComp;

/// def마다 코드가 있는 곳과 받을 청크. 인덱스 = def ID.
pub struct ChunkPlan {
    /// None이면 메인, Some(k)면 k번 청크.
    pub code_chunk: Vec<Option<u16>>,
    /// lazy 루트가 그려지기 전에 받을 청크들. 코드가 청크에 있는 lazy 루트에서만 비어 있지 않다.
    pub lazy_chunks: Vec<Vec<u16>>,
    pub chunk_count: u16,
}

/// 호출 그래프를 따라 청크를 나눈다. 청크 번호는 각 청크에서 가장 작은 def ID 순이라 같은 입력이면 같게 나온다.
pub fn plan_chunks(comps: &[FlatComp]) -> ChunkPlan {
    let id_of: HashMap<&str, usize> = comps
        .iter()
        .enumerate()
        .map(|(id, fc)| (fc.comp.name.as_str(), id))
        .collect();
    // calls[id] = (부르는 def ID, lazy 호출인가). 없는 이름은 codegen이 에러를 내므로 여기서는 건너뛴다.
    let calls: Vec<Vec<(usize, bool)>> = comps
        .iter()
        .map(|fc| {
            let mut names = Vec::new();
            collect_calls(&fc.comp.template, &mut names);
            names
                .into_iter()
                .filter_map(|name| {
                    let lazy = fc.lazy_names.iter().any(|n| n == name);
                    id_of.get(name).map(|&id| (id, lazy))
                })
                .collect()
        })
        .collect();

    let count = comps.len();
    let mut in_main = vec![false; count];
    if count > 0 {
        mark_eager(0, &calls, &mut in_main, &|_| false);
    }

    // reached_by[id] = 그 def에 일반 호출로 도달하는 lazy 루트들(오름차순). lazy 루트는 자기 자신도 든다.
    let mut reached_by: Vec<Vec<usize>> = vec![Vec::new(); count];
    let is_lazy_root = |id: usize| {
        !in_main[id] && calls.iter().flatten().any(|&(callee, lazy)| lazy && callee == id)
    };
    for root in (0..count).filter(|&id| is_lazy_root(id)) {
        let mut reached = vec![false; count];
        mark_eager(root, &calls, &mut reached, &|id| in_main[id]);
        for (id, hit) in reached.into_iter().enumerate() {
            if hit {
                reached_by[id].push(root);
            }
        }
    }

    // 도달 집합이 같은 def끼리 청크 하나. def ID 오름차순으로 처음 나온 집합부터 번호를 매긴다.
    let mut chunk_of_set: HashMap<&[usize], u16> = HashMap::new();
    let mut code_chunk = vec![None; count];
    for id in 0..count {
        if in_main[id] || reached_by[id].is_empty() {
            continue;
        }
        let next = chunk_of_set.len() as u16;
        code_chunk[id] = Some(*chunk_of_set.entry(&reached_by[id]).or_insert(next));
    }

    // lazy 루트가 받을 청크 = 자기를 원소로 가진 집합의 청크 전부.
    let mut lazy_chunks = vec![Vec::new(); count];
    for (set, &chunk) in &chunk_of_set {
        for &root in set.iter() {
            lazy_chunks[root].push(chunk);
        }
    }
    for chunks in &mut lazy_chunks {
        chunks.sort_unstable();
    }

    ChunkPlan {
        code_chunk,
        lazy_chunks,
        chunk_count: chunk_of_set.len() as u16,
    }
}

/// start에서 일반 호출만 따라가며 닿는 def를 marked에 표시한다. stop이 참인 def에서는 멈춘다(표시하지 않는다).
fn mark_eager(
    start: usize,
    calls: &[Vec<(usize, bool)>],
    marked: &mut [bool],
    stop: &dyn Fn(usize) -> bool,
) {
    let mut stack = vec![start];
    while let Some(id) = stack.pop() {
        if marked[id] || stop(id) {
            continue;
        }
        marked[id] = true;
        for &(callee, lazy) in &calls[id] {
            if !lazy {
                stack.push(callee);
            }
        }
    }
}

/// 템플릿에서 부르는 컴포넌트 이름을 모은다. 분기, 반복, 컨텍스트 안과 슬롯 콘텐츠 안도 본다 - 슬롯 콘텐츠는
/// 채우는 쪽 def의 코드라 그 def의 호출이다.
fn collect_calls<'a>(nodes: &'a [Node], out: &mut Vec<&'a str>) {
    for node in nodes {
        match node {
            Node::Element { children, .. } => collect_calls(children, out),
            Node::Component { name, contents, .. } => {
                out.push(&name.name);
                for content in contents {
                    collect_calls(&content.nodes, out);
                }
            }
            Node::If { then, else_, .. } => {
                collect_calls(then, out);
                collect_calls(else_, out);
            }
            Node::For { body, .. } => collect_calls(body, out),
            Node::With { children, .. } => collect_calls(children, out),
            Node::Text(_) | Node::Interpolation(_) | Node::SlotPlaceholderDef { .. } => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::{compile_src, CompileOutput};
    use bytecode::{decode, decode_chunk, Const, Module};

    /// entry 소스와 경로->소스 목록으로 컴파일한다. use의 경로 문자열을 그대로 키로 찾는다.
    fn compile_files(entry: &str, files: &[(&str, &str)]) -> CompileOutput {
        let loader = |_base: &str, target: &str| {
            files
                .iter()
                .find(|(p, _)| *p == target)
                .map(|(p, s)| (p.to_string(), s.to_string()))
        };
        match compile_src("entry", entry, &loader) {
            Ok(out) => out,
            Err(e) => panic!("컴파일 실패: {e:?}"),
        }
    }

    /// def ID 순의 (이름, code_chunk, lazy_chunks).
    fn defs_of(module: &Module) -> Vec<(String, Option<u16>, Vec<u16>)> {
        (0..)
            .map_while(|id| module.def(id))
            .map(|def| {
                let name = match module.pool.get(def.name_const_index) {
                    Some(Const::Str(s)) => s.clone(),
                    other => panic!("컴포넌트명이 문자열이 아니다: {other:?}"),
                };
                (name, def.code_chunk, def.lazy_chunks.clone())
            })
            .collect()
    }

    /// k번 청크에 든 def 이름들(정렬).
    fn members(module: &Module, chunk: u16) -> Vec<String> {
        let mut names: Vec<String> = defs_of(module)
            .into_iter()
            .filter(|(_, c, _)| *c == Some(chunk))
            .map(|(n, _, _)| n)
            .collect();
        names.sort();
        names
    }

    /// 그 def가 든 청크의 def 이름들. 메인이면 None.
    fn chunk_of(module: &Module, name: &str) -> Option<Vec<String>> {
        let (_, chunk, _) = defs_of(module).into_iter().find(|(n, _, _)| n == name)?;
        chunk.map(|k| members(module, k))
    }

    /// 그 def를 그리기 전에 받을 청크들을 청크마다 def 이름 목록으로(바깥도 정렬).
    fn received(module: &Module, name: &str) -> Vec<Vec<String>> {
        let (_, _, lazy) = defs_of(module)
            .into_iter()
            .find(|(n, _, _)| n == name)
            .unwrap_or_else(|| panic!("{name} 없음"));
        let mut lists: Vec<Vec<String>> = lazy.iter().map(|k| members(module, *k)).collect();
        lists.sort();
        lists
    }

    fn names(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    /// 주어진 컴포넌트들을 차례로 부르는 컴포넌트 하나. 부를 것이 없으면 자기 이름을 텍스트로 낸다(빈 자식 블록은 문법 에러).
    fn comp(name: &str, calls: &[&str]) -> String {
        let body: String = match calls {
            [] => format!(r#""{name}""#),
            _ => calls.iter().map(|c| format!("{c}( /) ")).collect(),
        };
        format!("component {name} {{ template {{ div() {{ {body} }} }} }}")
    }

    /// use 줄들 + 컴포넌트 하나짜리 파일.
    fn file(uses: &[&str], name: &str, calls: &[&str]) -> String {
        let mut src: String = uses.iter().map(|u| format!("{u}\n")).collect();
        src.push_str(&comp(name, calls));
        src
    }

    /// 1. L1과 L2가 A를 공유하면 A는 공유 청크로 가고 둘 다 그 청크를 받는다.
    #[test]
    fn shared_child_goes_to_shared_chunk() {
        let entry = file(
            &[r#"use lazy L1 from "./l1""#, r#"use lazy L2 from "./l2""#],
            "Root",
            &["L1", "L2"],
        );
        let l1 = file(&[r#"use A from "./a""#], "L1", &["A"]);
        let l2 = file(&[r#"use A from "./a""#], "L2", &["A"]);
        let a = comp("A", &[]);
        let out = compile_files(&entry, &[("./l1", &l1), ("./l2", &l2), ("./a", &a)]);
        let m = decode(&out.bytecode).unwrap();
        assert_eq!(out.chunks.len(), 3);
        assert_eq!(chunk_of(&m, "Root"), None);
        assert_eq!(chunk_of(&m, "L1"), Some(names(&["L1"])));
        assert_eq!(chunk_of(&m, "A"), Some(names(&["A"])));
        assert_eq!(received(&m, "L1"), [names(&["A"]), names(&["L1"])]);
        assert_eq!(received(&m, "L2"), [names(&["A"]), names(&["L2"])]);
        // 하위 def는 받을 청크가 없다 - lazy 루트가 받아 둔다.
        assert!(received(&m, "A").is_empty());
    }

    /// 2. A를 일반 컴포넌트 B도 부르면 A는 메인이다.
    #[test]
    fn child_reached_from_main_stays_in_main() {
        let entry = file(
            &[r#"use lazy L1 from "./l1""#, r#"use lazy L2 from "./l2""#, r#"use B from "./b""#],
            "Root",
            &["L1", "L2", "B"],
        );
        let l1 = file(&[r#"use A from "./a""#], "L1", &["A"]);
        let l2 = file(&[r#"use A from "./a""#], "L2", &["A"]);
        let b = file(&[r#"use A from "./a""#], "B", &["A"]);
        let a = comp("A", &[]);
        let out = compile_files(
            &entry,
            &[("./l1", &l1), ("./l2", &l2), ("./b", &b), ("./a", &a)],
        );
        let m = decode(&out.bytecode).unwrap();
        assert_eq!(out.chunks.len(), 2);
        assert_eq!(chunk_of(&m, "A"), None);
        assert_eq!(received(&m, "L1"), [names(&["L1"])]);
        assert_eq!(received(&m, "L2"), [names(&["L2"])]);
    }

    /// 3. 한 파일은 use lazy, 다른 파일은 use로 같은 컴포넌트를 가져오면 메인이다.
    #[test]
    fn mixed_import_of_same_component_stays_in_main() {
        let entry = file(
            &[r#"use lazy C from "./c""#, r#"use D from "./d""#],
            "Root",
            &["C", "D"],
        );
        let d = file(&[r#"use C from "./c""#], "D", &["C"]);
        let c = comp("C", &[]);
        let out = compile_files(&entry, &[("./c", &c), ("./d", &d)]);
        let m = decode(&out.bytecode).unwrap();
        assert!(out.chunks.is_empty());
        assert_eq!(chunk_of(&m, "C"), None);
        assert!(received(&m, "C").is_empty());
    }

    /// 4. use lazy가 없으면 청크가 없고 모든 def가 메인이다.
    #[test]
    fn no_lazy_no_chunks() {
        let entry = file(&[r#"use A from "./a""#], "Root", &["A"]);
        let a = comp("A", &[]);
        let out = compile_files(&entry, &[("./a", &a)]);
        let m = decode(&out.bytecode).unwrap();
        assert!(out.chunks.is_empty());
        assert!(defs_of(&m).iter().all(|(_, c, l)| c.is_none() && l.is_empty()));
    }

    // 5~7번 프로그램. (entry, 파일들)을 eager/lazy 두 벌로 만든다 - lazy=false면 use lazy를 use로 바꾼다.
    type Program = (String, Vec<(&'static str, String)>);

    fn lazy_use(lazy: bool, name: &str, path: &str) -> String {
        let kw = if lazy { "use lazy" } else { "use" };
        format!(r#"{kw} {name} from "{path}""#)
    }

    /// 5. Root -> A -lazy-> L1 -> B -lazy-> L2 -> C -> D
    fn alternating(lazy: bool) -> Program {
        let entry = file(&[r#"use A from "./a""#], "Root", &["A"]);
        let a = file(&[&lazy_use(lazy, "L1", "./l1")], "A", &["L1"]);
        let l1 = file(&[r#"use B from "./b""#], "L1", &["B"]);
        let b = file(&[&lazy_use(lazy, "L2", "./l2")], "B", &["L2"]);
        let l2 = file(&[r#"use C from "./c""#], "L2", &["C"]);
        let c = file(&[r#"use D from "./d""#], "C", &["D"]);
        let d = comp("D", &[]);
        (
            entry,
            vec![("./a", a), ("./l1", l1), ("./b", b), ("./l2", l2), ("./c", c), ("./d", d)],
        )
    }

    /// 6. Root -lazy-> L1 -> X, L1 -lazy-> L2 -> X
    fn outer_inner_share(lazy: bool) -> Program {
        let entry = file(&[&lazy_use(lazy, "L1", "./l1")], "Root", &["L1"]);
        let l1 = file(
            &[r#"use X from "./x""#, &lazy_use(lazy, "L2", "./l2")],
            "L1",
            &["X", "L2"],
        );
        let l2 = file(&[r#"use X from "./x""#], "L2", &["X"]);
        let x = comp("X", &[]);
        (entry, vec![("./l1", l1), ("./l2", l2), ("./x", x)])
    }

    /// 7. Root -lazy-> L1 -> L2 -> Y, Root -lazy-> L2 (L1 파일은 L2를 일반 use로 가져온다)
    fn lazy_root_called_inside_lazy(lazy: bool) -> Program {
        let entry = file(
            &[&lazy_use(lazy, "L1", "./l1"), &lazy_use(lazy, "L2", "./l2")],
            "Root",
            &["L1", "L2"],
        );
        let l1 = file(&[r#"use L2 from "./l2""#], "L1", &["L2"]);
        let l2 = file(&[r#"use Y from "./y""#], "L2", &["Y"]);
        let y = comp("Y", &[]);
        (entry, vec![("./l1", l1), ("./l2", l2), ("./y", y)])
    }

    fn compile_program((entry, files): &Program) -> CompileOutput {
        let files: Vec<(&str, &str)> = files.iter().map(|(p, s)| (*p, s.as_str())).collect();
        compile_files(entry, &files)
    }

    #[test]
    fn alternating_eager_and_lazy_levels() {
        let out = compile_program(&alternating(true));
        let m = decode(&out.bytecode).unwrap();
        assert_eq!(out.chunks.len(), 2);
        assert_eq!(chunk_of(&m, "Root"), None);
        assert_eq!(chunk_of(&m, "A"), None);
        assert_eq!(chunk_of(&m, "L1"), Some(names(&["B", "L1"])));
        assert_eq!(chunk_of(&m, "L2"), Some(names(&["C", "D", "L2"])));
        assert_eq!(received(&m, "L1"), [names(&["B", "L1"])]);
        assert_eq!(received(&m, "L2"), [names(&["C", "D", "L2"])]);
    }

    #[test]
    fn outer_and_inner_lazy_share_a_child() {
        let out = compile_program(&outer_inner_share(true));
        let m = decode(&out.bytecode).unwrap();
        assert_eq!(out.chunks.len(), 3);
        assert_eq!(chunk_of(&m, "X"), Some(names(&["X"])));
        assert_eq!(received(&m, "L1"), [names(&["L1"]), names(&["X"])]);
        assert_eq!(received(&m, "L2"), [names(&["L2"]), names(&["X"])]);
    }

    #[test]
    fn lazy_root_called_eagerly_inside_another_lazy() {
        let out = compile_program(&lazy_root_called_inside_lazy(true));
        let m = decode(&out.bytecode).unwrap();
        assert_eq!(out.chunks.len(), 2);
        assert_eq!(chunk_of(&m, "L1"), Some(names(&["L1"])));
        assert_eq!(chunk_of(&m, "L2"), Some(names(&["L2", "Y"])));
        assert_eq!(received(&m, "L1"), [names(&["L1"]), names(&["L2", "Y"])]);
        assert_eq!(received(&m, "L2"), [names(&["L2", "Y"])]);
    }

    /// 8. Root -> B -> M, Root -lazy-> L1 -> X -> M: M은 메인이고 L1 쪽은 M을 다시 받지 않는다.
    #[test]
    fn main_component_used_deep_inside_lazy() {
        let entry = file(
            &[r#"use B from "./b""#, r#"use lazy L1 from "./l1""#],
            "Root",
            &["B", "L1"],
        );
        let b = file(&[r#"use M from "./m""#], "B", &["M"]);
        let l1 = file(&[r#"use X from "./x""#], "L1", &["X"]);
        let x = file(&[r#"use M from "./m""#], "X", &["M"]);
        let mm = comp("M", &[]);
        let out = compile_files(
            &entry,
            &[("./b", &b), ("./l1", &l1), ("./x", &x), ("./m", &mm)],
        );
        let m = decode(&out.bytecode).unwrap();
        assert_eq!(out.chunks.len(), 1);
        assert_eq!(chunk_of(&m, "M"), None);
        assert_eq!(received(&m, "L1"), [names(&["L1", "X"])]);
    }

    /// 9. Root -lazy-> L1 -> Z, Root -> A -> B -> L1(일반 use): L1과 Z 모두 메인이다.
    #[test]
    fn lazy_component_reached_by_deep_eager_path_stays_in_main() {
        let entry = file(
            &[r#"use lazy L1 from "./l1""#, r#"use A from "./a""#],
            "Root",
            &["L1", "A"],
        );
        let a = file(&[r#"use B from "./b""#], "A", &["B"]);
        let b = file(&[r#"use L1 from "./l1""#], "B", &["L1"]);
        let l1 = file(&[r#"use Z from "./z""#], "L1", &["Z"]);
        let z = comp("Z", &[]);
        let out = compile_files(
            &entry,
            &[("./a", &a), ("./b", &b), ("./l1", &l1), ("./z", &z)],
        );
        let m = decode(&out.bytecode).unwrap();
        assert!(out.chunks.is_empty());
        assert!(defs_of(&m).iter().all(|(_, c, l)| c.is_none() && l.is_empty()));
    }

    /// 10. @if, @for, @with 안의 호출과 슬롯 콘텐츠 안의 호출도 lazy 호출로 잡힌다. 슬롯 콘텐츠는 채우는
    /// 쪽(Root) 파일의 use lazy를 따른다.
    #[test]
    fn calls_inside_directives_and_slot_contents_are_lazy() {
        let entry = r#"
            use lazy L1, L2, L3, L4 from "./l"
            use Card from "./card"
            component Root {
              props { show: bool }
              contexts { Area { k: "v" } }
              template {
                div() {
                  @if (show) { L1( /) }
                  @for (n of 2) { L2( /) }
                  @with Area { L3( /) }
                  Card() { L4( /) }
                }
              }
            }
        "#;
        let l = [comp("L1", &[]), comp("L2", &[]), comp("L3", &[]), comp("L4", &[])].join("\n");
        let card = "component Card { template { div() { @slot() } } }";
        let out = compile_files(entry, &[("./l", &l), ("./card", card)]);
        let m = decode(&out.bytecode).unwrap();
        assert_eq!(out.chunks.len(), 4);
        for name in ["L1", "L2", "L3", "L4"] {
            assert_eq!(received(&m, name), [names(&[name])], "{name}");
        }
        assert_eq!(chunk_of(&m, "Card"), None);
    }

    /// 11. 청크를 모두 넣으면 def마다 코드 바이트가 lazy 없이 컴파일한 것과 같다.
    #[test]
    fn installed_chunks_match_eager_code() {
        for program in [alternating, outer_inner_share, lazy_root_called_inside_lazy] {
            let eager = decode(&compile_program(&program(false)).bytecode).unwrap();
            let lazy_out = compile_program(&program(true));
            let mut lazy = decode(&lazy_out.bytecode).unwrap();
            assert!(!lazy_out.chunks.is_empty());
            for (k, chunk) in lazy_out.chunks.iter().enumerate() {
                lazy.install_chunk(k as u16, decode_chunk(chunk).unwrap());
            }
            let code_of = |m: &Module, id: u16| {
                let def = m.def(id).unwrap();
                assert_eq!(def.code_chunk, None);
                m.code[def.code_off as usize..(def.code_off + def.code_len) as usize].to_vec()
            };
            let count = defs_of(&eager).len() as u16;
            assert_eq!(defs_of(&lazy).len() as u16, count);
            for id in 0..count {
                assert_eq!(code_of(&lazy, id), code_of(&eager, id), "def {id}");
            }
        }
    }
}
