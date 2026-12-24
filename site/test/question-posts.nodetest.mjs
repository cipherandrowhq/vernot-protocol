// node --test test/question-posts.nodetest.mjs (after node build.mjs): the output printed in the posts is what the
// samples print, internal links resolve, and the copy stays inside what we may claim.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { QUESTION_POSTS } from "../content/posts-questions.mjs";

const text = p => [p.title, p.seoTitle, p.description, p.summary, p.tldr, p.body, JSON.stringify(p.faq)].join("\n");
const post = slug => QUESTION_POSTS.find(p => p.slug === slug);
const code = name => fileURLToPath(new URL(`../content/code/${name}`, import.meta.url));
const python = spawnSync("python3", ["--version"]).status === 0;
const run = name => execFileSync("python3", ["-B", code(name)], { encoding: "utf8" }).trim();

test("the hash chain post shows what its sample prints", { skip: !python }, () => {
  assert.ok(post("hash-chained-audit-log-python").body.includes(run("hash-chain.py")));
});

test("the idempotency post shows what its sample prints", { skip: !python }, () => {
  assert.ok(post("ai-agent-idempotency-stop-paying-twice").body.includes(run("run_once_demo.py")));
});

test("the copy stays inside what we may claim", () => {
  for (const p of QUESTION_POSTS) {
    const t = text(p);
    for (const bad of [/—/, /0\.7\.0/, /\bcertified\b/i, /\bnotari[sz]ed\b/i, /\bunbreakable\b/i, /quantum.proof/i, /zero.payload/i, /the (first|only) (tool|product|company|sdk)/i])
      assert.ok(!bad.test(t), `${p.slug}: ${bad}`);
  }
});

test("links to our own pages resolve", { skip: !existsSync(new URL("../dist/index.html", import.meta.url)) }, () => {
  for (const p of QUESTION_POSTS) for (const [, href] of text(p).matchAll(/href="(\/[^"#]+)/g))
    assert.ok(existsSync(new URL(`../dist${href}`, import.meta.url)), `${p.slug}: ${href}`);
});

test("each post is in the sitemap, llms.txt and the blog index", { skip: !existsSync(new URL("../dist/index.html", import.meta.url)) }, () => {
  for (const f of ["sitemap.xml", "llms.txt", "blog/index.html"]) {
    const s = readFileSync(new URL(`../dist/${f}`, import.meta.url), "utf8");
    for (const p of QUESTION_POSTS) assert.ok(s.includes(p.slug), `${f}: ${p.slug}`);
  }
});
