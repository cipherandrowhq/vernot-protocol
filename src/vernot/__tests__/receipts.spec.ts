import { describe, expect, it } from "vitest";
import { encodeVernotNQ, encodeVernotNQ2, encodeVernotNQ3, generateMLDSA44KeyPair } from "../encoderNQ";
import { encodeVernotBQE, generateBQERecipientKeyPair } from "../encoderBQE";
import { StaticKeyResolver, type KeyRecord, type KeyResolver } from "../verifier";
import type { VernotJ } from "../core";
import { b64url, fromB64url } from "../mcpEnvelope";
import { a2aMessageToVernot, attachA2AMessage, a2aEnvelopeWire, type A2AMessage } from "../a2aEnvelope";
import { ReceiptLog, MemoryLogStore, AttestError, CORE_RULE_SET, LocalAttester, type LogStore, type RuleCheck } from "../receipts/log";
import { verifyReceipt, type Receipt, type ReceiptVerifyOptions } from "../receipts/attestation";
import { verifyCheckpoint, signCheckpoint, logIdOf } from "../receipts/checkpoint";
import { verifyConsistency } from "../receipts/merkle";
import { CONTENT_MAX_BYTES } from "../mcpEnvelope";

const ORIGIN = "receipts.test/vernot/v1";
type Kp = Awaited<ReturnType<typeof generateMLDSA44KeyPair>>;

const rec = (k: Kp, extra: Partial<KeyRecord> = {}): KeyRecord => ({
  key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: "a", owner: "o",
  registered_at: "2026-12-01T00:00:00.000Z", expires_at: null, revoked_at: null, ...extra,
});

const msg = (id = `req_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`): VernotJ => ({
  id, type: "agent_message", content: "Ship lane CHI-DAL at $2.10", confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "",
});

class MutableResolver implements KeyResolver {
  constructor(public recs: Map<string, KeyRecord>) {}
  resolve(id: string) { return this.recs.get(id) ?? null; }
}

async function setup(store: LogStore = new MemoryLogStore(), opts: { rules?: RuleCheck; now?: () => number } = {}) {
  const [sender, recipient, attester, logKey] = await Promise.all([1, 2, 3, 4].map(() => generateMLDSA44KeyPair()));
  const kem = generateBQERecipientKeyPair();
  const signers = new MutableResolver(new Map([[sender.keyId, rec(sender)], [recipient.keyId, rec(recipient)]]));
  const log = new ReceiptLog({ store, origin: ORIGIN, attester: new LocalAttester({ keyPair: attester, resolver: signers, rules: opts.rules, now: opts.now }), logKey, now: opts.now });
  const attesters = new MutableResolver(new Map([[attester.keyId, rec(attester)]]));
  const verify: ReceiptVerifyOptions = { resolver: attesters, logs: [{ publicKey: logKey.publicKey, origin: ORIGIN }], signerResolver: signers };
  const nq2 = async (m = msg()) => encodeVernotNQ2(m, sender.secretKey, sender.publicKey, recipient.keyId);
  return { sender, recipient, attester, logKey, kem, signers, attesters, log, verify, nq2 };
}

const clone = (r: Receipt): Receipt => JSON.parse(JSON.stringify(r));

describe("receipt log: attest and verify", () => {
  it("issues a receipt for an NQ v2 wire that anyone can check offline", async () => {
    const s = await setup();
    const wire = await s.nq2();
    const r = await s.log.attest(wire);
    expect(r.attestation).toMatchObject({
      v: 1, message_format: "NQ2", signer_key_id: s.sender.keyId, recipient_key_id: s.recipient.keyId,
      rule_set: CORE_RULE_SET, results: { signature: "pass", key_status: "pass" }, log_index: 0, log_id: logIdOf(s.logKey.publicKey),
    });
    // The log holds the hash, not the text.
    expect(JSON.stringify(r)).not.toContain("CHI-DAL");
    const v = await verifyReceipt(clone(r), wire, s.verify);
    expect(v).toMatchObject({ ok: true, allPassed: true, logIndex: 0, treeSize: 1, historical: true });
  });

  it("attests BQE suite 0x03 without decrypting, and NQ v1", async () => {
    const s = await setup();
    const bqe = await encodeVernotBQE(msg(), s.sender.secretKey, s.sender.publicKey, s.kem.publicKey);
    const r1 = await s.log.attest(bqe);
    expect(r1.attestation.message_format).toBe("BQE");
    expect(r1.attestation.recipient_key_id).toMatch(/^[0-9a-f]{64}$/);
    expect((await verifyReceipt(r1, bqe, s.verify)).ok).toBe(true);
    const nq1 = await encodeVernotNQ(msg(), s.sender.secretKey, s.sender.publicKey);
    const r2 = await s.log.attest(nq1);
    expect(r2.attestation).toMatchObject({ message_format: "NQ", recipient_key_id: null, log_index: 1 });
    expect((await verifyReceipt(r2, nq1, s.verify)).ok).toBe(true);
  });

  it("refuses to log a bad signature, an unknown, revoked or expired signer, or a legacy BQE suite", async () => {
    const s = await setup();
    const wire = await s.nq2();
    const bad = wire.slice();
    bad[bad.length - 5] ^= 1;
    await expect(s.log.attest(bad)).rejects.toThrow("bad_signature");
    const stranger = await generateMLDSA44KeyPair();
    await expect(s.log.attest(await encodeVernotNQ2(msg(), stranger.secretKey, stranger.publicKey, s.recipient.keyId))).rejects.toThrow("key_unknown");
    s.signers.recs.set(s.sender.keyId, rec(s.sender, { revoked_at: "2026-12-02T00:00:00.000Z" }));
    await expect(s.log.attest(wire)).rejects.toThrow("key_revoked");
    s.signers.recs.set(s.sender.keyId, rec(s.sender, { expires_at: "2026-01-01T00:00:00.000Z" }));
    await expect(s.log.attest(wire)).rejects.toThrow("key_expired");
    s.signers.recs.set(s.sender.keyId, rec(s.sender));
    const legacy = await encodeVernotBQE(msg(), s.sender.secretKey, s.sender.publicKey, s.kem.publicKey, { suite: 0x02 });
    await expect(s.log.attest(legacy)).rejects.toThrow("legacy_suite");
    await expect(s.log.attest(new Uint8Array([0x0e, 1, 2]))).rejects.toBeInstanceOf(AttestError);
    expect(s.log.size()).toBe(0);
  });

  it("refuses a BQE wire whose carried sender key was swapped (one message, one wire)", async () => {
    const s = await setup();
    const bqe = await encodeVernotBQE(msg(), s.sender.secretKey, s.sender.publicKey, s.kem.publicKey);
    expect(bqe[5] & 1).toBe(1);
    const swapped = bqe.slice();
    swapped.set((await generateMLDSA44KeyPair()).publicKey, bqe.length - 1312);
    await expect(s.log.attest(swapped)).rejects.toThrow("key_mismatch");
    expect(s.log.size()).toBe(0);
  });

  it("records failed rule-set checks without letting a rule overwrite the core checks", async () => {
    const s = await setup(new MemoryLogStore(), { rules: () => ({ content_policy: "fail", signature: "fail" }) });
    const wire = await s.nq2();
    const r = await s.log.attest(wire);
    expect(r.attestation.results).toEqual({ signature: "pass", key_status: "pass", content_policy: "fail" });
    expect(await verifyReceipt(r, wire, s.verify)).toMatchObject({ ok: true, allPassed: false });
  });
});

describe("receipt log: registry down", () => {
  it("fails closed: nothing is attested when the signer key cannot be resolved", async () => {
    const s = await setup();
    const wire = await s.nq2();
    s.signers.resolve = () => { throw new Error("registry unavailable"); };
    await expect(s.log.attest(wire)).rejects.toThrow();
    expect(s.log.size()).toBe(0);
  });
});

describe("receipt log: tampering", () => {
  it("rejects every changed field", async () => {
    const s = await setup();
    const wire = await s.nq2();
    await s.log.attest(await s.nq2());
    const r = await s.log.attest(wire);
    const cases: Array<[string, (x: Receipt) => void, string]> = [
      ["results", (x) => { x.attestation.results.signature = "fail"; }, "bad_signature"],
      ["attested_at", (x) => { x.attestation.attested_at = "2026-01-01T00:00:00.000Z"; }, "bad_signature"],
      ["log_index", (x) => { x.attestation.log_index = 0; }, "bad_signature"],
      ["signature", (x) => { const b = fromB64url(x.signature!); b[10] ^= 1; x.signature = b64url(b); }, "bad_signature"],
      ["inclusion hash", (x) => { const b = fromB64url(x.inclusion.hashes[0]); b[0] ^= 1; x.inclusion.hashes[0] = b64url(b); }, "bad_inclusion"],
      ["tree size", (x) => { x.inclusion.tree_size = 3; }, "bad_inclusion"],
      ["checkpoint root", (x) => { x.checkpoint = x.checkpoint.replace(/\n[A-Za-z0-9+/=]{44}\n/, "\nAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\n"); }, "bad_checkpoint"],
      ["checkpoint time", (x) => { x.checkpoint = x.checkpoint.replace(/vernot-time \S+/, "vernot-time 2099-01-01T00:00:00.000Z"); }, "bad_checkpoint"],
      ["shape", (x) => { (x.attestation as unknown as Record<string, unknown>).extra = 1; }, "invalid_message"],
    ];
    for (const [name, mutate, reason] of cases) {
      const x = clone(r);
      mutate(x);
      expect(await verifyReceipt(x, wire, s.verify), name).toEqual({ ok: false, reason });
    }
  });

  it("rejects a receipt shown with a different wire", async () => {
    const s = await setup();
    const wire = await s.nq2();
    const r = await s.log.attest(wire);
    expect(await verifyReceipt(r, await s.nq2(), s.verify)).toEqual({ ok: false, reason: "message_mismatch" });
  });

  it("rejects an untrusted log, a wrong origin, or an attester key the verifier does not know", async () => {
    const s = await setup();
    const wire = await s.nq2();
    const r = await s.log.attest(wire);
    const other = await generateMLDSA44KeyPair();
    expect(await verifyReceipt(r, wire, { ...s.verify, logs: [{ publicKey: other.publicKey, origin: ORIGIN }] })).toEqual({ ok: false, reason: "log_unknown" });
    expect(await verifyReceipt(r, wire, { ...s.verify, logs: [{ publicKey: s.logKey.publicKey, origin: "elsewhere/v1" }] })).toEqual({ ok: false, reason: "bad_checkpoint" });
    expect(await verifyReceipt(r, wire, { ...s.verify, resolver: new StaticKeyResolver([]) })).toEqual({ ok: false, reason: "key_unknown" });
    expect(await verifyReceipt(r, wire, { ...s.verify, ruleSet: "other@1" })).toEqual({ ok: false, reason: "rule_set_mismatch" });
  });

  it("rejects a checkpoint signed by another key even with the right key hash prefix layout", async () => {
    const s = await setup();
    const wire = await s.nq2();
    const r = await s.log.attest(wire);
    const cp = verifyCheckpoint(r.checkpoint, s.logKey.publicKey, ORIGIN)!;
    const forged = signCheckpoint(cp, s.attester.secretKey, s.attester.publicKey);
    expect(verifyCheckpoint(forged, s.logKey.publicKey, ORIGIN)).toBeNull();
    expect(await verifyReceipt({ ...r, checkpoint: forged }, wire, s.verify)).toEqual({ ok: false, reason: "bad_checkpoint" });
  });
});

describe("receipt log: keys over time", () => {
  it("keeps a receipt valid after the attester key is revoked later, not before", async () => {
    const s = await setup();
    const wire = await s.nq2();
    const r = await s.log.attest(wire);
    const at = Date.parse(r.attestation.attested_at);
    s.attesters.recs.set(s.attester.keyId, rec(s.attester, { revoked_at: new Date(at + 60_000).toISOString() }));
    // After a revocation the receipt must also be included under a checkpoint pinned before it (audit round 3, PRO-06).
    expect(await verifyReceipt(r, wire, s.verify)).toEqual({ ok: false, reason: "unanchored_after_revocation" });
    const cp = verifyCheckpoint(r.checkpoint, s.logKey.publicKey, ORIGIN)!;
    const pinned = { ...s.verify, pinned: [{ log_id: r.attestation.log_id, size: cp.size, root: cp.root, time: cp.time }] };
    expect((await verifyReceipt({ ...r, pinned_inclusion: r.inclusion }, wire, pinned)).ok).toBe(true);
    s.attesters.recs.set(s.attester.keyId, rec(s.attester, { revoked_at: new Date(at - 60_000).toISOString() }));
    expect(await verifyReceipt(r, wire, s.verify)).toEqual({ ok: false, reason: "key_revoked" });
  });

  it("refuses checkpoints signed at or after the log key's revocation (PRO-06)", async () => {
    const s = await setup();
    const wire = await s.nq2();
    const r = await s.log.attest(wire);
    const cp = verifyCheckpoint(r.checkpoint, s.logKey.publicKey, ORIGIN)!;
    const logs = [{ publicKey: s.logKey.publicKey, origin: ORIGIN, revoked_at: new Date(Date.parse(cp.time) - 1).toISOString() }];
    expect(await verifyReceipt(r, wire, { ...s.verify, logs })).toEqual({ ok: false, reason: "log_revoked" });
  });

  it("refuses to use one key as both attester and log key", async () => {
    const k = await generateMLDSA44KeyPair();
    expect(() => new ReceiptLog({ store: new MemoryLogStore(), origin: ORIGIN, attester: new LocalAttester({ keyPair: k, resolver: new StaticKeyResolver([]) }), logKey: k })).toThrow(/differ/);
  });

  it("never lets attested_at go backwards when the clock does", async () => {
    let t = Date.parse("2026-12-03T12:00:00.000Z");
    const s = await setup(new MemoryLogStore(), { now: () => t });
    const r1 = await s.log.attest(await s.nq2());
    t -= 3_600_000;
    const r2 = await s.log.attest(await s.nq2());
    expect(Date.parse(r2.attestation.attested_at)).toBeGreaterThanOrEqual(Date.parse(r1.attestation.attested_at));
  });
});

describe("receipt log: append-only over time", () => {
  it("assigns distinct indices under concurrent attests; old receipts refresh against new checkpoints", async () => {
    const s = await setup();
    const wires = await Promise.all(Array.from({ length: 12 }, () => s.nq2()));
    const receipts = await Promise.all(wires.map((w) => s.log.attest(w)));
    expect(new Set(receipts.map((r) => r.attestation.log_index)).size).toBe(12);
    for (let i = 0; i < 12; i++) expect((await verifyReceipt(receipts[i], wires[i], s.verify)).ok).toBe(true);

    const fresh = await s.log.receipt(receipts[0].attestation.log_index);
    expect(fresh.inclusion.tree_size).toBe(12);
    expect((await verifyReceipt(fresh, wires[0], s.verify)).ok).toBe(true);

    // A monitor holding the size-3 checkpoint checks the log only grew.
    const old = verifyCheckpoint(receipts.find((r) => r.inclusion.tree_size === 3)!.checkpoint, s.logKey.publicKey, ORIGIN)!;
    const now = verifyCheckpoint(await s.log.checkpoint(), s.logKey.publicKey, ORIGIN)!;
    expect(now.size).toBe(12);
    const proof = s.log.consistency(3, 12).map(fromB64url);
    expect(verifyConsistency(3, 12, old.root, now.root, proof)).toBe(true);
  });
});

describe("receipt log: A2A message end to end", () => {
  it("signs an A2A message, attests the wire from its envelope, and verifies the receipt", async () => {
    const s = await setup();
    const m: A2AMessage = { messageId: "msg_0d1e2f3a4b5c6d7e", role: "ROLE_USER", taskId: "task-9", parts: [{ text: "Approve invoice 4471" }] };
    const sent = attachA2AMessage(m, await s.nq2(await a2aMessageToVernot(m, { type: "approval_request" })));
    const wire = a2aEnvelopeWire(JSON.parse(JSON.stringify(sent)))!;
    const r = await s.log.attest(wire);
    expect((await verifyReceipt(r, wire, s.verify)).ok).toBe(true);
  });
});

describe("receipt log: pre-hash formats (NQ v3, BQE suite 0x04)", () => {
  it("attests NQ v3 and BQE suite 0x04 from a key that lists them", async () => {
    const s = await setup();
    s.signers.recs.set(s.sender.keyId, rec(s.sender, { formats: ["NQ2", "NQ3", "BQE3", "BQE4"] }));
    const nq3 = await encodeVernotNQ3(msg(), s.sender.secretKey, s.sender.publicKey, s.recipient.keyId);
    const r1 = await s.log.attest(nq3);
    expect(r1.attestation).toMatchObject({ message_format: "NQ3", recipient_key_id: s.recipient.keyId });
    expect((await verifyReceipt(r1, nq3, s.verify)).ok).toBe(true);
    const bqe4 = await encodeVernotBQE(msg(), s.sender.secretKey, s.sender.publicKey, s.kem.publicKey, { suite: 0x04 });
    const r2 = await s.log.attest(bqe4);
    expect(r2.attestation.message_format).toBe("BQE");
    expect((await verifyReceipt(r2, bqe4, s.verify)).ok).toBe(true);
  });

  it("refuses pre-hash formats from a key that does not list them, and a pre-hash wire relabelled as pure", async () => {
    const s = await setup();
    const nq3 = await encodeVernotNQ3(msg(), s.sender.secretKey, s.sender.publicKey, s.recipient.keyId);
    await expect(s.log.attest(nq3)).rejects.toThrow("format_not_allowed");
    const bqe4 = await encodeVernotBQE(msg(), s.sender.secretKey, s.sender.publicKey, s.kem.publicKey, { suite: 0x04 });
    await expect(s.log.attest(bqe4)).rejects.toThrow("format_not_allowed");
    // Flipping the version or suite byte must not turn a pre-hash signature into a pure one.
    s.signers.recs.set(s.sender.keyId, rec(s.sender, { formats: ["NQ2", "NQ3", "BQE3", "BQE4"] }));
    const asNq2 = nq3.slice(); asNq2[0] = 0x11;
    await expect(s.log.attest(asNq2)).rejects.toThrow("bad_signature");
    const asSuite3 = bqe4.slice(); asSuite3[4] = 0x03;
    await expect(s.log.attest(asSuite3)).rejects.toThrow("bad_signature");
    expect(s.log.size()).toBe(0);
  });

  it("carries a large A2A message as NQ v3 and attests it", async () => {
    const s = await setup();
    s.signers.recs.set(s.sender.keyId, rec(s.sender, { formats: ["NQ2", "NQ3"] }));
    const m: A2AMessage = { messageId: "msg_big_nq3_000000001", role: "ROLE_AGENT", parts: [{ text: "r".repeat(CONTENT_MAX_BYTES + 100) }] };
    const sent = attachA2AMessage(m, await encodeVernotNQ3(await a2aMessageToVernot(m), s.sender.secretKey, s.sender.publicKey, s.recipient.keyId));
    expect((sent.metadata!["vernot/envelope"] as { format: string }).format).toBe("NQ3");
    const wire = a2aEnvelopeWire(JSON.parse(JSON.stringify(sent)))!;
    expect((await verifyReceipt(await s.log.attest(wire), wire, s.verify)).ok).toBe(true);
  });
});
