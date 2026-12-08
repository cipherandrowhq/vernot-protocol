// node --test test/docs-layout.nodetest.mjs (after node build.mjs): docs pages carry copy page,
// "On this page" and a Markdown twin; the header search has an index to load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { PAGES } from "../content/pages.mjs";

const dist = new URL("../dist/", import.meta.url);
const read = p => readFileSync(new URL(p, dist), "utf8");

test("every docs page has Copy page, On this page and a .md twin", () => {
  for (const p of PAGES.filter(p => p.side)) {
    const h = read(p.path);
    assert.match(h, /class="page-tools"/, `${p.path} copy page`);
    const ids = [...h.matchAll(/<h2[^>]*\sid="([^"]+)"/g)].map(m => m[1]);
    if (ids.length >= 2) {
      assert.match(h, /class="toc-side"/, `${p.path} On this page`);
      for (const id of ids) assert.ok(h.includes(`href="#${id}"`), `${p.path} toc links #${id}`);
    }
    assert.equal(new Set(ids).size, ids.length, `${p.path} duplicate heading ids`);
    const md = p.path.replace(/\.html$/, ".md");
    assert.ok(existsSync(new URL(md, dist)), `${md} missing`);
    assert.match(read(md), /^# \S/m, `${md} has a title`);
  }
});

test("header search has an index covering docs and blog", () => {
  const idx = JSON.parse(read("search.json"));
  assert.ok(idx.some(d => d.p === "quickstart.html") && idx.some(d => d.p.startsWith("blog/")));
  for (const d of idx) assert.ok(!/__CRUMBS__|__FAQ__/.test(d.x), `${d.p} leaks a placeholder`);
  assert.match(read("index.html"), /class="search-btn"/);
});

test("vernot.dev header does not name Cipher & Row; the footer carries the stacked logo", () => {
  const h = read("index.html");
  const head = h.slice(h.indexOf('<header class="site-head">'), h.indexOf("</header>"));
  assert.ok(!/Cipher/.test(head), "header mentions Cipher & Row");
  const hero = h.slice(h.indexOf('class="band h-hero"'), h.indexOf('class="h-works"'));
  assert.ok(!/Cipher/.test(hero), "hero mentions Cipher & Row");
  assert.match(h, /class="foot-cr"[^>]*>[\s\S]*?cr-logo\.svg/);
});
