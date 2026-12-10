// The receipt viewer (receipts.html) explains trails and approvals and refuses changed ones.
// Runs the BUILT bundle (assets/viewer.js) the way the page does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const ctx = vm.createContext({ console, crypto: globalThis.crypto, TextEncoder, TextDecoder, atob, btoa, performance, fetch, URL, setTimeout, clearTimeout, CompressionStream, DecompressionStream, Blob, Response });
vm.runInContext(readFileSync(new URL("../assets/viewer.js", import.meta.url), "utf8") + ";globalThis.V = VernotViewer;", ctx);
const V = ctx.V;
const demo = await V.makeViewerDemo();
const s = await demo.samples();
const opts = { keys: demo.keys, receiptTrust: demo.receiptTrust };
const check = (r, id) => r.checks.find(c => c.id === id);

test("each sample shows the verdict it is meant to show", async () => {
  const want = { approved: "valid", edited: "invalid", denied: "invalid", open: "review", approval: "valid" };
  for (const [k, v] of Object.entries(want)) assert.equal((await V.view(s[k], opts)).verdict, v, k);
});

test("an approved, stamped trail reads as steps with the person, the model and receipts", async () => {
  const r = await V.view(s.approved, opts);
  assert.equal(r.kind, "trail");
  assert.equal(r.records, 5);
  assert.equal(r.sealed, true);
  assert.match(r.steps[0].title, /transfer_funds/);
  assert.match(r.steps[0].details[0][1], /48,000\.00 USD/);
  const ap = r.steps[1].approval;
  assert.equal(ap.decision, "approved");
  assert.equal(ap.principal, "mailto:jane@example.com");
  assert.equal(ap.method, "passkey");
  assert.equal(ap.state, "pass");
  assert.equal(r.steps[1].receipt.state, "pass");
  assert.equal(r.models[0].model, "example-model-2");
  assert.equal(check(r, "receipts").state, "pass");
});

test("a changed tool call fails at that step and hides its content", async () => {
  const r = await V.view(s.edited, opts);
  assert.equal(r.steps[0].state, "fail");
  assert.match(r.steps[0].problem, /changed after it was signed/);
  assert.deepEqual([...r.steps[0].details], []);
  assert.ok(r.steps.slice(1).every(x => x.state === "skip"));
  assert.match(r.summary, /^Step 1:/);
});

test("a tool that ran after a person said no is flagged", async () => {
  const r = await V.view(s.denied, opts);
  assert.equal(r.headline, "An approval was not followed");
  assert.equal(r.steps[2].state, "fail");
  assert.equal(check(r, "followed").state, "fail");
});

test("a trail with no closing record is a caution", async () => {
  const r = await V.view(s.open, opts);
  assert.equal(check(r, "sealed").state, "warn");
});

test("keys carried in the file verify but are marked unconfirmed", async () => {
  const r = await V.view(s.withkeys, { keys: V.noRegistry() });
  assert.equal(r.verdict, "review");
  assert.equal(check(r, "key").state, "warn");
  assert.match(check(r, "key").detail, /came with the file/);
});

test("with no keys at all the agent is unknown", async () => {
  const r = await V.view(s.approved, { keys: V.noRegistry() });
  assert.equal(r.verdict, "invalid");
  assert.equal(r.headline, "Unknown agent");
});

test("a file's keys never override the registry", async () => {
  const j = JSON.parse(s.withkeys);
  j.keys[0].owner = "Someone Else";
  const r = await V.view(JSON.stringify(j), opts);
  assert.equal(r.agent.owner, "Example Bank");
  assert.equal(check(r, "key").state, "pass");
});

test("a changed approval does not hold", async () => {
  const a = JSON.parse(s.approval);
  a.action = "mcp:tool:delete_account";
  const r = await V.view(JSON.stringify(a), opts);
  assert.equal(r.kind, "approval");
  assert.equal(r.verdict, "invalid");
  assert.match(r.approval.detail, /changed after signing/);
});

test("a single signed message is left to the checker; junk is unreadable", async () => {
  assert.equal(await V.view("EQAAAQ==", opts), null);
  assert.equal(V.inputKind("EQAAAQ=="), "message");
  assert.equal((await V.view("{not json", opts)).verdict, "unreadable");
});

test("share links round trip and refuse damage", async () => {
  const f = await V.shareFragment(s.approved);
  assert.ok(f.startsWith("v1.") && f.length <= V.SHARE_MAX);
  assert.equal(await V.readFragment("#" + f), s.approved.trim());
  await assert.rejects(V.readFragment("v1.AAAA" + f.slice(10)));
  await assert.rejects(V.readFragment("m=abc"), /not a VERNOT viewer link/);
});

test("one approval record on its own reads as a trail record, not a bare approval", async () => {
  const rec = s.approved.split("\n")[1];
  assert.equal(V.inputKind(rec), "trail");
  const r = await V.view(rec, opts);
  assert.equal(r.kind, "trail");
  assert.equal(r.steps[0].approval.decision, "approved");
});
