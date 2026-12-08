// Audit round 3, retest 2, R3S-01: after the custody split the log trusts the attester
// worker's clock and its "signature: pass" verdict. A compromised attester worker (no log
// key) gets attestations into the REAL log for wires the signer never signed, dated in the
// past, or dated in the future so the log refuses every later honest attestation.
// verifyReceipt, even when handed the signer's key, does not re-check the wire signature.
// These tests assert the secure behaviour; they fail on the code under retest.
import { describe, expect, it } from "vitest";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import type { KeyRecord, KeyResolver } from "../verifier";
import type { VernotJ } from "../core";
import { ReceiptLog, MemoryLogStore, LocalAttester, type Attester } from "../receipts/log";
import { signAttestation, verifyReceipt, inspectWire, type SignedAttestation } from "../receipts/attestation";
import { CORE_RULE_SET, type AttestContext } from "../receipts/attester";
import { bytesToHex } from "../../lib/hex";
import { sha256 } from "@noble/hashes/sha2.js";

const ORIGIN = "receipts.test/vernot/v1";
type Kp = Awaited<ReturnType<typeof generateMLDSA44KeyPair>>;
const rec = (k: Kp): KeyRecord => ({
  key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: "a", owner: "o",
  registered_at: "2026-01-01T00:00:00.000Z", expires_at: null, revoked_at: null,
});
const msg = (content: string): VernotJ => ({
  id: `req_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, type: "agent_message", content,
  confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "",
});

async function setup() {
  const [sender, recipient, attester, logKey] = await Promise.all([1, 2, 3, 4].map(() => generateMLDSA44KeyPair()));
  const signers: KeyResolver = { resolve: (id) => (id === sender.keyId ? rec(sender) : null) };
  const good = await encodeVernotNQ2(msg("Pay carrier $100"), sender.secretKey, sender.publicKey, recipient.keyId);
  // The victim never signed this: one byte of the signed body flipped.
  const forged = good.slice(); forged[10] ^= 0x01;
  const verify = {
    resolver: { resolve: (id: string) => (id === attester.keyId ? rec(attester) : null) },
    logs: [{ publicKey: logKey.publicKey, origin: ORIGIN }],
    signerResolver: signers,
  };
  return { sender, attester, logKey, signers, good, forged, verify };
}

/** A compromised attester worker: holds the attester key, answers the honest log with anything. */
function evilAttester(kp: Kp, attestedAt: (ctx: AttestContext) => string): Attester {
  return {
    publicKey: kp.publicKey,
    attest: async (wire: Uint8Array, ctx: AttestContext): Promise<SignedAttestation> => {
      const f = inspectWire(wire);
      return signAttestation({
        v: 1, attester_key_id: bytesToHex(sha256(kp.publicKey)),
        message_sha256: f.sha256, message_format: f.format, signer_key_id: f.signerKeyId, recipient_key_id: f.recipientKeyId,
        rule_set: CORE_RULE_SET, results: { signature: "pass", key_status: "pass" },
        attested_at: attestedAt(ctx), log_id: ctx.logId, log_index: ctx.logIndex,
      }, kp.secretKey);
    },
  };
}

describe("R3S-01: the honest log must not take the attester's word for signature and time", () => {
  it("refuses to append an attestation for a wire whose signature does not verify", async () => {
    const k = await setup();
    const log = new ReceiptLog({ store: new MemoryLogStore(), origin: ORIGIN, logKey: k.logKey,
      attester: evilAttester(k.attester, () => new Date().toISOString()) });
    await expect(log.attest(k.forged)).rejects.toThrow();
    expect(log.size()).toBe(0);
  });

  it("refuses an attested_at far behind the log's own clock (backdating via the attester alone)", async () => {
    const k = await setup();
    const log = new ReceiptLog({ store: new MemoryLogStore(), origin: ORIGIN, logKey: k.logKey,
      attester: evilAttester(k.attester, () => "2026-02-01T00:00:00.000Z") });
    await expect(log.attest(k.good)).rejects.toThrow();
    expect(log.size()).toBe(0);
  });

  it("refuses an attested_at far ahead of the log's clock, which would block every later honest attestation", async () => {
    const k = await setup();
    const store = new MemoryLogStore();
    const evil = new ReceiptLog({ store, origin: ORIGIN, logKey: k.logKey, attester: evilAttester(k.attester, () => "2099-01-01T00:00:00.000Z") });
    await expect(evil.attest(k.good)).rejects.toThrow();
    // An honest attester can still use the log afterwards.
    const honest = new ReceiptLog({ store, origin: ORIGIN, logKey: k.logKey, attester: new LocalAttester({ keyPair: k.attester, resolver: k.signers }) });
    const wire2 = await encodeVernotNQ2(msg("second"), k.sender.secretKey, k.sender.publicKey, "00".repeat(32));
    await expect(honest.attest(wire2)).resolves.toBeDefined();
  });

  it("verifyReceipt with the signer's key refuses a receipt for a wire whose signature does not verify", async () => {
    const k = await setup();
    // Build the receipt the evil attester gets into the real log (today's code appends it).
    const log = new ReceiptLog({ store: new MemoryLogStore(), origin: ORIGIN, logKey: k.logKey,
      attester: evilAttester(k.attester, () => new Date().toISOString()) });
    let receipt;
    try { receipt = await log.attest(k.forged); } catch { return; } // fixed at the log: nothing to verify
    const v = await verifyReceipt(receipt, k.forged, k.verify);
    expect(v.ok).toBe(false);
  });
});
