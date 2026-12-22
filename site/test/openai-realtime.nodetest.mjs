// node --test test/pipecat.nodetest.mjs (after node build.mjs): the OpenAI Realtime page and post exist only in a OPENAI_REALTIME_PAGE=1 build,
// are in the crawler files, link only to pages that exist, and keep to the honest wording rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const files = ["openai-realtime.html", "blog/openai-realtime-signed-function-calls-voice-agents.html"];
const on = existsSync(dist + files[0]);

test("page and post appear only with OPENAI_REALTIME_PAGE=1, and are in the crawler files", () => {
  for (const f of files) assert.equal(existsSync(dist + f), on, f);
  const llms = readFileSync(dist + "llms.txt", "utf8"), full = readFileSync(dist + "llms-full.txt", "utf8"), map = readFileSync(dist + "sitemap.xml", "utf8");
  for (const slug of ["/openai-realtime", "/openai-realtime-signed-function-calls-voice-agents"]) {
    for (const [n, t] of [["llms.txt", llms], ["llms-full.txt", full], ["sitemap.xml", map]]) assert.equal(t.includes(slug), on, `${n} ${slug}`);
  }
  assert.equal(readFileSync(dist + "integrations.html", "utf8").includes("openai-realtime.html"), on);
});

test("no overclaiming words, structured data, says what was not tested, links resolve", { skip: !on }, () => {
  for (const f of files) {
    const html = readFileSync(dist + f, "utf8");
    const text = html.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert.doesNotMatch(text, /\bnotarized\b|\bunforgeable\b|\bimmutable\b|military[- ]grade/i, f);
    assert.doesNotMatch(text, /\bthe first\b|\bfirst (to|post|ever)\b/i, f);
    assert.doesNotMatch(text, /\bis (certified|audited|approved)\b/i, f);
    assert.match(html, /application\/ld\+json/, f);
    assert.match(text, /tamper-evident/i, f);
    assert.match(text, /not (been )?run (on|against) the live/i, f);
    assert.match(text, /official OpenAI integration/i, f);
    for (const [, h] of html.matchAll(/href="([^"#:]*)(?:#[^"]*)?"/g)) {
      if (!/\.(html|md|txt|xml)$/.test(h)) continue;
      assert.ok(existsSync(fileURLToPath(new URL(h, new URL(dist + f, "file:///")))), `${f}: broken link ${h}`);
    }
  }
});
