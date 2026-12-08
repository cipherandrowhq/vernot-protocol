// node --test test/launch-features.nodetest.mjs: launch-feature pages and posts stay hidden unless LAUNCH_FEATURES=1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync, existsSync } from "node:fs";

const content = fileURLToPath(new URL("../content/", import.meta.url));
const load = env => JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", `
  const { PAGES, SIDE } = await import(${JSON.stringify(content + "pages.mjs")});
  const { POSTS } = await import(${JSON.stringify(content + "posts.mjs")});
  const { FEATURE_POSTS } = await import(${JSON.stringify(content + "posts-features.mjs")});
  const { SEO_FEATURE_POSTS } = await import(${JSON.stringify(content + "posts-seo.mjs")});
  const { existsSync } = await import("node:fs");
  const p2 = ${JSON.stringify(content + "posts-features-phase2.mjs")};
  const { PHASE2_POSTS } = existsSync(p2) ? await import(p2) : { PHASE2_POSTS: [] }; // not in the open export
  const { gateway } = await import(${JSON.stringify(content + "gateway.mjs")});
  console.log(JSON.stringify({ paths: PAGES.map(p => p.path), side: JSON.stringify(SIDE), slugs: POSTS.map(p => p.slug),
    feature: [...FEATURE_POSTS, ...SEO_FEATURE_POSTS, ...PHASE2_POSTS].map(p => ({ slug: p.slug, draft: p.draft || "", text: p.title + p.tldr + p.body + JSON.stringify(p.faq || []) })),
    gateway: gateway.body }));
`], { env: { ...process.env, ...env }, encoding: "utf8" }));

const off = load({ LAUNCH_FEATURES: "" });
const on = load({ LAUNCH_FEATURES: "1" });
// The open export leaves the Phase 2 posts out until they ship.
const hasPhase2 = existsSync(content + "posts-features-phase2.mjs");

test("flag off: no gateway page, side link or feature posts", () => {
  assert.ok(!off.paths.includes("gateway.html"));
  assert.ok(!off.side.includes("/gateway.html"));
  for (const p of off.feature) assert.ok(!off.slugs.includes(p.slug), p.slug);
});

test("flag on: gateway page, side link and every feature post", () => {
  assert.ok(on.paths.includes("gateway.html"));
  assert.ok(on.side.includes("/gateway.html"));
  for (const p of on.feature) assert.ok(on.slugs.includes(p.slug), p.slug);
});

test("delegation grants post is final and its code uses names the SDK exports", () => {
  const d = on.feature.find(p => p.slug.startsWith("delegation-grants"));
  assert.ok(d && d.draft === "");
  const src = new URL("../../../src/vernot/index.ts", import.meta.url);
  if (!existsSync(src)) return; // the open export has no worker source
  const index = readFileSync(src, "utf8");
  for (const name of ["issueGrant", "verifyDelegation", "checkMessageDelegation"]) assert.match(index, new RegExp(`\\b${name}\\b`), name);
  assert.match(readFileSync(new URL("../../../src/vernot/delegation.ts", import.meta.url), "utf8"), /DELEGATION_META_KEY = "vernot\.delegation_chain"/);
  assert.match(d.text, /vernot\.delegation_chain/);
});

test("phase 2 posts are not drafts now that PRs 141, 161 and 177 have merged", { skip: !hasPhase2 }, () => {
  for (const slug of ["wrap-any-mcp-server-signed-trail", "live-view-see-a-signed-message-refused"]) {
    const p = on.feature.find(f => f.slug === slug);
    assert.ok(p && !p.draft, slug);
  }
});

test("agent sign-up post never says an agent accepts terms or pays", { skip: !hasPhase2 }, () => {
  const t = on.feature.find(f => f.slug === "ai-agents-sign-up-people-confirm").text;
  assert.match(t, /never accepts terms or pays/);
  assert.ok(!/(agent|it) (can|will) (pay|accept the|accept terms)/i.test(t));
});

test("feature copy follows the wording rules", () => {
  for (const t of [on.gateway, ...on.feature.map(p => p.text)]) {
    const plain = t.replace(/<[^>]+>/g, " ");
    assert.ok(!/—/.test(plain), "em dash");
    assert.ok(!/(?<!not )immutable/i.test(plain), "immutable");
    assert.ok(!/must have/i.test(plain), "must have");
    assert.ok(!/(did not|didn't|could not|couldn't) (choose|pick)/i.test(plain), "sender did not choose");
    assert.ok(!/(key|sandbox)[^.]{0,40}\bemailed\b/i.test(plain), "emailed key");
    assert.ok(!/replac\w+ on-chain/i.test(plain), "replaces on-chain signatures");
    assert.ok(!/prov\w+ (which|that a|the) (human|person)/i.test(plain.replace(/not prove that a person/gi, "")), "grant proves a human");
  }
});
