// Every integration page meets the same standard: it says what the partner does and links to it and its quickstart, shows
// the exact sample the code folder holds, gives a use case, how it was tested and questions, and claims no endorsement.
// Page and post link to each other. Run: node --test test/partner-pages.nodetest.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { VOICE_PARTNERS } from "../content/partner-voice.mjs";
import { FRAMEWORK_PARTNERS } from "../content/partner-frameworks.mjs";
import { PAGES, SIDE } from "../content/pages.mjs";
import { POSTS } from "../content/posts.mjs";
import { PARTNER_POSTS, PARTNER_UPDATES, partnerNote } from "../content/partner-posts.mjs";

const NEW = [...VOICE_PARTNERS, ...FRAMEWORK_PARTNERS];
const OLD = ["twilio", "openai-realtime", "pipecat", "crewai", "langchain", "llamaindex", "vercel-ai-sdk", "grok"].map(x => PAGES.find(p => p.path === x + ".html")).filter(Boolean);
const decode = s => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const words = p => decode(p.body.replace(/<pre>[\s\S]*?<\/pre>/g, " ").replace(/<[^>]+>/g, " ") + " " + (p.faq ?? []).map(f => f.q + " " + f.a.replace(/<[^>]+>/g, " ")).join(" "));

for (const p of [...NEW, ...OLD]) {
  test(p.path, () => {
    assert.match(p.body, /<h1>How to sign and verify /);
    assert.match(p.body, /<p class="lede">[^\n]*<a href="https:\/\//, "the opening links to the partner");
    assert.match(p.body, /<a href="https:\/\/[^"]+">its quickstart<\/a>/);
    assert.match(p.body, /Use it to build /);
    for (const id of ["install|cloud|use|relay|how", "tested", "questions"]) assert.match(p.body, new RegExp(`<h2( id="(${id})")?>|How we tested|Tested, and not tested`), id);
    assert.match(p.body, /<h2 id="use(-case)?">Example: /);
    assert.match(p.body, /How we tested it|Tested, and not tested/);
    assert.ok(p.body.includes("__FAQ__") && p.faq.length >= 3, "questions");
    assert.match(words(p), /not reviewed or endorsed/);
    assert.match(words(p), /stop the agent/, "says what VERNOT Cloud controls, not only receipts");
    assert.doesNotMatch(words(p), /@@|undefined|TODO/);
    assert.doesNotMatch(words(p), /—|\bcompliant\b|\bcertified (?!product)|\bnotarized\b|official partner/i);
    assert.ok(PAGES.some(x => x.path === p.path), "registered");
    assert.ok(SIDE.some(([, l]) => l.some(([h]) => h === "/" + p.path)), "in the sidebar");
    const post = p.body.match(/href="\/blog\/([^"]+)\.html">(?:The post|Read the post)/)?.[1];
    if (post) {
      const found = POSTS.find(x => x.slug === post);
      assert.ok(found, `post ${post} exists`);
      if (post !== "pipecat-signed-function-calls-voice-agents") assert.ok((partnerNote(post) + found.body).includes(`/${p.path}"`), `${post} links back to ${p.path}`);
    }
  });
}

test("each page prints exactly the samples in the code folder", () => {
  const dir = new URL("../content/code/partners/", import.meta.url), printed = new Set();
  for (const p of NEW) {
    const blocks = [...p.body.matchAll(/<pre><code>([\s\S]*?)<\/code><\/pre>/g)].map(m => decode(m[1]));
    for (const f of readdirSync(dir)) if (blocks.includes(readFileSync(new URL(f, dir), "utf8").trim())) printed.add(f);
  }
  assert.deepEqual(readdirSync(dir).filter(f => !printed.has(f)), []);
});

test("samples fit on the page", () => {
  for (const p of NEW) for (const [, b] of p.body.matchAll(/<pre><code>([\s\S]*?)<\/code><\/pre>/g))
    for (const line of decode(b).split("\n")) assert.ok(line.length <= 82, `${p.path}: ${line}`);
});

test("every partner line belongs to a post", () => {
  for (const s of [...PARTNER_POSTS, ...PARTNER_UPDATES]) assert.ok(POSTS.some(p => p.slug === s), s);
});
