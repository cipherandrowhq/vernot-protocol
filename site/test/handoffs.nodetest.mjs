// node --test test/handoffs.nodetest.mjs (after node build.mjs): signed handoff chain page, the
// protocol comparison, and the wording rules for the non-repudiation pitch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HC_COLS, HC_ROWS } from "../content/handoff-compare.mjs";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const read = f => readFileSync(join(dist, f), "utf8");
const text = h => h.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");
const walk = d => readdirSync(d).flatMap(f => statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]);

test("the comparison module is the same file on both sites", () => {
  const cr = fileURLToPath(new URL("../../cipherandrow/content/handoff-compare.mjs", import.meta.url));
  if (!existsSync(cr)) return; // exported alone
  assert.equal(readFileSync(cr, "utf8"), readFileSync(new URL("../content/handoff-compare.mjs", import.meta.url), "utf8"));
});

test("comparison has the three asked-for rows, every column filled", () => {
  const names = HC_ROWS.map(r => r[0]).join(" | ");
  for (const w of ["handoff chain", "Tamper-evident receipt log", "Post-quantum signatures"]) assert.ok(names.includes(w), w);
  for (const [, cells] of HC_ROWS) {
    assert.equal(cells.length, HC_COLS.length);
    for (const [lv] of cells) assert.ok(["yes", "part", "no"].includes(lv));
  }
});

test("handoff chains page: drop-ins, limits and the table", () => {
  const t = text(read("handoff-chains.html"));
  for (const w of ["VernotCallbackHandler", "VernotRunHooks", "withVernotAgents", "verifyTrail", "verify_trail",
    "non-repudiation for what the agent signed", "Does not prove the content is true", "Does not prove the agent recorded every step",
    "Tamper-evident, not immutable", "RFC 9964", "Agent Cards", "@vernotprotocol/sdk"]) assert.ok(t.includes(w), w);
  assert.ok(!t.includes("@vernot/sdk"));
});

test("home why band, industries section and the build-it-yourself post", () => {
  const home = read("index.html");
  assert.ok(home.includes('href="/handoff-chains.html"') || home.includes('href="handoff-chains.html"'));
  assert.match(text(home), /Proof of every handoff/);
  assert.match(text(read("industries.html")), /Finance, freight and insurance: proof of every handoff/);
  const post = text(read("blog/build-your-own-agent-signing.html"));
  for (const w of ["Context strings", "Replay", "Byte-stable encoding", "Key rotation", "Hybrid keys", "cannot build in-house", "you can build a lot of it"]) assert.ok(post.includes(w), w);
});

test("wording: tamper-evident not immutable, will need not must have, no 'No RSA anywhere'", () => {
  for (const f of walk(dist).filter(f => /\.(html|txt|md)$/.test(f))) {
    const t = text(readFileSync(f, "utf8"));
    assert.ok(!/(?<!not )\bimmutable\b/i.test(t), `${f.slice(dist.length)} says immutable`);
    assert.ok(!/\bmust have\b/i.test(t), `${f.slice(dist.length)} says must have`);
    assert.ok(!t.includes("No RSA anywhere"), f.slice(dist.length));
  }
});
