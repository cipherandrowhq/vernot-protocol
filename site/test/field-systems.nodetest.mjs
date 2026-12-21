// node --test test/field-systems.nodetest.mjs (after node build.mjs): the Robots, drones and field systems page and its two
// posts exist only in a VERNOT_V060=1 build, link only to pages that exist, and keep to the honest wording rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const files = ["field-systems.html", "blog/tamper-evident-command-logs-drones-robots.html", "blog/post-quantum-signing-defense-supply-chains-contractors.html"];
const on = existsSync(dist + files[0]);

test("page and posts appear only with VERNOT_V060=1, and are in the crawler files", () => {
  for (const f of files) assert.equal(existsSync(dist + f), on, f);
  const llms = readFileSync(dist + "llms.txt", "utf8"), full = readFileSync(dist + "llms-full.txt", "utf8"), map = readFileSync(dist + "sitemap.xml", "utf8");
  for (const slug of ["field-systems", "tamper-evident-command-logs-drones-robots", "post-quantum-signing-defense-supply-chains-contractors"]) {
    for (const [n, t] of [["llms.txt", llms], ["llms-full.txt", full], ["sitemap.xml", map]]) assert.equal(t.includes(slug), on, `${n} ${slug}`);
  }
  assert.equal(readFileSync(dist + "robots.html", "utf8").includes("field-systems.html"), on);
});

test("no overclaiming words, structured data present, internal links resolve", { skip: !on }, () => {
  for (const f of files) {
    const html = readFileSync(dist + f, "utf8");
    const text = html.replace(/<script[\s\S]*?<\/script[^>]*>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert.doesNotMatch(text, /military[- ]grade|\bunforgeable\b|\bnotarized\b|\bimmutable\b|battle[- ]tested/i, f);
    assert.doesNotMatch(text, /\bthe first\b|\bfirst (to|post|ever)\b/i, f);
    assert.doesNotMatch(text, /\bis (certified|audited)\b/i, f);
    assert.match(html, /application\/ld\+json/, f);
    assert.match(text, /John Nowlan/, f);
    // The build writes links relative to the page, so resolve them from the page's folder.
    for (const [, h] of html.matchAll(/href="([^"#:]*)(?:#[^"]*)?"/g)) {
      if (!/\.(html|md|txt|xml)$/.test(h)) continue;
      const base = new URL(dist + f, "file:///");
      assert.ok(existsSync(fileURLToPath(new URL(h, base))), `${f}: broken link ${h}`);
    }
  }
});
