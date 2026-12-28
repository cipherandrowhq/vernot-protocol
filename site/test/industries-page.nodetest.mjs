// node --test test/industries-page.nodetest.mjs (after node build.mjs): Examples by industry and Use cases are one page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { CAST, INDUSTRY_WORDS } from "../content/industries-page.mjs";
import { USECASE_POSTS } from "../content/posts-usecases.mjs";
import { ORDER } from "../content/blog-index.mjs";
import { coverOf } from "../content/covers.mjs";
import { POSTS } from "../content/posts.mjs";
import { LANGS } from "../i18n/langs.mjs";

const at = p => new URL(p, import.meta.url), dist = p => readFileSync(at("../dist/" + p), "utf8");
const pages = ["industries.html", ...LANGS.map(l => `${l.code}/industries.html`).filter(p => existsSync(at("../dist/" + p)))];

test("the page keeps every address people link to, once", () => {
  for (const p of pages) for (const id of [...Object.keys(CAST), "handoffs", "use-cases"]) assert.equal(dist(p).split(` id="${id}"`).length, 2, `${p}#${id}`);
});
test("every use case post is on it, and the old page is gone", () => {
  for (const p of pages) for (const u of USECASE_POSTS) assert.ok(dist(p).includes(`blog/${u.slug}.html"`), `${p}: ${u.slug}`);
  for (const p of pages) assert.ok(!existsSync(at("../dist/" + p.replace("industries", "use-cases"))), p);
  const r = dist("_redirects"); for (const c of ["", ...LANGS.map(l => `/${l.code}`)]) assert.ok(r.includes(`${c}/use-cases.html ${c}/industries.html#use-cases 301`), c);
});
test("no page, list or map still points at the old address", () => {
  for (const p of ["index.html", "signed-webhooks.html", "sitemap.xml", "llms.txt", "llms-full.txt", "help-index.json", "blog/index.html", ...pages]) assert.ok(!dist(p).includes("/use-cases."), p);
});
test("the demo's words are in all 24 languages", () => {
  for (const { code } of LANGS) { const w = JSON.parse(readFileSync(at(`../content/words/${code}.json`), "utf8")); for (const k of INDUSTRY_WORDS) assert.ok(w[k], `${code}: ${k}`); }
});
test("every topic and post has a cover, light and dark", () => {
  const have = new Set(readdirSync(at("../assets/covers/")));
  for (const id of new Set([...ORDER, ...POSTS.map(p => coverOf(p.slug))])) for (const f of [`${id}.webp`, `${id}-dark.webp`]) assert.ok(have.has(f), f);
});
