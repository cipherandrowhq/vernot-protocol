// SPDX-License-Identifier: Apache-2.0
/**
 * Receipts made by the TypeScript receipt log, for tests/test_receipts.py.
 *   npx tsx kit/vernot-py/scripts/receipt-interop.ts
 * Prints JSON: keys, real receipts for NQ2, NQ3, NQ v1, BQE suites 0x03 / 0x04 and a blind request,
 * batched receipts (one signature over a batch root), receipts tampered in known ways with the
 * TypeScript verdict for each, and RFC 9162 proofs.
 */
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import type { VernotJ } from "../../../src/vernot/core";
import { encodeVernotNQ, encodeVernotNQ2, encodeVernotNQ3 } from "../../../src/vernot/encoderNQ";
import { encodeVernotBQE } from "../../../src/vernot/encoderBQE";
import { StaticKeyResolver, type KeyRecord } from "../../../src/vernot/verifier";
import { b64url } from "../../../src/vernot/mcpEnvelope";
import { xwingPublicKey } from "../../../src/vernot/xwingKeys";
import { createHash } from "node:crypto";
import { ReceiptLog, MemoryLogStore, LocalAttester } from "../../../src/vernot/receipts/log";
import { verifyReceipt, type Receipt, type ReceiptVerifyOptions, type PinnedCheckpoint } from "../../../src/vernot/receipts/attestation";
import { verifyCheckpoint } from "../../../src/vernot/receipts/checkpoint";
import { MerkleTree, MemoryNodeStore, leafHash } from "../../../src/vernot/receipts/merkle";
import { blindStampRequest } from "../../../src/vernot/receipts/blind";

const ORIGIN = "receipts.example/vernot/v1";
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const kp = (n: number) => { const k = ml_dsa44.keygen(new Uint8Array(32).fill(n)); return { ...k, keyId: createHash("sha256").update(k.publicKey).digest("hex") }; };
const rec = (k: ReturnType<typeof kp>, extra: Partial<KeyRecord> = {}): KeyRecord => ({
  key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: "a", owner: "o",
  registered_at: "2026-12-01T00:00:00.000Z", expires_at: null, revoked_at: null, formats: ["NQ", "NQ2", "NQ3", "BQE3", "BQE4"], ...extra,
});
const msg = (id: string): VernotJ => ({
  id, type: "agent_message", content: "Ship lane CHI-DAL at $2.10", confidence: null, metadata: {}, timestamp: "2026-12-04T12:00:00.000Z", signature: "",
});
const clone = (r: Receipt): Receipt => JSON.parse(JSON.stringify(r));

async function main() {
  const [sender, recipient, attester, logKey] = [0x61, 0x62, 0x63, 0x64].map(kp);
  const xw = { publicKey: xwingPublicKey(new Uint8Array(32).fill(0x65)) };
  let clock = Date.parse("2026-12-04T12:00:05.000Z");
  const now = () => clock;
  const signers = new StaticKeyResolver([rec(sender), rec(recipient)]);
  const log = new ReceiptLog({ store: new MemoryLogStore(), origin: ORIGIN, attester: new LocalAttester({ keyPair: attester, resolver: signers, now }), logKey, now, checkpointReuseMs: 0 });
  const wires: Record<string, Uint8Array> = {
    nq2: await encodeVernotNQ2(msg("msg_nq2"), sender.secretKey, sender.publicKey, recipient.keyId),
    nq3: await encodeVernotNQ3(msg("msg_nq3"), sender.secretKey, sender.publicKey, recipient.keyId),
    nq1: await encodeVernotNQ(msg("msg_nq1"), sender.secretKey, sender.publicKey),
    bqe3: await encodeVernotBQE(msg("msg_bqe3"), sender.secretKey, sender.publicKey, xw.publicKey, { suite: 0x03, nowMs: clock }),
    bqe4: await encodeVernotBQE(msg("msg_bqe4"), sender.secretKey, sender.publicKey, xw.publicKey, { suite: 0x04, nowMs: clock }),
  };
  const nq2Blind = await encodeVernotNQ2(msg("msg_blind"), sender.secretKey, sender.publicKey, recipient.keyId);
  const blindReq = blindStampRequest(nq2Blind, sender.publicKey);
  const receipts: { name: string; wire_b64: string; full_wire_b64?: string; receipt: Receipt }[] = [];
  for (const [name, w] of Object.entries(wires)) {
    receipts.push({ name, wire_b64: b64(w), receipt: await log.attest(w) });
    clock += 1000;
  }
  receipts.push({ name: "blind", wire_b64: b64(blindReq), full_wire_b64: b64(nq2Blind), receipt: await log.attest(blindReq) });
  clock += 1000;
  // A fresh receipt for entry 0 against the whole tree, and monitor-style consistency proofs.
  receipts.push({ name: "nq2_latest", wire_b64: b64(wires.nq2), receipt: await log.receipt(0) });
  const checkpoints = receipts.map((r) => ({ size: r.receipt.inclusion.tree_size, note: r.receipt.checkpoint }));
  const consistency = [];
  for (const a of checkpoints) for (const b of checkpoints) {
    if (a.size <= b.size) consistency.push({ first: a.size, second: b.size, proof: log.consistency(a.size, b.size) });
  }

  // Tampered receipts and option changes, each with the TypeScript verdict.
  const attesters = new StaticKeyResolver([rec(attester)]);
  const base: ReceiptVerifyOptions = { resolver: attesters, logs: [{ publicKey: logKey.publicKey, origin: ORIGIN }], signerResolver: signers };
  const r0 = receipts[0].receipt, w0 = wires.nq2;
  const firstCp = verifyCheckpoint(r0.checkpoint, logKey.publicKey, ORIGIN)!;
  const pin: PinnedCheckpoint = { log_id: r0.attestation.log_id, size: firstCp.size, root: firstCp.root, time: firstCp.time };
  type Opt = { signer?: boolean; skip?: boolean; ruleSet?: string; attesterRevokedAt?: string; signerRevokedAt?: string; logRevokedAt?: string; pin?: boolean; mmdMs?: number; requireAnchor?: boolean; signerFormats?: string[] };
  const build = (o: Opt): ReceiptVerifyOptions => {
    const signer = o.signer === false ? undefined : new StaticKeyResolver([rec(sender, { ...(o.signerRevokedAt ? { revoked_at: o.signerRevokedAt } : {}), ...(o.signerFormats ? { formats: o.signerFormats } : {}) })]);
    return {
      ...base,
      resolver: new StaticKeyResolver([rec(attester, o.attesterRevokedAt ? { revoked_at: o.attesterRevokedAt } : {})]),
      logs: [{ publicKey: logKey.publicKey, origin: ORIGIN, revoked_at: o.logRevokedAt ?? null }],
      ...(signer ? { signerResolver: signer } : { signerResolver: undefined, skipSignerCheck: true as const }),
      ...(o.signer === false && !o.skip ? { skipSignerCheck: false as unknown as true } : {}),
      ...(o.ruleSet ? { ruleSet: o.ruleSet } : {}), ...(o.pin ? { pinned: [pin] } : {}), ...(o.mmdMs !== undefined ? { mmdMs: o.mmdMs } : {}),
      ...(o.requireAnchor ? { requireAnchor: true } : {}),
    } as ReceiptVerifyOptions;
  };
  const mut = (f: (r: Receipt) => void, r = r0) => { const c = clone(r); f(c); return c; };
  const otherWire = await encodeVernotNQ2(msg("msg_other"), sender.secretKey, sender.publicKey, recipient.keyId);
  const pinned = mut((r) => { r.pinned_inclusion = r.inclusion; });
  const cases: { name: string; receipt: unknown; wire: Uint8Array; opt: Opt }[] = [
    { name: "ok", receipt: r0, wire: w0, opt: {} },
    { name: "ok_skip_signer", receipt: r0, wire: w0, opt: { signer: false, skip: true } },
    { name: "signer_unchecked", receipt: r0, wire: w0, opt: { signer: false } },
    { name: "rule_set_mismatch", receipt: r0, wire: w0, opt: { ruleSet: "vernot-other@1" } },
    { name: "bad_signature", receipt: mut((r) => { r.attestation.results = { signature: "pass", key_status: "fail" }; }), wire: w0, opt: {} },
    { name: "sig_not_b64url", receipt: mut((r) => { r.signature = r.signature.slice(0, -1) + "+"; }), wire: w0, opt: {} },
    { name: "wrong_wire", receipt: r0, wire: otherWire, opt: {} },
    { name: "blind_wire_for_full_receipt", receipt: r0, wire: blindReq, opt: {} },
    { name: "log_index_changed", receipt: mut((r) => { r.attestation.log_index = 1; }), wire: w0, opt: {} },
    { name: "bad_inclusion_path", receipt: mut((r) => { r.inclusion.hashes[1] = r.inclusion.hashes[0]; }, receipts[6].receipt), wire: w0, opt: {} },
    { name: "blind_receipt_other_wire", receipt: receipts[5].receipt, wire: w0, opt: {} },
    { name: "bad_inclusion_size", receipt: mut((r) => { r.inclusion.tree_size = 2; }), wire: w0, opt: {} },
    { name: "bad_checkpoint", receipt: mut((r) => { r.checkpoint = receipts[1].receipt.checkpoint.replace("vernot-time", "vernot-tim3"); }), wire: w0, opt: {} },
    { name: "checkpoint_other_tree", receipt: mut((r) => { r.checkpoint = receipts[1].receipt.checkpoint; }), wire: w0, opt: {} },
    { name: "log_id_changed", receipt: mut((r) => { r.attestation.log_id = "0".repeat(64); }), wire: w0, opt: {} },
    { name: "bad_shape", receipt: mut((r) => { (r.attestation as unknown as Record<string, unknown>).extra = 1; }), wire: w0, opt: {} },
    { name: "attester_revoked_before", receipt: r0, wire: w0, opt: { attesterRevokedAt: "2026-12-04T00:00:00.000Z" } },
    { name: "attester_revoked_after_no_pin", receipt: r0, wire: w0, opt: { attesterRevokedAt: "2026-12-05T00:00:00.000Z" } },
    { name: "attester_revoked_after_pinned", receipt: pinned, wire: w0, opt: { attesterRevokedAt: "2026-12-05T00:00:00.000Z", pin: true } },
    { name: "log_revoked_before_cp", receipt: r0, wire: w0, opt: { logRevokedAt: "2026-12-04T00:00:00.000Z" } },
    { name: "log_revoked_after_pinned", receipt: pinned, wire: w0, opt: { logRevokedAt: "2026-12-05T00:00:00.000Z", pin: true } },
    { name: "signer_revoked", receipt: r0, wire: w0, opt: { signerRevokedAt: "2026-12-04T00:00:00.000Z" } },
    { name: "signer_format_not_allowed", receipt: receipts[1].receipt, wire: wires.nq3, opt: { signerFormats: ["NQ2"] } },
    { name: "mmd_exceeded", receipt: receipts[6].receipt, wire: w0, opt: { mmdMs: 1000 } },
    { name: "require_anchor", receipt: r0, wire: w0, opt: { requireAnchor: true } },
    { name: "blind_full_wire_needs_signer", receipt: receipts[5].receipt, wire: nq2Blind, opt: { signer: false, skip: true } },
  ];
  // Batched receipts (spec 10.4, batched form): one attester signature over a batch root.
  const blog = new ReceiptLog({ store: new MemoryLogStore(), origin: ORIGIN, attester: new LocalAttester({ keyPair: attester, resolver: signers, now }), logKey, now, checkpointReuseMs: 0, batch: { windowMs: 1, maxSize: 3 } });
  const bWires = [0, 1, 2].map(() => wires.nq2);
  bWires[1] = wires.nq3; bWires[2] = wires.bqe3;
  const bReceipts = await Promise.all(bWires.map((w) => blog.attest(w)));
  const batchReceipts = bReceipts.map((r, i) => ({ name: `batch_${i}`, wire_b64: b64(bWires[i]), receipt: r }));
  const b0 = bReceipts[0], bw0 = bWires[0];
  if (!b0.batch || b0.batch.size !== 3) throw new Error("batch log did not batch");
  cases.push(
    { name: "batch_ok", receipt: b0, wire: bw0, opt: {} },
    { name: "batch_and_signature", receipt: mut((r) => { (r as { signature?: string }).signature = r0.signature; }, b0), wire: bw0, opt: {} },
    { name: "batch_path_tampered", receipt: mut((r) => { r.batch!.path[0] = r.batch!.path[1]; }, b0), wire: bw0, opt: {} },
    { name: "batch_size_changed", receipt: mut((r) => { r.batch!.size = 4; }, b0), wire: bw0, opt: {} },
    { name: "batch_first_index_changed", receipt: mut((r) => { r.batch!.first_index = 1; }, b0), wire: bw0, opt: {} },
    { name: "batch_root_changed", receipt: mut((r) => { r.batch!.root = bReceipts[1].batch!.path[0]; }, b0), wire: bw0, opt: {} },
    { name: "batch_signature_changed", receipt: mut((r) => { r.batch!.signature = r0.signature; }, b0), wire: bw0, opt: {} },
    { name: "batch_extra_field", receipt: mut((r) => { (r.batch as unknown as Record<string, unknown>).extra = 1; }, b0), wire: bw0, opt: {} },
    { name: "batch_too_big", receipt: mut((r) => { r.batch!.size = 4097; }, b0), wire: bw0, opt: {} },
    { name: "batch_null", receipt: mut((r) => { (r as unknown as Record<string, unknown>).batch = null; }, b0), wire: bw0, opt: {} },
    { name: "batch_wrong_wire", receipt: b0, wire: wires.nq3, opt: {} },
  );
  const verdicts = [];
  for (const c of cases) {
    const v = await verifyReceipt(c.receipt as Receipt, c.wire, build(c.opt));
    verdicts.push({ name: c.name, receipt: c.receipt, wire_b64: b64(c.wire), opt: c.opt, ok: v.ok, reason: v.ok ? null : v.reason });
  }
  // Every honest receipt verifies in TypeScript too.
  for (const r of [...receipts, ...batchReceipts]) {
    const v = await verifyReceipt(r.receipt, Buffer.from(r.full_wire_b64 ?? r.wire_b64, "base64"), base);
    if (!v.ok) throw new Error(`${r.name}: ${v.reason}`);
  }

  // RFC 9162 proofs over a 17-leaf tree, for every size, index and pair of sizes.
  const tree = new MerkleTree(new MemoryNodeStore());
  for (let i = 0; i < 17; i++) tree.appendLeafHash(leafHash(new Uint8Array([i])));
  const merkle = { roots: [] as string[], inclusion: [] as unknown[], consistency: [] as unknown[] };
  for (let n = 0; n <= 17; n++) merkle.roots.push(b64url(tree.root(n)));
  for (let n = 1; n <= 17; n++) for (let i = 0; i < n; i++) merkle.inclusion.push({ index: i, size: n, proof: tree.inclusionProof(i, n).map(b64url) });
  for (let n = 0; n <= 17; n++) for (let m = 0; m <= n; m++) merkle.consistency.push({ first: m, second: n, proof: tree.consistencyProof(m, n).map(b64url) });

  console.log(JSON.stringify({
    origin: ORIGIN, sender_pk: b64(sender.publicKey), attester_pk: b64(attester.publicKey), log_pk: b64(logKey.publicKey),
    receipts, batch_receipts: batchReceipts, checkpoints, consistency, verdicts, pin: { ...pin, root: b64(pin.root) }, merkle,
  }));
}
main().catch((e) => { console.error(e); process.exit(1); });
