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

// What the kits hand back: one "publicKey" key record beside the records (Flowise, Activepieces, the
// Chrome extension), and n8n's list of items with that object under "vernot".
const kit = () => { const j = JSON.parse(s.withkeys); return { trailId: "trail_x", verified: true, records: j.records, publicKey: j.keys[0] }; };

test("a kit's output is read with the one public key it carries", async () => {
  const r = await V.view(JSON.stringify(kit()), { keys: V.noRegistry() });
  assert.equal(r.verdict, "review");
  assert.match(check(r, "key").detail, /came with the file/);
  const bad = await V.view(JSON.stringify({ ...kit(), publicKey: { key_id: "x" } }), { keys: V.noRegistry() });
  assert.equal(bad.verdict, "unreadable");
});

test("n8n's output opens as pasted; several trails at once are refused with the reason", async () => {
  const item = { order: "A1", vernot: kit() };
  for (const t of [[item], item]) {
    const r = await V.view(JSON.stringify(t), { keys: V.noRegistry() });
    assert.equal(r.kind, "trail");
    assert.equal(r.verdict, "review");
    assert.equal(r.records, item.vernot.records.length);
  }
  const two = await V.view(JSON.stringify([item, item]), opts);
  assert.equal(two.verdict, "unreadable");
  assert.match(two.summary, /2 trails/);
});

const down = { name: "the VERNOT registry", resolver: { resolve: async () => { throw new Error("registry_unavailable"); } } };

test("a registry that does not answer is not a verdict on the trail", async () => {
  for (const t of [s.approved, s.withkeys, s.approval]) {
    const r = await V.view(t, { ...opts, keys: down });
    assert.equal(r.verdict, "unreadable");
    assert.match(r.summary, /did not answer.*neither confirmed nor refused/);
  }
});

test("a registry that stops answering part way never hides a changed record or passes a trail", async () => {
  const lines = s.edited.trim().split("\n");
  const signer = JSON.parse(lines[0]).envelope.key_id;
  const partly = { name: "r", resolver: { resolve: async id => { if (id === signer) return demo.keys.resolver.resolve(id); throw new Error("registry_unavailable"); } } };
  assert.equal((await V.view(s.edited, { ...opts, keys: partly })).verdict, "invalid");
  assert.equal((await V.view(s.approved, { ...opts, keys: partly })).verdict, "unreadable");
});

test("a long trail asks the registry for each key once", async () => {
  const asked = [];
  const keys = { ...demo.keys, resolver: { resolve: id => { asked.push(id); return demo.keys.resolver.resolve(id); } } };
  assert.equal((await V.view(s.approved, { ...opts, keys })).verdict, "valid");
  assert.equal(asked.length, new Set(asked).size);
});

// verify.html (assets/checker.js) reads single messages. It must know a trail when it sees one.
test("the Verify page's bundle tells a trail or approval from a broken message", async () => {
  vm.runInContext(readFileSync(new URL("../assets/checker.js", import.meta.url), "utf8") + ";globalThis.C = VernotChecker;", ctx);
  const C = ctx.C;
  const item = { vernot: kit() };
  for (const t of [s.approved, s.approved.split("\n")[0], s.withkeys, s.approval, JSON.stringify(kit()), JSON.stringify([item]), JSON.stringify(item), JSON.stringify(JSON.parse(s.withkeys).records)]) assert.equal(C.isTrailInput(t), true, t.slice(0, 60));
  for (const t of ["", "EQAAAQ==", "{not json", "[]", "[1]", '{"wire":"EQAAAQ=="}', '{"id":"a","type":"t","content":"c"}', "null"]) assert.equal(C.isTrailInput(t), false, t);
});

// Whatever verifyTrail refuses, the page must refuse: anything in a record that differs from what was signed.
const recsOf = (t, f) => { const r = t.trim().split("\n").map(x => JSON.parse(x)); f(r); return r.map(x => JSON.stringify(x)).join("\n"); };
const FORGED = {
  "a changed amount": r => { r[0].values = { arguments: { amount: "98000.00 USD" } }; },
  "a changed time": r => { r[2].signed_at = "2020-01-01T00:00:00.000Z"; },
  "a changed fingerprint": r => { r[2].wire_sha256 = "0".repeat(64); },
  "a position that is not a whole number": r => { for (const x of r) delete x.stamp; r[1].seq = 1.5; },
  "a deleted approval hidden by a bad position": r => { for (const x of r) delete x.stamp; r.splice(1, 1); r[0].seq = 0.5; },
  "a changed approval": r => { r[1].approval.principal = "mailto:mallory@example.com"; },
};
test("a trail the library refuses never checks out", async () => {
  for (const [what, f] of Object.entries(FORGED)) {
    const r = await V.view(recsOf(s.approved, f), opts);
    assert.equal(r.verdict, "invalid", what);
    assert.ok(r.checks.some(c => c.state === "fail"), what);
  }
  const amount = await V.view(recsOf(s.approved, FORGED["a changed amount"]), opts);
  assert.match(amount.summary, /shown beside this record/);
  assert.doesNotMatch(JSON.stringify(amount.steps), /98000/);
});

test("the approvals line does not vouch for an approval that belongs to another call", async () => {
  const other = JSON.parse((await (await V.makeViewerDemo()).samples()).approved.trim().split("\n")[1]).approval;
  const r = await V.view(recsOf(s.approved, x => { x[1].approval = other; }), opts);
  assert.equal(r.verdict, "invalid");
  assert.equal(check(r, "approvals").state, "fail");
});

test("an outage does not hide a fault that was already proven", async () => {
  const signer = JSON.parse(s.approved.split("\n")[0]).envelope.key_id;
  const partly = { name: "r", resolver: { resolve: async id => { if (id === signer) return demo.keys.resolver.resolve(id); throw new Error("registry_unavailable"); } } };
  assert.equal((await V.view(recsOf(s.approved, FORGED["a changed amount"]), { ...opts, keys: partly })).verdict, "invalid");
  const j = { records: s.approved.trim().split("\n").map(x => JSON.parse(x)), head: "0".repeat(64) };
  const r = await V.view(JSON.stringify(j), { ...opts, keys: down });
  assert.equal(r.verdict, "invalid");
  assert.doesNotMatch(check(r, "key").detail, /Not found/);
  // Text in the file cannot pass itself off as an outage.
  const named = await V.view(recsOf(s.approved, x => { x[0].values = { unavailable: 1 }; }), { ...opts, keys: partly });
  assert.equal(named.verdict, "invalid");
});

test("one message with a receipt asks the registry once, so a busy registry cannot refuse the receipt", async () => {
  const cd = await V.makeDemo(), all = await cd.samples();
  const m = Object.values(all).find(x => x.receipt);
  let n = 0;
  const once = { ...cd.keys, resolver: { resolve: id => { if (n++ > 1) throw new Error("registry_unavailable"); return cd.keys.resolver.resolve(id); } } };
  const r = await V.check(m.wire, m.receipt, { keys: once, receiptTrust: cd.receiptTrust, seen: V.newSeenList() });
  assert.equal(r.checks.find(c => c.id === "receipt").state, "pass");
});

test("nothing unsigned is shown as checked after the first break", async () => {
  const other = s.approval;
  const r = await V.view(recsOf(s.edited, x => { x[2].values = { output: "FORGED refund" }; x[4].stamp = { status: "stamped", receipt: {} }; x[1].approval = JSON.parse(other); }), opts);
  assert.equal(r.verdict, "invalid");
  assert.doesNotMatch(JSON.stringify(r.steps), /FORGED/);
  assert.ok(r.steps.every(x => x.receipt?.state !== "pass" && x.approval?.state !== "pass"));
  const said = await V.view(recsOf(s.approved, x => { x[2].stamp = { status: "logged in the public log, checked" }; }), opts);
  assert.doesNotMatch(JSON.stringify(said), /public log, checked/);
});

test("damaged fields are named as damage, not a crash", async () => {
  for (const f of [x => { x[2].stamp = {}; }, x => { x[0].envelope.key_id = 7; }, x => { x[0].envelope.key_id = {}; }]) assert.ok((await V.view(recsOf(s.approved, f), opts)).verdict);
});

test("a missing record is reported against the steps that were there", async () => {
  const r = await V.view(recsOf(s.approved, x => { x.splice(1, 1); }), opts);
  assert.match(r.summary, /Step 1 checks out\.$/);
});

test("an approval whose agent can't be looked up is not confirmed; the caller's own fields don't get in the way", async () => {
  const approver = JSON.parse(s.approval).approver;
  const partly = { name: "r", resolver: { resolve: async id => { if (id === approver) return demo.keys.resolver.resolve(id); throw new Error("registry_unavailable"); } } };
  assert.equal((await V.view(s.approval, { ...opts, keys: partly })).verdict, "unreadable");
  assert.equal((await V.view(JSON.stringify({ approval: { by: "jane" }, vernot: kit() }), opts)).kind, "trail");
  assert.equal((await V.view(JSON.stringify({ ...kit(), vernot: { version: 1 } }), opts)).verdict, "valid");
  assert.equal(ctx.C.isTrailInput(`[${s.approval}]`), false);
});

// A registry whose records differ from the sample one: { key_id: { revoked_at } }.
const but = over => ({ ...demo.keys, resolver: { resolve: async id => { const r = await demo.keys.resolver.resolve(id); return r && { ...r, ...over[id] }; } } });
const agentKey = JSON.parse(s.approved.split("\n")[0]).envelope.key_id, approverKey = JSON.parse(s.approval).approver;
const anHourOn = () => new Date(Date.now() - 1000).toISOString();

test("a stamped trail stays readable after its agent's key is revoked, and its approvals are still checked", async () => {
  const keys = but({ [agentKey]: { revoked_at: anHourOn() } });
  const r = await V.view(s.approved, { ...opts, keys });
  assert.equal(r.verdict, "review");
  assert.ok(r.steps.every(x => x.problem === undefined));
  assert.equal(r.steps[1].approval.state, "pass");
  const forged = recsOf(s.approved, x => { x[1].approval.sig = x[1].approval.sig.replace(/^./, c => c === "A" ? "B" : "A"); });
  assert.equal((await V.view(forged, { ...opts, keys })).verdict, "invalid");
});

test("a revoked key stops the check: later steps, signatures and order are not vouched for", async () => {
  const t = recsOf(s.approved, x => { delete x[1].stamp; x[3].stamp.receipt = {}; });
  const r = await V.view(t, { ...opts, keys: but({ [agentKey]: { revoked_at: anHourOn() } }) });
  assert.equal(r.verdict, "invalid");
  assert.ok(r.steps.slice(1).every(x => x.receipt?.state !== "pass"));
  for (const id of ["sigs", "chain", "sealed"]) assert.notEqual(check(r, id).state, "pass", id);
});

test("a revoked approver is named as the reason", async () => {
  const r = await V.view(s.approved, { ...opts, keys: but({ [approverKey]: { revoked_at: "2020-01-01T00:00:00.000Z" } }) });
  assert.equal(r.verdict, "invalid");
  assert.doesNotMatch(r.summary, /undefined/);
});

test("a pinned key is a caution here as on the Verify page", async () => {
  const b64 = async id => Buffer.from((await demo.keys.resolver.resolve(id)).public_key).toString("base64");
  const r = await V.view(s.approved, { ...opts, keys: await V.pinnedKey(await b64(agentKey), demo.keys) });
  assert.equal(r.verdict, "review");
  assert.equal(check(r, "status").state, "warn");
  const other = await V.view(s.approved, { ...opts, keys: await V.pinnedKey(await b64(approverKey), demo.keys) });
  assert.match(check(other, "key").detail, /found in the VERNOT registry/);
});
