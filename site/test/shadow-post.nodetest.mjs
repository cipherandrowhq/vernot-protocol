// node --test test/shadow-post.nodetest.mjs (after node build.mjs): the shadow mode post is where people and crawlers
// look for it, its own links resolve, and the copy stays inside what we may claim.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const SLUG = "shadow-mode-test-ai-agent-guardrails-without-blocking";
const dist = f => new URL(`../dist/${f}`, import.meta.url);
const skip = !existsSync(dist(`blog/${SLUG}.html`));
const read = f => readFileSync(dist(f), "utf8");

test("the post is in the sitemap, both llms files and the blog index", { skip }, () => {
  for (const f of ["sitemap.xml", "llms.txt", "llms-full.txt", "blog/index.html"]) assert.ok(read(f).includes(SLUG), f);
  assert.match(read("llms.txt"), /an agent only watched in shadow mode is free/);
});

test("the copy stays inside what we may claim", { skip }, () => {
  const t = read(`blog/${SLUG}.md`);
  for (const bad of [/—/, /\bcertified\b/i, /\bnotari[sz]ed\b/i, /tamper.proof/i, /prevents? prompt injection/i]) assert.ok(!bad.test(t), String(bad));
  assert.match(t, /do not detect prompt injection/);
});
