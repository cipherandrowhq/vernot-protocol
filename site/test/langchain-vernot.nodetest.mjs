// node --test test/langchain-vernot.nodetest.mjs (after node build.mjs): the package guide, post and integrations row exist only in a
// VERNOT_V070_LANGCHAIN=1 build; without it /langchain.html stays the vernot[langchain] page. Also link and wording checks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const SLUG = "langchain-vernot-signed-tool-calls-middleware";
const read = f => readFileSync(dist + f, "utf8");
const on = existsSync(dist + `blog/${SLUG}.html`);

test("the package is named only in a VERNOT_V070_LANGCHAIN=1 build", () => {
  const page = read("langchain.html");
  assert.equal(page.includes("pip install langchain-vernot"), on);
  assert.equal(page.includes("vernot[langchain]"), !on);
  assert.equal(read("integrations.html").includes("langchain-vernot"), on);
  for (const f of ["llms.txt", "llms-full.txt", "sitemap.xml"]) assert.equal(read(f).includes("langchain-vernot"), on, f);
});

test("wording, structured data, tested and not tested, internal links", { skip: !on }, () => {
  for (const f of ["langchain.html", `blog/${SLUG}.html`]) {
    const html = read(f);
    const text = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert.doesNotMatch(text, /\bunforgeable\b|\bnotarized\b|\bimmutable\b|\bcertified\b|\bthe first\b/i, f);
    assert.match(html, /application\/ld\+json/, f);
    assert.match(text, /tamper[- ]evident/i, f);
    assert.match(text, /scripted (chat )?model.*once with a live model/i, `${f} says how little was tested live`);
    for (const [, h] of html.matchAll(/href="([^"#:]*)(?:#[^"]*)?"/g)) {
      if (!/\.(html|md|txt|xml)$/.test(h)) continue;
      assert.ok(existsSync(fileURLToPath(new URL(h, new URL(dist + f, "file:///")))), `${f}: broken link ${h}`);
    }
  }
});
