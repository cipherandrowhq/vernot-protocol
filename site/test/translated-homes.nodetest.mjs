// node --test test/translated-homes.nodetest.mjs: the live build (LAUNCH=1, LAUNCH_FEATURES off) publishes
// every translated main page in every language. A translation made from launch-features English is
// stale there and its page 404s (vernot.dev/de/ was down this way on 10 Dec 2026).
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
  console.log(JSON.stringify(Object.fromEntries(PAGES.filter(p => TRANSLATED_PAGES.includes(p.path)).map(p => [pageKey(p.path), pageFingerprint(p)]))));
`], { env: { ...process.env, LAUNCH: "1", LAUNCH_FEATURES: "" }, encoding: "utf8" }));

const langs = readdirSync(root + "i18n", { withFileTypes: true }).filter(d => d.isDirectory() && existsSync(`${root}i18n/${d.name}/pages`)).map(d => d.name);

test("every language's translated main pages match the live build's English", async () => {
  const { loadPages } = await import(root + "i18n/pages.mjs");
  assert.ok(langs.length >= 24, `found ${langs.length} languages`);
  const stale = [];
  for (const code of langs) {
    const tp = loadPages(`${root}i18n/${code}/pages`);
    for (const [key, fp] of Object.entries(live)) if (tp[key]?.src !== fp) stale.push(`${code}/${key}`);
  }
  assert.deepEqual(stale, [], "translate these from the live English: node i18n/source.mjs --page <path>");
});
