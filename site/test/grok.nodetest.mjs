// node --test test/flight-log.nodetest.mjs (after node build.mjs): the Grok page and post exist only in a VERNOT_V070_GROK=1 build,
// are in the crawler files, link only to pages that exist, and keep to the honest wording rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const files = ["grok.html", "blog/grok-xai-api-signed-model-and-tool-calls.html"];
const on = existsSync(dist + files[0]);

test("page and post appear only with VERNOT_V070_GROK=1, and are in the crawler files", () => {
  for (const f of files) assert.equal(existsSync(dist + f), on, f);
  const llms = readFileSync(dist + "llms.txt", "utf8"), full = readFileSync(dist + "llms-full.txt", "utf8"), map = readFileSync(dist + "sitemap.xml", "utf8");
  for (const slug of ["vernot.dev/grok.md", "grok-xai-api-signed-model-and-tool-calls"]) {
    for (const [n, t] of [["llms.txt", llms], ["llms-full.txt", full], ["sitemap.xml", map]]) assert.equal(slug.startsWith("vernot.dev/grok") ? /vernot\.dev\/grok(\.md|\.html)?(?![\w-])/.test(t) : t.includes(slug), on, `${n} ${slug}`);
  }
  assert.equal(readFileSync(dist + "integrations.html", "utf8").includes("href=\"grok.html\""), on);
});

test("no overclaiming words, structured data present, says what was and was not tested, internal links resolve", { skip: !on }, () => {
  for (const f of files) {
    const html = readFileSync(dist + f, "utf8");
    const text = html.replace(/<script[\s\S]*?<\/script[^>]*>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert.doesNotMatch(text, /military[- ]grade|\bunforgeable\b|\bnotarized\b|\bimmutable\b|battle[- ]tested|\bblack box\b/i, f);
    assert.doesNotMatch(text, /\bthe first\b|\bfirst (to|post|ever)\b/i, f);
    assert.doesNotMatch(text, /\bis (certified|audited|approved)\b/i, f);
    assert.match(html, /application\/ld\+json/, f);
    assert.match(text, /John Nowlan/, f);
    assert.match(text, /tamper[- ]evident/i, f);
    assert.match(text, /live[^.]*(not run|not tested)|Not tested[^.]*live|not run against xAI/i, f);
    assert.match(text, /not (reviewed|an xAI product)|xAI has not reviewed/i, f);
    assert.doesNotMatch(text, /partner(ship)? with xAI|official xAI|xAI[- ](certified|approved)/i, f);
    for (const [, h] of html.matchAll(/href="([^"#:]*)(?:#[^"]*)?"/g)) {
      if (!/\.(html|md|txt|xml)$/.test(h)) continue;
      const base = new URL(dist + f, "file:///");
      assert.ok(existsSync(fileURLToPath(new URL(h, base))), `${f}: broken link ${h}`);
    }
  }
});
