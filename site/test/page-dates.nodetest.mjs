// The day in the sitemap is the day the page itself last changed. Run: node --test test/page-dates.nodetest.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PAGE_DATE, SITE_DATE, fingerprint, knownDates, writeDates } from "../page-dates.mjs";

const page = (words, { footer = "2026", css = "a1", link = "/x.html" } = {}) => `<html><head><title>T</title><meta name="description" content="D"><link rel="stylesheet" href="/assets/s.css?v=${css}">
<script type="application/ld+json">{"@type":"WebPage","dateModified":"${PAGE_DATE}"}</script></head><body><main id="main"><h1>H</h1><p>${words}</p><a href="${link}">more</a></main><footer>${footer}</footer></body></html>`;
const build = (pages, known, today, since) => {
  const out = mkdtempSync(join(tmpdir(), "page-dates-"));
  for (const [f, s] of Object.entries(pages)) writeFileSync(join(out, f), s);
  writeFileSync(join(out, "sitemap.xml"), Object.keys(pages).map(f => `<url><loc>${f}</loc><lastmod>${PAGE_DATE} ${f}</lastmod></url>`).join("\n"));
  writeFileSync(join(out, "llms-full.txt"), `Updated ${SITE_DATE}. Last updated ${PAGE_DATE}.`);
  writeDates(out, { known, pages: Object.keys(pages), today, since });
  const read = f => readFileSync(join(out, f), "utf8");
  return { read, map: read("sitemap.xml").split("\n"), next: { pages: JSON.parse(read("page-dates.json")), sure: true } };
};

test("only the page that changed gets the new day, build after build", () => {
  const first = build({ "a.html": page("one"), "b.html": page("two") }, { pages: {}, sure: true }, "2026-12-20");
  assert.match(first.map[0], /<lastmod>2026-12-20</);
  const second = build({ "a.html": page("one"), "b.html": page("two, changed") }, first.next, "2026-12-26");
  assert.match(second.map[0], /<lastmod>2026-12-20</);
  assert.match(second.map[1], /<lastmod>2026-12-26</);
  assert.match(second.read("a.html"), /"dateModified":"2026-12-20"/);
  assert.equal(second.read("llms-full.txt"), "Updated 2026-12-26.");
  const third = build({ "a.html": page("one"), "b.html": page("two, changed") }, second.next, "2027-01-09");
  assert.deepEqual(third.map, second.map);
});

test("a new footer, stylesheet, menu, About box or picture file doesn't re-date a page; a new link or picture does", () => {
  assert.equal(fingerprint(page("one")), fingerprint(page("one", { footer: "2027", css: "b2" })));
  const with_ = x => fingerprint(page(`one</p>${x}<p>`));
  assert.equal(with_(""), with_('<nav class="read-in"><a href="/de/x.html">Deutsch</a></nav><aside class="post-close">About VERNOT</aside>'));
  assert.equal(with_('<img src="a.webp" alt="A key">'), with_('<img src="b.webp" alt="A key">'));
  assert.notEqual(with_('<img src="a.webp" alt="A key">'), with_('<img src="a.webp" alt="A lock">'));
  assert.notEqual(fingerprint(page("one")), fingerprint(page("one", { link: "/y.html" })));
});

test("a post is never dated before the day it is published", () => {
  assert.match(build({ "p.html": page("post") }, { pages: { "p.html": [fingerprint(page("post")), "2026-12-10"] }, sure: true }, "2026-12-26", { "p.html": "2026-12-14" }).map[0], /<lastmod>2026-12-14</);
});

test("the live file wins over the one in the repository, and a missing one is the first build", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "page-dates-")), "page-dates.json");
  writeFileSync(file, JSON.stringify({ "a.html": ["x", "2026-12-10"], "b.html": ["y", "2026-12-11"] }));
  const live = { "a.html": ["z", "2026-12-25"] };
  assert.deepEqual(await knownDates({ file, live: "https://x", get: async () => Response.json(live) }), { pages: { ...live, "b.html": ["y", "2026-12-11"] }, sure: true });
  assert.equal((await knownDates({ file, live: "https://x", get: async () => new Response("", { status: 404 }) })).sure, true);
});

test("when the live file can't be read, the build stops after four tries, so no date is lost", async () => {
  for (const get of [async () => { throw new Error("down"); }, async () => new Response("", { status: 503 }), async () => new Response("<html>")]) {
    let asked = 0;
    await assert.rejects(knownDates({ file: "/nowhere", live: "https://x", wait: 0, undated: false, get: () => { asked++; return get(); } }), /page-dates\.json/);
    assert.equal(asked, 4);
  }
});

test("told to go on without it, a changed page has no date instead of a wrong one", async () => {
  const known = await knownDates({ file: "/nowhere", live: "https://x", wait: 0, undated: true, get: async () => { throw new Error("down"); } });
  assert.equal(known.sure, false);
  const b = build({ "a.html": page("one"), "b.html": page("two") }, { ...known, pages: { "a.html": [fingerprint(page("one")), "2026-12-20"] } }, "2026-12-26");
  assert.match(b.map[0], /<lastmod>2026-12-20</);
  assert.doesNotMatch(b.map[1], /lastmod/);
  assert.doesNotMatch(b.read("b.html"), /dateModified/);
});
