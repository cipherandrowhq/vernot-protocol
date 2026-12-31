// node --test test/dropped-connections.nodetest.mjs (after node build.mjs): the dropped connections page and post are in the build and
// the crawler files only with VERNOT_DROPPED_CONNECTIONS=1, keep to the wording rules, and say what the dashboard can't see.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const on = process.env.VERNOT_DROPPED_CONNECTIONS === "1";
const files = ["dropped-connections.html", "blog/silent-connection-node-26-deno-fetch-retry.html"];

test("in the build and the crawler files only when switched on", () => {
  for (const f of files) {
    assert.equal(existsSync(dist + f), on, f);
    for (const c of ["llms.txt", "llms-full.txt", "sitemap.xml"]) assert.equal(readFileSync(dist + c, "utf8").includes(f.replace(/\.html$/, "")), on, `${c} ${f}`);
  }
});

test("honest wording, structured data, working links", { skip: !on }, () => {
  for (const f of files) {
    const html = readFileSync(dist + f, "utf8");
    const text = html.replace(/<script[\s\S]*?<\/script[^>]*>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert.doesNotMatch(text, /\bnotarized\b|\bcertified\b|\bimmutable\b|\bnever lose/i, f);
    assert.match(text, /looks quiet/, f);
    assert.match(html, /application\/ld\+json/, f);
    for (const [, h] of html.matchAll(/href="([^"#:]*)(?:#[^"]*)?"/g)) {
      if (/\.(html|md|txt|xml)$/.test(h)) assert.ok(existsSync(fileURLToPath(new URL(h, new URL(dist + f, "file:///")))), `${f}: broken link ${h}`);
    }
  }
});
