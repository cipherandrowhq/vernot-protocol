// node --test site/vernot/test/no-opening-date.nodetest.mjs
// VERNOT Cloud opened on 22 December 2026. The staleness check can't see a translation that kept an old opening
// date after the English dropped it, so no translation may name 2027 more often than its English does.
process.env.LAUNCH ??= "1"; process.env.LAUNCH_DATE ??= "2026-12-22"; process.env.CLOUD_OPEN ??= "1"; process.env.PORTAL_LINKS ??= "1"; process.env.STARTUPS ??= "1";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
const { POSTS } = await import("../content/posts.mjs");
const { sourceOf, loadLang } = await import("../i18n/source.mjs");

const count = o => (JSON.stringify(o).match(/2027/g) ?? []).length;
const root = new URL("../i18n/", import.meta.url);
const langs = readdirSync(root).filter(c => existsSync(new URL(`./${c}/pages`, root)));

test("no translated post gives a 2027 date its English does not", async () => {
  assert.equal(langs.length, 24);
  const bad = [];
  for (const l of langs) {
    const { posts } = await loadLang(l);
    for (const p of POSTS) if (posts[p.slug] && count(sourceOf(posts[p.slug])) > count(sourceOf(p))) bad.push(`${l} ${p.slug}`);
  }
  assert.deepEqual(bad, []);
});

test("the launch post and its translations send people to sign up, not to a list", async () => {
  const slug = "vernot-is-open-prove-what-ai-agents-said-and-did";
  const all = [["en", POSTS.find(p => p.slug === slug)], ...await Promise.all(langs.map(async l => [l, (await loadLang(l)).posts[slug]]))];
  for (const [l, p] of all) {
    assert.ok(p.body.includes("https://dash.vernot.dev/account/"), l);
    assert.ok(!p.body.includes("early-access.html"), l);
  }
});
