// node --test test/paper-pages.nodetest.mjs (after node build.mjs): every page other than home gets the paper
// look (PR 475): numbered sections that match a numbered contents list, posts with the home's contents column,
// and the 3D Block V footer band, without adding copy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PAGES } from "../content/pages.mjs";
import { POSTS } from "../content/posts.mjs";

const dist = new URL("../dist/", import.meta.url);
const read = p => readFileSync(new URL(p, dist), "utf8");
const nums = h => [...(h.match(/<ul class="num">([\s\S]*?)<\/ul>/)?.[1] ?? "").matchAll(/<span>(\d+)<\/span>/g)].map(m => +m[1]);

test("docs pages: a numbered contents list has one number per numbered heading, in order", () => {
  for (const p of PAGES.filter(p => p.side)) {
    const h = read(p.path), n = nums(h);
    const main = h.match(/<main id="main" class="doc( pp-num)?">/);
    assert.ok(main, `${p.path} main`);
    if (!main[1]) { assert.equal(n.length, 0, `${p.path} unnumbered page lists numbers`); continue; }
    const heads = [...h.slice(h.indexOf('<main id="main"'), h.indexOf("</main>")).matchAll(/<h2(?![^>]*\bnonum\b)[\s>]/g)].length;
    assert.deepEqual(n, Array.from({ length: heads }, (_, i) => i + 1), `${p.path} numbers`);
  }
});

test("the spec, help and agent setup stay unnumbered", () => {
  for (const p of ["spec.html", "help.html", "agent-setup.html"]) assert.doesNotMatch(read(p), /class="doc pp-num"/, p);
});

test("docs pages with a contents list also get it as a disclosure for tablets and phones", () => {
  const h = read("security.html");
  assert.match(h, /<details class="toc-m"><summary>On this page<\/summary><ol class="num">/);
});

test("posts use the home layout and every page ends on the footer band", () => {
  const post = read(`blog/${POSTS.find(p => p.tldr).slug}.html`);
  assert.match(post, /<div class="pp pp-post">/);
  assert.match(post, /<h2 class="nonum"/);
  for (const p of ["quickstart.html", "checker.html", "blog/index.html", "404.html", "de/blog/index.html"]) {
    const h = read(p);
    assert.match(h, /<section class="vfoot"[\s\S]*?<canvas class="vf-stage"/, `${p} footer V`);
    assert.match(h, /assets\/paper\.css/, `${p} paper.css`);
    assert.match(h, /assets\/paper\.js/, `${p} paper.js`);
  }
});
