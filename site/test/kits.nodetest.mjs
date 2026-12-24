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
  assert.doesNotMatch(text, /not on npm|unpublished|source tree only/i);
  assert.match(text, /new, at 0\.1\.0/);
  assert.doesNotMatch(text, /\bcertified\b|\bnotarized\b|\bimmutable\b|\bthe first\b|military[- ]grade/i);
  assert.match(html, /application\/ld\+json/);
  for (const [, h] of html.matchAll(/href="([^"#:]*)(?:#[^"]*)?"/g)) {
    if (!/\.(html|md|txt|xml)$/.test(h)) continue;
    assert.ok(existsSync(fileURLToPath(new URL(h, new URL(dist + "kits.html", "file:///")))), `broken link ${h}`);
  }
});

test("each published kit has its install command, and no kit page still says it is unpublished", { skip: !on }, () => {
  const page = f => readFileSync(dist + f, "utf8"), kits = page("kits.html");
  for (const p of ["voice", "twilio", "browser", "chat", "email"]) assert.ok(kits.includes(`npm install @vernotprotocol/${p}`), p);
  for (const p of ["vernot-evidence", "vernot-mavlink"]) assert.ok(kits.includes(`pip install ${p}`), p);
  for (const f of ["kits.html", "quickstart-voice.html", "quickstart-drone.html", "drone-flight-log.html", "email.html", "twilio.html", "blog/whats-new-in-vernot-sdk-0-6-0.html"])
    assert.doesNotMatch(page(f), /not on npm|not on PyPI|not published|unpublished|private draft|once published/i, f);
});

test("llms.txt names every kit package", { skip: !on }, () => {
  const llms = readFileSync(dist + "llms.txt", "utf8");
  for (const p of ["voice", "twilio", "browser", "chat", "email"]) assert.ok(llms.includes(`@vernotprotocol/${p}`), p);
  for (const p of ["vernot-evidence", "vernot-mavlink"]) assert.ok(llms.includes(p), p);
});
