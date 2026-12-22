// node --test test/vercel-model.nodetest.mjs (after node build.mjs): the vernotModel section and post exist only in a VERNOT_V070_VERCEL=1 build,
// are in the crawler files, link only to pages that exist, and keep to the honest wording rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const POST = "blog/vercel-ai-sdk-signed-model-answers-vernot.html";
const page = readFileSync(dist + "vercel-ai-sdk.html", "utf8");
const on = existsSync(dist + POST);

test("section and post appear only with VERNOT_V070_VERCEL=1, and the post is in the crawler files", () => {
  assert.equal(page.includes("vernotModel"), on);
  assert.equal(readFileSync(dist + "integrations.html", "utf8").includes("vercel-ai-sdk-signed-model-answers-vernot"), on);
  const slug = "vercel-ai-sdk-signed-model-answers-vernot";
  for (const f of ["llms.txt", "llms-full.txt", "sitemap.xml"]) assert.equal(readFileSync(dist + f, "utf8").includes(slug), on, f);
});

test("wording rules, structured data, tested/not-tested statement, internal links resolve", { skip: !on }, () => {
  for (const [f, html] of [["vercel-ai-sdk.html", page], [POST, readFileSync(dist + POST, "utf8")]]) {
    const text = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert.doesNotMatch(text, /military[- ]grade|\bunforgeable\b|\bnotarized\b|\bimmutable\b|battle[- ]tested|\bblack box\b|\bcertified\b/i, f);
    if (f === POST) assert.doesNotMatch(text, /\bthe first\b|\bfirst (to|post|ever)\b/i, f);
    assert.match(html, /application\/ld\+json/, f);
    assert.match(text, /\b(SDK 0\.7\.0)\b/, f); // says which release it needs
  }
  const post = readFileSync(dist + POST, "utf8");
  const text = post.replace(/<[^>]+>/g, " ");
  assert.match(text, /John Nowlan/);
  assert.match(text, /tamper-evident/i);
  assert.match(text, /not been run against a live model provider|Not run against a live model provider/i);
  for (const [dir, html] of [["", page], ["blog/", post]]) for (const [, h] of html.matchAll(/href="([^"#:]*)(?:#[^"]*)?"/g)) {
    if (!/\.(html|md|txt|xml)$/.test(h)) continue;
    const target = h.startsWith("/") ? dist + h.slice(1) : dist + dir + h;
    assert.ok(existsSync(target), `broken link ${h}`);
  }
});
