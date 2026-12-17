// SPDX-License-Identifier: Apache-2.0
/**
 * Python and TypeScript check each other's agent trails (vernot.trail / src/vernot/trail.ts).
 *   npx tsx kit/vernot-py/scripts/trail-interop.ts sign            -> trails signed by TypeScript
 *   npx tsx kit/vernot-py/scripts/trail-interop.ts verify <file>   -> verifies trails signed by Python
 *   npx tsx kit/vernot-py/scripts/trail-interop.ts identity <file> -> loadOrCreateIdentity: key_id, alg, file mode
 *   npx tsx kit/vernot-py/scripts/trail-interop.ts sealed          -> TypeScript trails closed with seal()
 *   npx tsx kit/vernot-py/scripts/trail-interop.ts stamped         -> a sealed trail with receipts, plus attester and log keys
 *   npx tsx kit/vernot-py/scripts/trail-interop.ts redactable      -> redactable trails (values kept), plus one salted digest
 *   npx tsx kit/vernot-py/scripts/trail-interop.ts approved        -> trails with a human approval and a model record
 */
import { readFileSync, statSync } from "node:fs";
import { loadOrCreateIdentity } from "../../../src/vernot/identityFile";
import { createIdentity, publicRecord, vernot, type WireFormat } from "../../../src/vernot/sdk";
import { Trail, verifyTrail, valueDigest, type TrailRecord } from "../../../src/vernot/trail";
import { bytesToHex, hexToBytes } from "../../../src/vernot/codebook";
import { generateMLDSA44KeyPair } from "../../../src/vernot/encoderNQ";
import { LocalAttester, MemoryLogStore, ReceiptLog } from "../../../src/vernot/receipts/log";
import { StaticKeyResolver } from "../../../src/vernot/verifier";
import type { Stamper } from "../../../src/vernot/stampQueue";
import { signApproval } from "../../../src/vernot/approval";
import { issueGrant } from "../../../src/vernot/delegation";
import { modelProvenance } from "../../../src/vernot/provenance";

const cases = [false, true].flatMap((hybrid) => (["binary", "json"] as WireFormat[]).map((format) => ({ hybrid, format })));

async function main(): Promise<void> {
  const [mode, file] = process.argv.slice(2);
  if (mode === "redactable") {
    const out = [];
    for (const c of cases) {
      const me = await createIdentity({ hybrid: c.hybrid, seed: new Uint8Array(c.hybrid ? 64 : 32).fill(0x24) });
      const t = new Trail({ identity: me, peers: [], format: c.format }, { redactable: true });
      await t.call("k", "pay", { amount: 2150.5, to: "café ✓" });
      await t.result("k", { ok: true });
      await t.handoff("triage", "pricing");
      await t.output("done", "pricing");
      await t.seal();
      out.push({ ...c, key_id: me.keyId, public_key: bytesToHex(me.publicKey), alg: me.alg, records: t.records });
    }
    const digest = await valueDigest({ amount: 2150.5, to: "café ✓" }, "00112233445566778899aabbccddeeff");
    console.log(JSON.stringify({ cases: out, digest }));
  } else if (mode === "resume-sign") {
    // Unsealed trails with one call still open, for Python to resume.
    const out = [];
    for (const c of cases) {
      const me = await createIdentity({ hybrid: c.hybrid, seed: new Uint8Array(c.hybrid ? 64 : 32).fill(0x2a) });
      const t = new Trail({ identity: me, peers: [], format: c.format });
      await t.call("k", "quote", { lane: "CHI→DAL" });
      await t.result("k", "ok");
      await t.call("open", "pay", { amount: 5 });
      out.push({ ...c, key_id: me.keyId, public_key: bytesToHex(me.publicKey), alg: me.alg, records: t.records });
    }
    console.log(JSON.stringify(out));
  } else if (mode === "resume-continue") {
    // Trails written by Python with one call open: resume, answer it, seal, verify.
    const input = JSON.parse(readFileSync(file!, "utf8")) as { hybrid: boolean; format: WireFormat; records: TrailRecord[] }[];
    const res = [];
    for (const c of input) {
      const me = await createIdentity({ hybrid: c.hybrid, seed: new Uint8Array(c.hybrid ? 64 : 32).fill(0x2b) });
      const v = vernot({ identity: me, peers: [publicRecord(me)], format: c.format });
      const t = await Trail.resume(v, c.records);
      await t.result(t.openCalls()[0], "paid");
      await t.seal();
      const rep = await verifyTrail(t.records, [publicRecord(me)], { requireSealed: true });
      res.push({ ok: rep.ok, records: rep.records, problems: rep.problems, unanswered: rep.unansweredCalls });
    }
    console.log(JSON.stringify(res));
  } else if (mode === "approved") {
    const out = [];
    for (const c of cases) {
      const me = await createIdentity({ hybrid: c.hybrid, seed: new Uint8Array(c.hybrid ? 64 : 32).fill(0x26) });
      const jane = await createIdentity({ hybrid: !c.hybrid, seed: new Uint8Array(c.hybrid ? 32 : 64).fill(0x27) });
      const app = await createIdentity({ seed: new Uint8Array(32).fill(0x28) });
      const model = await modelProvenance({ provider: "anthropic", model: "claude-opus-5-5", systemPrompt: "café ✓" });
      const t = new Trail({ identity: me, peers: [], format: c.format, model });
      const call = await t.call("k", "transfer_funds", { to: "acct_9", amount: 900 });
      // ML-DSA-44 agents get an approval from the person's key; composite agents one from an app under her grant.
      const chain = c.hybrid ? [await issueGrant(jane, { subject: app.keyId, scope: ["approve:mcp:tool:*"], principal: "mailto:jane@acme.example" })] : undefined;
      const a = await signApproval(c.hybrid ? app : jane, { agent: me.keyId, action: "mcp:tool:transfer_funds", target: call.wire_sha256, trail: t.trailId, reason: "ok ✓", method: "passkey", ttlMs: 600_000, chain });
      await t.approval("k", a);
      await t.result("k", { ok: true });
      await t.seal();
      const keys = [me, jane, app].map((x) => ({ key_id: x.keyId, public_key: bytesToHex(x.publicKey), alg: x.alg }));
      out.push({ ...c, key_id: me.keyId, public_key: bytesToHex(me.publicKey), alg: me.alg, records: t.records, keys, approvers: [jane.keyId], require: ["transfer_funds"], require_sealed: true });
    }
    console.log(JSON.stringify(out));
  } else if (mode === "sealed") {
    const out = [];
    for (const c of cases) {
      const me = await createIdentity({ hybrid: c.hybrid, seed: new Uint8Array(c.hybrid ? 64 : 32).fill(0x23) });
      const t = new Trail({ identity: me, peers: [], format: c.format });
      await t.call("k", "quote", { lane: "CHI→DAL" });
      await t.result("k", "ok");
      await t.seal();
      out.push({ ...c, key_id: me.keyId, public_key: bytesToHex(me.publicKey), alg: me.alg, records: t.records });
    }
    console.log(JSON.stringify(out));
  } else if (mode === "stamped") {
    const me = await createIdentity();
    const [attester, logKey] = await Promise.all([generateMLDSA44KeyPair(), generateMLDSA44KeyPair()]);
    const origin = "trail.test/vernot/v1";
    const log = new ReceiptLog({ store: new MemoryLogStore(), origin, attester: new LocalAttester({ keyPair: attester, resolver: new StaticKeyResolver([publicRecord(me, "agent", "owner")]) }), logKey });
    const stamper = { stamp: async (w: Uint8Array) => ({ status: "stamped" as const, receipt: await log.attest(w) }) } as unknown as Stamper;
    const t = new Trail({ identity: me, peers: [] }, { stamper, stamp: "required" });
    await t.call("k", "transfer", { amount: 10 });
    await t.result("k", "ok");
    await t.output("done");
    await t.seal();
    console.log(JSON.stringify({ key_id: me.keyId, public_key: bytesToHex(me.publicKey), alg: me.alg, records: t.records,
      attester: { key_id: attester.keyId, public_key: bytesToHex(attester.publicKey) }, log: { public_key: bytesToHex(logKey.publicKey), origin } }));
  } else if (mode === "sign") {
    const out = [];
    for (const c of cases) {
      const me = await createIdentity({ hybrid: c.hybrid, seed: new Uint8Array(c.hybrid ? 64 : 32).fill(0x21) });
      const t = new Trail({ identity: me, peers: [], format: c.format });
      await t.call("k", "quote", { lane: "CHI→DAL", miles: 1000, rate: 2.15 });
      await t.result("k", "café ✓ $2150.00");
      await t.handoff("triage", "pricing");
      await t.output({ answer: "x".repeat(70_000) }, "pricing");
      out.push({ ...c, key_id: me.keyId, public_key: bytesToHex(me.publicKey), alg: me.alg, records: t.records });
    }
    console.log(JSON.stringify(out));
  } else if (mode === "verify") {
    type Key = { key_id: string; public_key: string; alg: string };
    const cs = JSON.parse(readFileSync(file, "utf8")) as (Key & { records: TrailRecord[]; require_sealed?: boolean; keys?: Key[]; approvers?: string[]; require?: string[] })[];
    const res = [];
    for (const c of cs) {
      const peer = (k: Key) => ({ key_id: k.key_id, public_key: hexToBytes(k.public_key), algorithm: k.alg, agent_id: "", owner: "", registered_at: "2026-01-01T00:00:00Z", expires_at: null, revoked_at: null });
      const peers = (c.keys ?? [c]).map(peer);
      const r = await verifyTrail(c.records, peers as any, {
        requireSealed: c.require_sealed === true,
        ...(c.approvers ? { approvals: { approvers: c.approvers, require: c.require }, to: c.key_id } : {}),
      });
      res.push({ ok: r.ok, problems: r.problems, records: r.records, sealed: r.sealed, approvals: r.approvals, models: r.models });
    }
    console.log(JSON.stringify(res));
  } else if (mode === "identity") {
    const kind = process.argv[4];
    const id = await loadOrCreateIdentity(file, kind === "ML-DSA-65" || kind === "ML-DSA-87" ? { alg: kind } : { hybrid: kind === "hybrid" });
    console.log(JSON.stringify({ key_id: id.keyId, alg: id.alg, mode: statSync(file).mode & 0o777 }));
  } else {
    console.error("usage: trail-interop.ts sign | sealed | stamped | verify <file> | identity <file>");
    process.exit(2);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
