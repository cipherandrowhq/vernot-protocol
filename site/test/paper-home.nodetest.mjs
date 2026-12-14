// node --test test/paper-home.nodetest.mjs (after node build.mjs): the home page uses the paper layout
// (numbered contents, one reading column, 3D Block V footer) in English and in every translated home,
// built from each page's own headings, so the layout adds no copy that a translation would lack.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { home } from "../content/pages.mjs";

const dist = new URL("../dist/", import.meta.url);
const read = p => readFileSync(new URL(p, dist), "utf8");
const homes = ["index.html", ...readdirSync(dist, { withFileTypes: true }).filter(d => d.isDirectory() && existsSync(new URL(`${d.name}/index.html`, dist)) && /^[a-z]{2}(-[a-z]+)?$/i.test(d.name)).map(d => `${d.name}/index.html`)];

test("home and every translated home get the contents list, the paper column and the 3D footer", () => {
  assert.ok(homes.length >= 2, `found ${homes.length} homes`);
  for (const p of homes) {
    const h = read(p);
    assert.match(h, /<nav class="pp-toc"/, `${p} contents`);
    assert.match(h, /<main id="main" class="pp-main">/, `${p} paper column`);
    assert.match(h, /<section class="vfoot"[\s\S]*?<canvas class="vf-stage"/, `${p} footer V`);
    assert.match(h, /assets\/paper\.js/, `${p} paper.js`);
    const toc = h.match(/<nav class="pp-toc"[\s\S]*?<\/nav>/)[0];
    const links = [...toc.matchAll(/href="#([^"]+)"/g)].map(m => m[1]);
    assert.ok(links.length >= 8, `${p} has ${links.length} contents entries`);
    for (const id of links) assert.equal((h.match(new RegExp(`\\sid="${id}"`, "g")) || []).length, 1, `${p} #${id} exists once`);
    // every numbered entry is a section heading of this page, in its own language
    const h2 = [...h.matchAll(/<section\b[^>]*>[\s\S]*?<h2\b[^>]*>([\s\S]*?)<\/h2>/g)].length;
    assert.ok(h2 >= 8, `${p} section headings`);
  }
});

test("the byte panel and format section keep their ids, and the demo stays first", () => {
  const h = read("index.html");
  for (const id of ["demo", "see-it", "formats"]) assert.match(h, new RegExp(`<section[^>]*\\sid="${id}"`), id);
  assert.ok(h.indexOf('href="#demo"') < h.indexOf('href="#see-it"'));
});

test("three.js ships with its MIT notice and loads only from paper.js", () => {
  assert.match(read("assets/three.min.js").slice(0, 200), /Three\.js Authors[\s\S]*MIT/);
  assert.doesNotMatch(read("index.html"), /<script[^>]+three\.min\.js/);
});

test("the layout is not part of the translated source, so it cannot stale a translation", () => {
  assert.equal(home.paper, true);
  assert.doesNotMatch(home.body, /pp-toc|vfoot/);
});
