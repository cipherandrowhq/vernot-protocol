// node --test test/check-kit.nodetest.mjs (after node build.mjs): the "check without us" page and post exist only in a
// VERNOT_V070=1 VERNOT_CHECK_KIT=1 build, are in the menu and crawler files, and keep to the honest wording rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url)), read = f => readFileSync(dist + f, "utf8");
const files = ["check-without-vernot", "blog/can-you-still-verify-if-your-vendor-shuts-down"], on = process.env.VERNOT_V070 !== "0" && process.env.VERNOT_CHECK_KIT === "1";

test("page and post appear together, in the crawler files and the menu, and nowhere when off", () => {
  for (const f of files) {
    assert.equal(existsSync(`${dist}${f}.html`), on, f);
    for (const t of ["llms.txt", "llms-full.txt", "sitemap.xml"]) assert.equal(read(t).includes(`/${f}`), on, `${t} ${f}`);
  }
  assert.equal(read("quickstart.html").includes("check-without-vernot"), on);
  if (read("llms-cloud.txt").includes("/audit-exports.md")) assert.equal(read("llms-cloud.txt").includes("check-without-vernot"), on);
  if (existsSync(`${dist}audit-exports.html`)) assert.equal(read("audit-exports.html").includes("checked without us"), on);
});

test("structured data, limits said, no overclaiming, links resolve", { skip: !on }, () => {
  for (const f of files.map(x => `${x}.html`)) {
    const html = read(f), text = html.replace(/<script\b[\s\S]*?<\/script\b[^>]*>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert.match(html, /application\/ld\+json/, f);
    assert.match(text, /no outside audit yet/, f);
    assert.match(text, /list/, f);
    assert.doesNotMatch(text, /\bnotari[sz]ed\b|\bcertified\b|\bimmutable\b|\bunforgeable\b|\bguarantee/i, f);
    for (const [, h] of html.matchAll(/href="([^"#:]*)(?:#[^"]*)?"/g)) {
      if (/\.(html|md|txt|xml)$/.test(h)) assert.ok(existsSync(fileURLToPath(new URL(h, new URL(dist + f, "file:///")))), `${f}: broken link ${h}`);
    }
  }
});
