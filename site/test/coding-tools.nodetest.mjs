// node --test test/coding-tools.nodetest.mjs (after node build.mjs): the coding agent trails page and post exist only in a CODING_TOOLS=1 build,
// are in the crawler files, link only to pages that exist, and keep to the honest wording rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const files = ["coding-agent-trails.html", "blog/signed-record-coding-agents-codex-copilot-opencode-openclaw.html"];
const on = existsSync(dist + files[0]);

test("page and post appear only with CODING_TOOLS=1, and are in the crawler files", () => {
  for (const f of files) assert.equal(existsSync(dist + f), on, f);
  const llms = readFileSync(dist + "llms.txt", "utf8"), full = readFileSync(dist + "llms-full.txt", "utf8"), map = readFileSync(dist + "sitemap.xml", "utf8");
  for (const slug of ["/coding-agent-trails", "/signed-record-coding-agents-codex-copilot-opencode-openclaw"]) {
    for (const [n, t] of [["llms.txt", llms], ["llms-full.txt", full], ["sitemap.xml", map]]) assert.equal(t.includes(slug), on, `${n} ${slug}`);
  }
  assert.equal(readFileSync(dist + "integrations.html", "utf8").includes("coding-agent-trails.html"), on);
});

test("no overclaiming words, structured data, says what was not tested, links resolve", { skip: !on }, () => {
  for (const f of files) {
    const html = readFileSync(dist + f, "utf8");
    const text = html.replace(/<script[\s\S]*?<\/script[^>]*>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert.doesNotMatch(text, /\bnotarized\b|\bunforgeable\b|\bimmutable\b|military[- ]grade/i, f);
    assert.doesNotMatch(text, /\bthe first\b|\bfirst (to|post|ever)\b/i, f);
    assert.doesNotMatch(text, /\bis (certified|audited|approved)\b/i, f);
    assert.match(html, /application\/ld\+json/, f);
    assert.match(text, /tamper-evident/i, f);
    assert.match(text, /scripted model/i, f);
    assert.match(text, /reviewed/i, f);
    for (const [, h] of html.matchAll(/href="([^"#:]*)(?:#[^"]*)?"/g)) {
      if (!/\.(html|md|txt|xml)$/.test(h)) continue;
      assert.ok(existsSync(fileURLToPath(new URL(h, new URL(dist + f, "file:///")))), `${f}: broken link ${h}`);
    }
  }
});
