// node --test test/verify-api.nodetest.mjs (after node build.mjs): the Verify page documents the open API with its limits,
// and the free-verify post is in the crawler files and does not say a pass authorizes an action.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const slug = "verify-signed-agent-message-free-no-account";
const strip = h => h.replace(/<script[\s\S]*?<\/script[^>]*>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("Verify page has the open API section with the limits", () => {
  const t = strip(readFileSync(dist + "verify.html", "utf8"));
  assert.match(t, /Check from code, free/);
  assert.match(t, /\/api\/vernot\/verify/);
  assert.match(t, /60 requests a minute per IP/);
  assert.match(t, /never authorizes an action/);
});

test("post is built, in llms.txt, llms-full.txt and the sitemap, with honest wording", () => {
  const html = readFileSync(dist + `blog/${slug}.html`, "utf8");
  for (const f of ["llms.txt", "llms-full.txt", "sitemap.xml"]) assert.ok(readFileSync(dist + f, "utf8").includes(slug), f);
  assert.match(html, /application\/ld\+json/);
  const t = strip(html);
  assert.match(t, /does not check freshness or repeats/);
  assert.doesNotMatch(t, /\bcertified\b|\bnotarized\b|\bimmutable\b|\bthe first\b/i);
});
