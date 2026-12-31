// node --test test/managed-agents.nodetest.mjs (after node build.mjs): the Claude Managed Agents guide and post are in the
// build and the crawler files only with VERNOT_MANAGED_AGENTS=1, and say what VERNOT can't hold back and what wasn't tested live.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const on = process.env.VERNOT_MANAGED_AGENTS === "1";
const files = ["managed-agents.html", "blog/claude-managed-agents-limits-approvals-signed-records.html"];

test("in the build and the crawler files only when switched on", () => {
  for (const f of files) {
    assert.equal(existsSync(dist + f), on, f);
    for (const c of ["llms.txt", "llms-full.txt", "sitemap.xml"]) assert.equal(readFileSync(dist + c, "utf8").includes(`/${f.replace(/\.html$/, "")}`), on, `${c} ${f}`);
  }
});

test("honest wording and structured data", { skip: !on }, () => {
  for (const f of files) {
    const html = readFileSync(dist + f, "utf8");
    const text = html.replace(/<script[\s\S]*?<\/script[^>]*>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert.doesNotMatch(text, /\bnotarized\b|\bcertified\b|\bimmutable\b|\bthe first\b|\bfirst (to|ever)\b/i, f);
    assert.match(text, /what Anthropic's session reported|signs what the session reported/, f);
    assert.match(text, /Not tested live yet/, f);
    assert.match(html, /application\/ld\+json/, f);
  }
});
