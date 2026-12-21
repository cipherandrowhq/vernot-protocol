// node --test test/translated-homes.nodetest.mjs: the live build publishes every translated main page and
// every translated post in every language. A translation made from other English is stale there and its
// page 404s (vernot.dev/de/ was down this way on 10 Dec 2026). From the 0.2.0 release the live build is
// LAUNCH=1 LAUNCH_FEATURES=1 VERNOT_V020=1 (set on the Pages project in the same step as this merge), and since
// VERNOT Cloud opened (20 Dec 2026) also CLOUD_OPEN=1 CLOUD_API_LIVE=1 CLOUD_PAGES=1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readdirSync, existsSync } from "node:fs";

const root = fileURLToPath(new URL("../", import.meta.url));
const live = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", `
  const { PAGES } = await import(${JSON.stringify(root + "content/pages.mjs")});
  const { pageKey, pageFingerprint } = await import(${JSON.stringify(root + "i18n/pages.mjs")});
  const { TRANSLATED_PAGES } = await import(${JSON.stringify(root + "i18n/source.mjs")});
  const { POSTS } = await import(${JSON.stringify(root + "content/posts.mjs")});
  const { fingerprint } = await import(${JSON.stringify(root + "i18n/source.mjs")});
  console.log(JSON.stringify({
    pages: Object.fromEntries(PAGES.filter(p => TRANSLATED_PAGES.includes(p.path)).map(p => [pageKey(p.path), pageFingerprint(p)])),
    posts: Object.fromEntries(POSTS.map(p => [p.slug, fingerprint(p)])),
  }));
`], { env: { ...process.env, LAUNCH: "1", LAUNCH_FEATURES: "1", VERNOT_V020: "1", CLOUD_OPEN: "1", CLOUD_API_LIVE: "1", CLOUD_PAGES: "1" }, encoding: "utf8", maxBuffer: 1 << 28 }));

const langs = readdirSync(root + "i18n", { withFileTypes: true }).filter(d => d.isDirectory() && existsSync(`${root}i18n/${d.name}/pages`)).map(d => d.name);

test("every language's translated main pages match the live build's English", async () => {
  const { loadPages } = await import(root + "i18n/pages.mjs");
  assert.ok(langs.length >= 24, `found ${langs.length} languages`);
  const stale = [];
  for (const code of langs) {
    const tp = loadPages(`${root}i18n/${code}/pages`);
    for (const [key, fp] of Object.entries(live.pages)) if (tp[key]?.src !== fp) stale.push(`${code}/${key}`);
  }
  assert.deepEqual(stale, [], "translate these from the live English: node i18n/source.mjs --page <path>");
});

test("no translated post is stale in the live build", async () => {
  const { readFileSync } = await import("node:fs");
  const stale = [];
  for (const code of langs) for (const f of readdirSync(`${root}i18n/${code}`)) {
    const slug = f.replace(/\.json$/, "");
    if (!f.endsWith(".json") || !(slug in live.posts)) continue;
    if (JSON.parse(readFileSync(`${root}i18n/${code}/${f}`, "utf8")).src !== live.posts[slug]) stale.push(`${code}/${slug}`);
  }
  assert.deepEqual(stale, [], "update these from the live English: node i18n/source.mjs <slug>");
});
