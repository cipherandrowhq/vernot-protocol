// node --test test/kits.nodetest.mjs (after node build.mjs): the Signing kits page exists only in a VERNOT_V060=1 build,
// is in the crawler files, lists all seven kits, keeps the honest wording, and every internal link resolves.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const on = existsSync(dist + "kits.html");

test("page is in llms.txt, llms-full.txt and the sitemap only when built", () => {
  for (const f of ["llms.txt", "llms-full.txt", "sitemap.xml"]) assert.equal(readFileSync(dist + f, "utf8").includes("kits"), on, f);
});

test("seven kits, honest status, no overclaiming, links resolve", { skip: !on }, () => {
  const html = readFileSync(dist + "kits.html", "utf8");
  const text = html.replace(/<script[\s\S]*?<\/script[^>]*>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  for (const id of ["voice", "files", "browser", "chat", "email", "drones", "robots"]) assert.match(html, new RegExp(`<tr id="${id}"`), id);
  assert.match(text, /simulation only/i);
  assert.match(text, /not on npm or PyPI/i);
  assert.doesNotMatch(text, /\bcertified\b|\bnotarized\b|\bimmutable\b|\bthe first\b|military[- ]grade/i);
  assert.match(html, /application\/ld\+json/);
  for (const [, h] of html.matchAll(/href="([^"#:]*)(?:#[^"]*)?"/g)) {
    if (!/\.(html|md|txt|xml)$/.test(h)) continue;
    assert.ok(existsSync(fileURLToPath(new URL(h, new URL(dist + "kits.html", "file:///")))), `broken link ${h}`);
  }
});

test("no page offers an unpublished 0.6.0 kit as installable without saying so", { skip: !on }, () => {
  const kits = readFileSync(dist + "kits.html", "utf8"), post = readFileSync(dist + "blog/whats-new-in-vernot-sdk-0-6-0.html", "utf8");
  assert.ok(!kits.includes("npm install @vernotprotocol/voice"));
  assert.match(post, /not on npm or PyPI yet/);
  assert.match(readFileSync(dist + "quickstart-voice.html", "utf8"), /not on npm yet/);
});
