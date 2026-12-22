// node --test test/i18n.nodetest.mjs: blog translations keep the English post's code, links and terms.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
process.env.LAUNCH ??= "1";
process.env.LAUNCH_FEATURES ??= "1";
// The startups program is live with STARTUPS=1, so its pages are checked against that English.
process.env.STARTUPS ??= "1";
// Translations of posts that ship behind a release flag exist before the flag is switched on: check them against the flag-on English.
process.env.VERNOT_V070_GROK ??= "1";
// The live build has launch features off and VERNOT Cloud open (CLOUD_OPEN=1 since 20 Dec 2026), so a
// translation may be made from that English instead.
// Each translation is checked against the English whose fingerprint it carries.
const root = fileURLToPath(new URL("../", import.meta.url));
const LIVE = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", `
  const { POSTS } = await import(${JSON.stringify(root + "content/posts.mjs")});
  const { PAGES } = await import(${JSON.stringify(root + "content/pages.mjs")});
  console.log(JSON.stringify({ posts: POSTS, pages: PAGES }));
`], { env: { ...process.env, LAUNCH: "1", LAUNCH_FEATURES: "", CLOUD_OPEN: "1", CLOUD_API_LIVE: "1", CLOUD_PAGES: "1" }, encoding: "utf8", maxBuffer: 1 << 28 }));
const { POSTS } = await import("../content/posts.mjs");
// Written and translated, but held back until Anthropic lists VERNOT Cloud. Not in POSTS, so the site does not publish it.
const { CLAUDE_DIRECTORY_POSTS: HELD } = await import("../content/posts-claude-directory.mjs");
const { LANGS } = await import("../i18n/langs.mjs");
const { UI_EN } = await import("../i18n/ui.mjs");
const { FIELDS, fingerprint, loadLang } = await import("../i18n/source.mjs");
const { KEEP, IMMUTABLE } = await import("../i18n/glossary.mjs");

const file = c => fileURLToPath(new URL(`../i18n/${c}.mjs`, import.meta.url));
const langs = [];
for (const l of LANGS) if (existsSync(file(l.code))) langs.push([l.code, await loadLang(l.code)]);
const bySlug = Object.fromEntries([...HELD, ...POSTS].map(p => [p.slug, p]));
const liveBySlug = Object.fromEntries(LIVE.posts.map(p => [p.slug, p]));
const enFor = (slug, src) => liveBySlug[slug] && fingerprint(liveBySlug[slug]) === src ? liveBySlug[slug] : bySlug[slug];
const text = p => [p.tldr, p.body, ...(p.faq || []).flat()].join("\n");
const all = (s, re) => [...s.matchAll(re)].map(m => m[1] ?? m[0]).sort();
const count = (s, re) => (s.match(re) || []).length;

test("every language has an immutable-word rule and only known UI keys", () => {
  for (const [c, t] of langs) {
    assert.ok(IMMUTABLE[c], `${c}: add its word for "immutable" to i18n/glossary.mjs`);
    for (const k of Object.keys(t.ui || {})) assert.ok(k in UI_EN, `${c}: unknown ui key ${k}`);
  }
});

for (const [c, t] of langs) test(`${c}: translated posts keep code, links, placeholders and terms`, () => {
  for (const [slug, x] of Object.entries(t.posts || {})) {
    const en = enFor(slug, x.src), at = `${c}/${slug}`;
    assert.ok(en, `${at}: no English post with this slug`);
    assert.match(x.src || "", /^[0-9a-f]{12}$/, `${at}: src fingerprint missing`);
    for (const k of Object.keys(x)) assert.ok(k === "src" || FIELDS.includes(k), `${at}: unknown field ${k}`);
    for (const k of ["title", "description", "summary", "tldr", "body"]) if (en[k]) assert.ok(x[k], `${at}: ${k} missing`);
    if (en.faq?.length) assert.equal(x.faq?.length, en.faq.length, `${at}: faq count`);
    const a = text(en), b = text(x);
    assert.deepEqual(all(b, /<pre[\s\S]*?<\/pre>/g), all(a, /<pre[\s\S]*?<\/pre>/g), `${at}: code blocks must be unchanged`);
    assert.deepEqual(all(b, /__CODE:[\w:-]+__/g), all(a, /__CODE:[\w:-]+__/g), `${at}: __CODE__ placeholders`);
    assert.deepEqual(all(b, /href="([^"]*)"/g), all(a, /href="([^"]*)"/g), `${at}: links must point to the same places`);
    assert.equal(count(b, /<h2[\s>]/g), count(a, /<h2[\s>]/g), `${at}: h2 count`);
    const enAll = [en.title, en.description, a].join("\n"), trAll = [x.title, x.description, b].join("\n");
    for (const k of KEEP) if (enAll.includes(k)) assert.ok(trAll.includes(k), `${at}: keep "${k}" untranslated`);
    assert.ok(count(trAll, IMMUTABLE[c]) <= count(enAll, IMMUTABLE.en), `${at}: says "immutable" more than the English (rule: tamper-evident)`);
  }
});

test("report stale translations (left out of launch builds)", () => {
  const stale = langs.flatMap(([c, t]) => Object.entries(t.posts || {}).filter(([s, x]) => bySlug[s] && x.src !== fingerprint(enFor(s, x.src))).map(([s]) => `${c}/${s}`));
  if (stale.length) console.log(`stale: ${stale.join(", ")}`);
});

// Translated site pages (index, industries, use cases): see i18n/pages.mjs.
const { PAGES } = await import("../content/pages.mjs");
const { TRANSLATED_PAGES } = await import("../i18n/source.mjs");
const { pageKey, loadPages, pageProblems, pageFingerprint } = await import("../i18n/pages.mjs");
const byKey = Object.fromEntries(PAGES.filter(p => TRANSLATED_PAGES.includes(p.path)).map(p => [pageKey(p.path), p]));
const liveByKey = Object.fromEntries(LIVE.pages.filter(p => TRANSLATED_PAGES.includes(p.path)).map(p => [pageKey(p.path), p]));
const pageFor = (k, src) => liveByKey[k] && pageFingerprint(liveByKey[k]) === src ? liveByKey[k] : byKey[k];
// A listed page that is switched off in this build (r/index.html with RECEIPT_LINKS=0) is not checked.
const off = new Set(TRANSLATED_PAGES.filter(p => !PAGES.some(q => q.path === p)).map(pageKey));
for (const [c] of langs) test(`${c}: translated pages keep code, links, placeholders and terms`, () => {
  for (const [k, x] of Object.entries(loadPages(fileURLToPath(new URL(`../i18n/${c}/pages`, import.meta.url))))) {
    if (off.has(k)) continue;
    assert.ok(byKey[k], `${c}/pages/${k}: not a translated page (TRANSLATED_PAGES in i18n/source.mjs)`);
    assert.match(x.src || "", /^[0-9a-f]{12}$/, `${c}/pages/${k}: src fingerprint missing`);
    const en = pageFor(k, x.src);
    assert.deepEqual(pageProblems(en, x, c), [], `${c}/pages/${k}`);
    if (x.src !== pageFingerprint(en)) console.log(`stale: ${c}/pages/${k}`);
  }
});
