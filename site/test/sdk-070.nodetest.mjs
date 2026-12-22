// node --test test/sdk-070.nodetest.mjs (after node build.mjs): the 0.7.0 pages and posts exist only in a VERNOT_V070=1 build, are in the
// menu and crawler files, link only to pages that exist, and keep to the honest wording rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PATHS_070 } from "../content/openapi.mjs";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const read = f => readFileSync(dist + f, "utf8");
const pages = ["proof-package", "audit-exports", "key-custody", "file-timestamps", "several-approvers", "cnsa-2-0"];
const posts = ["whats-new-in-vernot-sdk-0-7-0", "evidence-package-ai-agent-dispute", "send-ai-agent-audit-logs-to-your-auditor-s3", "where-is-your-ai-agents-signing-key-kept", "timestamp-a-file-rfc-3161-opentimestamps-command-line", "two-person-approval-ai-agent-payments", "cnsa-2-0-ai-agent-signatures-what-lines-up"].map(s => `blog/${s}`);
const on = existsSync(dist + "proof-package.html");

test("pages and posts appear together, in the crawler files and the menu, and nowhere when off", () => {
  for (const f of [...pages, ...posts]) {
    assert.equal(existsSync(`${dist}${f}.html`), on, f);
    for (const t of ["llms.txt", "llms-full.txt", "sitemap.xml"]) assert.equal(new RegExp(`/${f}(\\.md|\\.html)?(?![\\w-])`).test(read(t)), on, `${t} ${f}`);
  }
  for (const p of pages) assert.equal(read("quickstart.html").includes(`${p}.html`), on, `menu ${p}`);
  assert.equal(read("llms.txt").includes("New in 0.7.0"), on);
  const api = JSON.parse(read("openapi.json"));
  for (const p of PATHS_070) assert.equal(p in api.paths, on, p);
  assert.equal("custody" in api.paths["/v1/keys"].post.requestBody.content["application/json"].schema.properties, on);
});

test("structured data, limits said, no overclaiming, links resolve", { skip: !on }, () => {
  for (const f of [...pages, ...posts].map(x => `${x}.html`)) {
    const html = read(f);
    const text = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert.match(html, /application\/ld\+json/, f);
    assert.match(text, /John Nowlan/, f);
    assert.match(text, /no outside audit yet/, f);
    assert.doesNotMatch(text, /\bnotari[sz]ed\b|\bcertified\b|\bimmutable\b|\bunforgeable\b|military[- ]grade|\bcourt[- ](admissible|proof)\b/i, f);
    assert.doesNotMatch(text, /\bthe first (to|sdk|protocol|product)\b|\bworld'?s first\b/i, f);
    assert.doesNotMatch(text, /(?<!not |is VERNOT |it is not )CNSA 2\.0 compliant(?!\?)/i, f);
    for (const [, h] of html.matchAll(/href="([^"#:]*)(?:#[^"]*)?"/g)) {
      if (!/\.(html|md|txt|xml)$/.test(h)) continue;
      assert.ok(existsSync(fileURLToPath(new URL(h, new URL(dist + f, "file:///")))), `${f}: broken link ${h}`);
    }
  }
});
