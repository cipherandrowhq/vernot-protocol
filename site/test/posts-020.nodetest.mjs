// node --test test/posts-020.nodetest.mjs: 0.2.0 posts follow the claims rules (no em dashes, no blind
// stamping outside LAUNCH_FEATURES, Rekor not named, public API paths under /v1, no certification claims).
import { test } from "node:test";
import assert from "node:assert/strict";
import { POSTS_020 } from "../content/posts-020.mjs";
import { POSTS } from "../content/posts.mjs";

const text = p => p.title + p.description + p.tldr + p.body + JSON.stringify(p.faq);

test("every 0.2.0 post is in the blog", () => {
  for (const p of POSTS_020) assert.ok(POSTS.some(q => q.slug === p.slug), p.slug);
});

test("claims rules", () => {
  for (const p of POSTS_020) {
    const t = text(p);
    assert.ok(!/—/.test(t), `${p.slug}: em dash`);
    assert.ok(!/rekor/i.test(t), `${p.slug}: Rekor is named only where turned on`);
    assert.ok(!/\/api\/vernot\//.test(t), `${p.slug}: use /v1 paths`);
    assert.ok(!/\b(certified|certifies|compliant with|guarantees compliance)\b/i.test(t), `${p.slug}: certification claim`);
    if (process.env.LAUNCH_FEATURES !== "1") assert.ok(!/blind/i.test(t), `${p.slug}: blind stamping waits on LAUNCH_FEATURES`);
  }
});

test("feature posts appear only when their source is in the tree", async () => {
  const { existsSync } = await import("node:fs");
  const src = f => existsSync(new URL(`../../src/vernot/${f}`, import.meta.url));
  const slugs = POSTS_020.map(p => p.slug);
  assert.equal(slugs.includes("model-provenance-which-model-signed-ai-agent-messages"), src("provenance.ts"));
  assert.equal(slugs.includes("human-approval-receipts-ai-agent-actions"), src("approval.ts"));
});

test("witness post is in and states the limits", () => {
  const p = POSTS_020.find(p => p.slug === "receipt-log-outside-witnesses-cosign-checkpoints");
  assert.match(p.body, /still in staging/);
  assert.match(p.body, /test witness/);
  assert.match(JSON.stringify(p.faq), /None of them endorses VERNOT/);
});

test("agent controls post builds unless AGENT_CONTROLS=0", () => {
  const on = process.env.AGENT_CONTROLS !== "0";
  assert.equal(POSTS.some(p => p.slug === "agent-controls-guardrails-kill-switch-undo-firewall"), on);
});

test("audit pack post claims rules", () => {
  const p = POSTS_020.find(q => q.slug === "ai-agent-audit-pack-eu-ai-act-dora-soc-2-evidence");
  if (!p) return;
  assert.match(text(p), /not a certification/);
  assert.ok(!/\bcompliant\b(?!\?)/i.test(p.body + p.tldr), "never say compliant");
});
