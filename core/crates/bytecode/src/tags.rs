//! 내장 HTML 태그 테이블. 파일에 직렬화되지 않고 코드에 고정된다(BYTECODE.md #2).
//! 예약 ID는 안정적이어야 하므로 **추가만, 재배치 금지**.

/// 인덱스 = 예약 태그 ID. HTML 태그 전부가 아니라 쓰는 것부터 넣었다.
const TAGS: &[&str] = &[
    "div",        // 0
    "span",       // 1
    "p",          // 2
    "h1",         // 3
    "h2",         // 4
    "h3",         // 5
    "a",          // 6
    "ul",         // 7
    "li",         // 8
    "button",     // 9
    "article",    // 10
    "img",        // 11
    "section",    // 12
    "header",     // 13
    "footer",     // 14
    "nav",        // 15
    "main",       // 16
    "aside",      // 17
    "label",      // 18
    "input",      // 19
    "em",         // 20
    "b",          // 21
    "strong",     // 22
    "i",          // 23
    "small",      // 24
    "code",       // 25
    "pre",        // 26
    "h4",         // 27
    "h5",         // 28
    "h6",         // 29
    "br",         // 30
    "hr",         // 31
    "ol",         // 32
    "dl",         // 33
    "dt",         // 34
    "dd",         // 35
    "table",      // 36
    "thead",      // 37
    "tbody",      // 38
    "tr",         // 39
    "th",         // 40
    "td",         // 41
    "form",       // 42
    "textarea",   // 43
    "select",     // 44
    "option",     // 45
    "figure",     // 46
    "figcaption", // 47
    "time",       // 48
    "blockquote", // 49
    "video",      // 50
    "audio",      // 51
    "canvas",     // 52
];

/// 태그 ID -> 태그명. 범위를 벗어나면 None.
pub fn tag_name(id: u16) -> Option<&'static str> {
    TAGS.get(id as usize).copied()
}

/// 태그명 -> 태그 ID. 내장 집합에 없으면 None.
pub fn tag_id(name: &str) -> Option<u16> {
    TAGS.iter().position(|&t| t == name).map(|i| i as u16)
}

/// SVG 태그 테이블. HTML 테이블과 ID 공간이 따로다(`ElemOpenSvg`의 operand). 추가만, 재배치 금지.
/// `foreignObject`(안쪽이 HTML로 돌아간다), `script`, `style`은 넣지 않는다.
const SVG_TAGS: &[&str] = &[
    "svg",                 // 0
    "g",                   // 1
    "defs",                // 2
    "symbol",              // 3
    "use",                 // 4
    "path",                // 5
    "circle",              // 6
    "ellipse",             // 7
    "rect",                // 8
    "line",                // 9
    "polyline",            // 10
    "polygon",             // 11
    "text",                // 12
    "tspan",               // 13
    "textPath",            // 14
    "image",               // 15
    "a",                   // 16
    "title",               // 17
    "desc",                // 18
    "linearGradient",      // 19
    "radialGradient",      // 20
    "stop",                // 21
    "pattern",             // 22
    "clipPath",            // 23
    "mask",                // 24
    "marker",              // 25
    "filter",              // 26
    "feBlend",             // 27
    "feColorMatrix",       // 28
    "feComponentTransfer", // 29
    "feComposite",         // 30
    "feConvolveMatrix",    // 31
    "feDiffuseLighting",   // 32
    "feDisplacementMap",   // 33
    "feDistantLight",      // 34
    "feDropShadow",        // 35
    "feFlood",             // 36
    "feFuncA",             // 37
    "feFuncB",             // 38
    "feFuncG",             // 39
    "feFuncR",             // 40
    "feGaussianBlur",      // 41
    "feImage",             // 42
    "feMerge",             // 43
    "feMergeNode",         // 44
    "feMorphology",        // 45
    "feOffset",            // 46
    "fePointLight",        // 47
    "feSpecularLighting",  // 48
    "feSpotLight",         // 49
    "feTile",              // 50
    "feTurbulence",        // 51
    "animate",             // 52
    "animateMotion",       // 53
    "animateTransform",    // 54
    "set",                 // 55
    "mpath",               // 56
];

/// SVG 태그 ID -> 태그명. 범위를 벗어나면 None.
pub fn svg_tag_name(id: u16) -> Option<&'static str> {
    SVG_TAGS.get(id as usize).copied()
}

/// SVG 태그명 -> SVG 태그 ID. SVG 집합에 없으면 None.
pub fn svg_tag_id(name: &str) -> Option<u16> {
    SVG_TAGS.iter().position(|&t| t == name).map(|i| i as u16)
}

/// HTML 테이블과 SVG 테이블에 모두 있는 태그명. HTML 안에도 SVG 안에도 놓일 수 있다.
pub const HTML_AND_SVG_TAGS: [&str; 1] = ["a"];
