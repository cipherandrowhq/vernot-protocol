// Regression tests for the round-3 retest-2 fixes (R3S-01, R3S-05).
import { describe, expect, it } from "vitest";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import type { KeyRecord, KeyResolver } from "../verifier";
import type { VernotJ } from "../core";
import { ReceiptLog, MemoryLogStore, LocalAttester, ATTEST_CLOCK_SKEW_MS } from "../receipts/log";
import { signAttestation, verifyReceipt, inspectWire, attestationLeaf, type Receipt } from "../receipts/attestation";
import { CORE_RULE_SET } from "../receipts/attester";
import { signCheckpoint, logIdOf } from "../receipts/checkpoint";
import { leafHash } from "../receipts/merkle";
import { bytesToHex } from "../../lib/hex";
import { sha256 } from "@noble/hashes/sha2.js";

const ORIGIN = "receipts.test/vernot/v1";
type Kp = Awaited<ReturnType<typeof generateMLDSA44KeyPair>>;
const rec = (k: Kp, patch: Partial<KeyRecord> = {}): KeyRecord => ({
  key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: "a", owner: "o",
  registered_at: "2026-01-01T00:00:00.000Z", expires_at: null, revoked_at: null, ...patch,
});
const msg = (content: string): VernotJ => ({
  id: `req_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, type: "agent_message", content,
  confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "",
});

async function keys() {
  const [sender, recipient, attester, logKey] = await Promise.all([1, 2, 3, 4].map(() => generateMLDSA44KeyPair()));
  const signers: KeyResolver = { resolve: (id) => (id === sender.keyId ? rec(sender) : null) };
  const wire = await encodeVernotNQ2(msg("Pay carrier $100"), sender.secretKey, sender.publicKey, recipient.keyId);
  return { sender, recipient, attester, logKey, signers, wire };
}

describe("R3S-01: the log checks the wire itself", () => {
  it("refuses a signer key its own resolver says is revoked, though the attester's resolver says active", async () => {
    const k = await keys();
    const revoked: KeyResolver = { resolve: (id) => (id === k.sender.keyId ? rec(k.sender, { revoked_at: "2026-02-01T00:00:00.000Z" }) : null) };
    const log = new ReceiptLog({ store: new MemoryLogStore(), origin: ORIGIN, logKey: k.logKey, signerResolver: revoked,
      attester: new LocalAttester({ keyPair: k.attester, resolver: k.signers }) });
    await expect(log.attest(k.wire)).rejects.toThrow("key_revoked");
    expect(log.size()).toBe(0);
  });

  it("refuses when it has no signer resolver at all", async () => {
    const k = await keys();
    const inner = new LocalAttester({ keyPair: k.attester, resolver: k.signers });
    const log = new ReceiptLog({ store: new MemoryLogStore(), origin: ORIGIN, logKey: k.logKey,
      attester: { publicKey: inner.publicKey, attest: (w, c) => inner.attest(w, c) } });
    await expect(log.attest(k.wire)).rejects.toThrow("signer_unresolved");
  });

  it("accepts an honest attester clock within the skew of its own", async () => {
    const k = await keys();
    let t = Date.parse("2026-12-04T12:00:00.000Z");
    const log = new ReceiptLog({ store: new MemoryLogStore(), origin: ORIGIN, logKey: k.logKey, now: () => t,
      attester: new LocalAttester({ keyPair: k.attester, resolver: k.signers, now: () => t + ATTEST_CLOCK_SKEW_MS - 1000 }) });
    await expect(log.attest(k.wire)).resolves.toBeDefined();
    t -= 2 * ATTEST_CLOCK_SKEW_MS;
    await expect(log.attest(k.wire)).resolves.toBeDefined(); // held at the log's last time
  });

  it("verifyReceipt re-verifies the wire signature when it has the signer key", async () => {
    const k = await keys();
    const forged = k.wire.slice(); forged[10] ^= 0x01;
    // A receipt the log never could have issued: built by hand from the log and attester keys.
    const f = inspectWire(forged);
    const signed = signAttestation({
      v: 1, attester_key_id: bytesToHex(sha256(k.attester.publicKey)), message_sha256: f.sha256, message_format: f.format,
      signer_key_id: f.signerKeyId, recipient_key_id: f.recipientKeyId, rule_set: CORE_RULE_SET,
      results: { signature: "pass", key_status: "pass" }, attested_at: new Date().toISOString(), log_id: logIdOf(k.logKey.publicKey), log_index: 0,
    }, k.attester.secretKey);
    const root = leafHash(attestationLeaf(signed));
    const receipt: Receipt = { ...signed, inclusion: { tree_size: 1, hashes: [] },
      checkpoint: signCheckpoint({ origin: ORIGIN, size: 1, root, time: new Date(Date.now() + 1000).toISOString() }, k.logKey.secretKey, k.logKey.publicKey) };
    const base = { resolver: { resolve: (id: string) => (id === k.attester.keyId ? rec(k.attester) : null) }, logs: [{ publicKey: k.logKey.publicKey, origin: ORIGIN }] };
    expect(await verifyReceipt(receipt, forged, { ...base, signerResolver: k.signers })).toEqual({ ok: false, reason: "signer_bad_signature" });
  });
});
