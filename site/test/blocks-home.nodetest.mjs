// node --test test/blocks-home.nodetest.mjs (after node build.mjs): the home page uses the "Blocks" layout
// (Louis picked it 16 Dec 2026): a hero V drawn from the bytes of a message signed in the browser, full-width
// sections, and the 3D Block V footer, in English and in every translated home. Inner pages keep the journal
// layout (paper.css) with the Blocks type and buttons (blocks.css, loaded on every page).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { home } from "../content/pages.mjs";

const dist = new URL("../dist/", import.meta.url);
const read = p => readFileSync(new URL(p, dist), "utf8");
const homes = ["index.html", ...readdirSync(dist, { withFileTypes: true }).filter(d => d.isDirectory() && existsSync(new URL(`${d.name}/index.html`, dist)) && /^[a-z]{2}(-[a-z]+)?$/i.test(d.name)).map(d => `${d.name}/index.html`)];

test("home and every translated home get the Blocks hero, full-width sections and the 3D footer", () => {
  assert.ok(homes.length >= 1);
  for (const p of homes) {
    const h = read(p);
    assert.match(h, /<main id="main" class="bk-main">/, `${p} blocks main`);
    assert.doesNotMatch(h, /<nav class="pp-toc"/, `${p} no contents rail on the home`);
    assert.match(h, /<figure class="bk-v" data-bkv[\s\S]*?data-grid[\s\S]*?data-edit/, `${p} hero V`);
    assert.match(h, /assets\/checker\.js[\s\S]*assets\/bkhome\.js/, `${p} bkhome.js after checker.js`);
    assert.match(h, /<section class="vfoot"[\s\S]*?<canvas class="vf-stage"/, `${p} footer V`);
    assert.match(h, /assets\/paper\.js/, `${p} paper.js`);
    const main = h.slice(h.indexOf('<main id="main"'), h.indexOf("</main>"));
    assert.deepEqual([...main.matchAll(/<section\b[^>]*\sid="([^"]+)"/g)].map(m => m[1]), ["bytes", "see-it", "build", "live", "formats", "fit", "open"], `${p} sections in order`);
    assert.equal((main.match(/<h2\b/g) || []).length, 6, `${p} one heading a section`);
  }
});

test("the byte ruler, explorer and format section keep their ids, and the signed V comes first", () => {
  const h = read("index.html");
  for (const id of ["bytes", "see-it", "formats"]) assert.match(h, new RegExp(`<section[^>]*\\sid="${id}"`), id);
  assert.ok(h.indexOf("data-bkv") < h.indexOf('id="see-it"'));
});

// John, 22 Dec 2026: the home page was too long. The detail sits behind "Read more", closed until opened, and what a
// visitor reads before opening anything stays short. Put longer explanations on their own page.
test("the detail is behind Read more, and the home stays short", () => {
  for (const p of homes) assert.equal((read(p).match(/<details class="fold" data-fold data-shut><summary>/g) || []).length, 4, `${p} four closed folds`);
  const h = read("index.html");
  let m = h.slice(h.indexOf('<main id="main"'), h.indexOf("</main>")).replace(/<(script|style|svg|noscript)\b[\s\S]*?<\/\1>/g, " ");
  m = m.replace(/<details\b[\s\S]*?<\/details>/g, " ").replace(/<div class="tabpanel"[^>]* hidden>[\s\S]*?<\/div>/g, " ").replace(/<div class="lc-p" [\s\S]*?(?=<div class="lc-p"|<p class="small lc-foot")/g, " ")
    .replace(/<p class="bk-say" hidden>[\s\S]*?<\/p>/g, " ").replace(/<span class="sr">[^<]*<\/span>/g, " ");
  const words = m.replace(/<[^>]+>/g, " ").split(/\s+/).filter(Boolean).length;
  assert.ok(words <= 750, `${words} words before opening anything (limit 750)`);
});

test("blocks.css loads last on every page, after paper.css", () => {
  for (const p of ["index.html", "quickstart.html", "spec.html", "faq.html"]) {
    const h = read(p), a = h.indexOf("assets/paper.css"), b = h.indexOf("assets/blocks.css");
    assert.ok(a > 0 && b > a, `${p} blocks.css after paper.css`);
  }
});

test("three.js ships with its MIT notice and loads only from paper.js", () => {
  assert.match(read("assets/three.min.js").slice(0, 200), /Three\.js Authors[\s\S]*MIT/);
  assert.doesNotMatch(read("index.html"), /<script[^>]+three\.min\.js/);
});

test("the layout is not part of the translated source, so it cannot stale a translation", () => {
  assert.equal(home.blocks, true);
  assert.doesNotMatch(home.body, /pp-toc|vfoot|bk-main/);
});
