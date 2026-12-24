// node --test test/integrations-grid.nodetest.mjs (after node build.mjs): every card on /integrations opens a built page and
// has its logo file, old anchors still work, and the page never calls a kit a draft or says when one ships.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { INTEGRATIONS } from "../content/integrations.mjs";
const dist = f => new URL(`../dist/${f}`, import.meta.url);
const html = readFileSync(dist("integrations.html"), "utf8");
const main = html.slice(html.indexOf("<h1"), html.indexOf('class="next"'));

test("every card opens a page and section that exist, and shows a logo that exists", () => {
  const cards = [...main.matchAll(/<li[^>]*><a href="([^"]+)"><span class="ig-n">/g)].map(m => m[1]);
  assert.equal(cards.length, INTEGRATIONS.READY.reduce((n, g) => n + g[3].length, 0) + INTEGRATIONS.TESTED.length);
  for (const href of cards) {
    const [file, id] = href.replace(/^\//, "").split("#");
    assert.ok(existsSync(dist(file)), href);
    if (id) assert.ok(readFileSync(dist(file), "utf8").includes(`id="${id}"`), href);
  }
  for (const [, f] of main.matchAll(/src="\/?(assets\/integrations\/[^"?]+)/g)) assert.ok(existsSync(dist(f)), f);
});
test("links from other pages still land", () => {
  for (const id of ["frameworks", "coding", "voice", "browser", "chat", "robots", "cost"]) assert.ok(main.includes(`id="${id}"`), id);
});
test("short lines, no drafts, no release versions, and unpublished kits have no install hook", () => {
  assert.doesNotMatch(main, /draft|\b0\.\d\.\d\b|coming soon/i);
  for (const c of [...INTEGRATIONS.READY.flatMap(g => g[3]), ...INTEGRATIONS.TESTED]) assert.ok(c[2].length <= 75, `${c[0]}: ${c[2]}`);
  assert.doesNotMatch(main.slice(main.indexOf('id="tested"'), main.indexOf('id="more"')), /<code>/);
});
