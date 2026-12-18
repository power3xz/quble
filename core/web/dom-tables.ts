// qubb 상수풀이 인덱스로 가리키는 DOM 이름 표와 동적 속성 설정. 포맷은 core/BYTECODE.md.

export const TAGS = [
  "div",
  "span",
  "p",
  "h1",
  "h2",
  "h3",
  "a",
  "ul",
  "li",
  "button",
  "article",
  "img",
  "section",
  "header",
  "footer",
  "nav",
  "main",
  "aside",
  "label",
  "input",
  "em",
  "b",
  "strong",
  "i",
  "small",
  "code",
  "pre",
  "h4",
  "h5",
  "h6",
  "br",
  "hr",
  "ol",
  "dl",
  "dt",
  "dd",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "form",
  "textarea",
  "select",
  "option",
  "figure",
  "figcaption",
  "time",
  "blockquote",
  "video",
  "audio",
  "canvas",
] as const;

// ELEM_OPEN_SVG의 operand가 가리키는 SVG 태그 표. HTML 표와 ID 공간이 따로다.
// core/crates/bytecode/src/tags.rs의 SVG_TAGS와 같아야 한다.
export const SVG_TAGS = [
  "svg",
  "g",
  "defs",
  "symbol",
  "use",
  "path",
  "circle",
  "ellipse",
  "rect",
  "line",
  "polyline",
  "polygon",
  "text",
  "tspan",
  "textPath",
  "image",
  "a",
  "title",
  "desc",
  "linearGradient",
  "radialGradient",
  "stop",
  "pattern",
  "clipPath",
  "mask",
  "marker",
  "filter",
  "feBlend",
  "feColorMatrix",
  "feComponentTransfer",
  "feComposite",
  "feConvolveMatrix",
  "feDiffuseLighting",
  "feDisplacementMap",
  "feDistantLight",
  "feDropShadow",
  "feFlood",
  "feFuncA",
  "feFuncB",
  "feFuncG",
  "feFuncR",
  "feGaussianBlur",
  "feImage",
  "feMerge",
  "feMergeNode",
  "feMorphology",
  "feOffset",
  "fePointLight",
  "feSpecularLighting",
  "feSpotLight",
  "feTile",
  "feTurbulence",
  "animate",
  "animateMotion",
  "animateTransform",
  "set",
  "mpath",
] as const;
export const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

export const ATTRS = [
  "class",
  "id",
  "src",
  "alt",
  "href",
  "type",
  "name",
  "value",
  "title",
  "style",
  "placeholder",
  "for",
  "disabled",
  "checked",
  "readonly",
  "required",
  "rel",
  "target",
  "width",
  "height",
  "colspan",
  "rowspan",
  "role",
  "tabindex",
  "datetime",
  "controls",
] as const;
// 전역 DOM 이벤트 테이블(BYTECODE.md #2). BIND_EVENT의 event_type. Rust dom_events.rs와 동일 순서.
export const DOM_EVENTS = [
  "click",
  "input",
  "change",
  "submit",
  "focus",
  "blur",
  "keydown",
  "keyup",
  "mousedown",
  "mouseup",
  "mouseenter",
  "mouseleave",
  "scroll",
] as const;

// URL을 받는 속성. 값이 javascript: 스킴이면 이동/제출 때 그 스크립트가 실행된다.
const URL_ATTRS = new Set(["href", "src", "action", "formaction"]);
// 브라우저는 스킴 앞의 공백/제어 문자(U+0000~U+0020)와 스킴 안의 탭/개행을 무시하고 읽는다.
// biome-ignore lint/suspicious/noControlCharactersInRegex: 브라우저가 무시하는 제어 문자를 그대로 걷어내야 한다
const SCHEME_LEADING = /^[\u0000- ]+/;
const SCHEME_INNER = /[\t\n\r]/g;

// HTML bool 속성. 값과 상관없이 속성이 붙어 있으면 켜진 것으로 본다 - "false"를 기록하면 켜진다.
// core/crates/renderer의 BOOL_ATTRS와 같다.
const BOOL_ATTRS = new Set([
  "allowfullscreen",
  "async",
  "autofocus",
  "autoplay",
  "checked",
  "controls",
  "default",
  "defer",
  "disabled",
  "formnovalidate",
  "hidden",
  "inert",
  "ismap",
  "itemscope",
  "loop",
  "multiple",
  "muted",
  "nomodule",
  "novalidate",
  "open",
  "playsinline",
  "readonly",
  "required",
  "reversed",
  "selected",
]);

// 동적 속성 값을 단다. URL 속성에 javascript: 값이 오면 달지 않고 있던 속성도 지운다(XSS 차단).
// bool 속성에 bool 값이 오면 false는 속성을 지우고 true는 빈 값으로 단다. 그 밖의 속성은 bool도
// "true"/"false" 문자열로 단다(aria-expanded처럼 "false"가 뜻을 갖는다).
export const setAttributeSafely = (el: HTMLElement, name: string, value: unknown): void => {
  if (typeof value === "boolean" && BOOL_ATTRS.has(name)) {
    if (value) {
      el.setAttribute(name, "");
    } else {
      el.removeAttribute(name);
    }
    return;
  }
  if (
    URL_ATTRS.has(name) &&
    typeof value === "string" &&
    value.replace(SCHEME_LEADING, "").replace(SCHEME_INNER, "").toLowerCase().startsWith("javascript:")
  ) {
    el.removeAttribute(name);
    return;
  }
  el.setAttribute(name, value as string);
};
