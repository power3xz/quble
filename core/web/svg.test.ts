// SVG 요소가 SVG 네임스페이스로 만들어지는지 본다.
//
// 네임스페이스가 틀려도(`createElement("path")`로 만들어도) innerHTML 문자열은 같아서 ssr-match가
// 못 잡는다 - namespaceURI를 직접 확인한다. `svg` 안의 `a`는 SVG 요소이고 밖의 `a`는 HTML 요소다.

import assert from "node:assert/strict";
import { before, test } from "node:test";
import { compile } from "./runtime.ts";
import { buildFixture } from "./test-helpers/build.ts";
import { mount } from "./test-helpers/dom.ts";
import { renderSsr } from "./test-helpers/ssr.ts";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";

let qubb: Uint8Array;
before(() => {
  qubb = buildFixture("svg_basic");
});

const run = (r: number, on: boolean) => {
  const inst = compile(qubb)(0)({ r, on }, {} as never);
  return mount(inst);
};

const namespaceOf = (host: HTMLElement, selector: string) => host.querySelector(selector)?.namespaceURI;

test("svg와 그 자손이 SVG 네임스페이스로 만들어진다", () => {
  const host = run(5, true);

  for (const selector of [".icon", ".dot", ".svg-a", ".shape", ".grad", ".stop"]) {
    assert.equal(namespaceOf(host, selector), SVG_NAMESPACE, selector);
  }
});

test("@if 가지 안의 SVG 요소도 SVG 네임스페이스로 만들어진다", () => {
  const host = run(5, true);

  assert.equal(namespaceOf(host, ".box"), SVG_NAMESPACE);
});

test("svg 밖의 a와 div는 HTML 네임스페이스다", () => {
  const host = run(5, true);

  assert.equal(namespaceOf(host, ".html-a"), HTML_NAMESPACE);
  assert.equal(host.firstElementChild?.namespaceURI, HTML_NAMESPACE);
});

// resume은 SSR HTML을 브라우저 파서가 만든 노드를 그대로 쓴다 - 파서가 CSR과 같은 네임스페이스를 주는지 본다.
test("SSR HTML을 파싱해도 CSR과 같은 네임스페이스가 된다", () => {
  const host = document.createElement("div");
  host.innerHTML = renderSsr("svg_basic", [], { r: 5, on: true }).html;

  for (const selector of [".icon", ".dot", ".svg-a", ".shape", ".box", ".grad", ".stop"]) {
    assert.equal(namespaceOf(host, selector), SVG_NAMESPACE, selector);
  }
  assert.equal(namespaceOf(host, ".html-a"), HTML_NAMESPACE);
  assert.equal(host.querySelector(".icon")?.getAttribute("viewBox"), "0 0 24 24");
});

test("속성 이름의 대소문자가 유지되고 동적 속성이 걸린다", () => {
  const host = run(5, false);

  assert.equal(host.querySelector(".icon")?.getAttribute("viewBox"), "0 0 24 24");
  assert.equal(host.querySelector(".dot")?.getAttribute("r"), "5");
});
