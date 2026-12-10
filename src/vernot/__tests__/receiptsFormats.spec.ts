// Receipts for hybrid (NQ4, BQE suite 0x05) and higher level (NQ5, NQ6) signing keys: the log
// stamps them, verifyReceipt checks them, and a key of the wrong algorithm is refused.
import { describe, expect, it } from "vitest";
import { createIdentity, publicRecord, vernot, freshId, type VernotIdentity } from "../sdk";
import { generateMLDSA44KeyPair } from "../encoderNQ";
import { generateBQERecipientKeyPair } from "../encoderBQE";
import { fromEnvelope } from "../mcpEnvelope";
import { StaticKeyResolver, type KeyRecord } from "../verifier";
import { ReceiptLog, MemoryLogStore, LocalAttester } from "../receipts/log";
import { inspectWire, verifyReceipt, signerAlgorithmFor } from "../receipts/attestation";

const ORIGIN = "formats.test/vernot/v1";
const msg = () => ({ id: freshId("req"), type: "task_request", content: "Move ACME-42 to Dock 7", confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "" });
const attesterRec = (k: Awaited<ReturnType<typeof generateMLDSA44KeyPair>>): KeyRecord => ({
  key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: "attester", owner: "op",
  registered_at: "2026-12-01T00:00:00.000Z", expires_at: null, revoked_at: null,
});

async function stampAndCheck(sender: VernotIdentity, wire: Uint8Array, recipient: VernotIdentity) {
  const [attester, logKey] = await Promise.all([generateMLDSA44KeyPair(), generateMLDSA44KeyPair()]);
  const signers = new StaticKeyResolver([publicRecord(sender), publicRecord(recipient)]);
  const log = new ReceiptLog({ store: new MemoryLogStore(), origin: ORIGIN, logKey, attester: new LocalAttester({ keyPair: attester, resolver: signers }) });
  const receipt = await log.attest(wire);
  const opts = { resolver: new StaticKeyResolver([attesterRec(attester)]), logs: [{ publicKey: logKey.publicKey, origin: ORIGIN }], signerResolver: signers };
  return { receipt, verdict: await verifyReceipt(receipt, wire, opts), opts };
}

describe("receipts for hybrid and higher level keys", () => {
  for (const [label, make, fmt] of [
    ["NQ4 (hybrid)", () => createIdentity({ hybrid: true }), "NQ4"],
    ["NQ5 (ML-DSA-65)", () => createIdentity({ alg: "ML-DSA-65" }), "NQ5"],
    ["NQ6 (ML-DSA-87)", () => createIdentity({ alg: "ML-DSA-87" }), "NQ6"],
  ] as const) {
    it(`stamps and verifies ${label}`, async () => {
      const sender = await make(), recipient = await createIdentity();
      const wire = fromEnvelope(await vernot({ identity: sender, peers: [publicRecord(recipient)] }).sign(msg(), recipient.keyId));
      expect(inspectWire(wire)).toMatchObject({ format: fmt, signerKeyId: sender.keyId, recipientKeyId: recipient.keyId });
      const { receipt, verdict, opts } = await stampAndCheck(sender, wire, recipient);
      expect(receipt.attestation.message_format).toBe(fmt);
      expect(verdict).toMatchObject({ ok: true, signerKeyChecked: true });
      // A record that claims ML-DSA-44 for this key is refused.
      const lie = new StaticKeyResolver([{ ...publicRecord(sender), algorithm: "ML-DSA-44" }]);
      expect(await verifyReceipt(receipt, wire, { ...opts, signerResolver: lie })).toEqual({ ok: false, reason: "signer_key_unknown" });
    });
  }

  it("stamps and verifies BQE suite 0x05 (hybrid, encrypted) without decrypting", async () => {
    const sender = await createIdentity({ hybrid: true }), recipient = await createIdentity();
    const xw = generateBQERecipientKeyPair();
    const wire = fromEnvelope(await vernot({ identity: sender, peers: [publicRecord(recipient)] }).encrypt(msg(), xw.publicKey));
    expect(inspectWire(wire)).toMatchObject({ format: "BQE", formatName: "BQE5", signerKeyId: sender.keyId });
    const { verdict } = await stampAndCheck(sender, wire, recipient);
    expect(verdict).toMatchObject({ ok: true });
  });

  it("maps each format to the key algorithm it needs", () => {
    expect(["NQ", "NQ2", "NQ3", "BQE3", "BQE4", "NQ4", "BQE5", "NQ5", "NQ6"].map(signerAlgorithmFor)).toEqual([
      "ML-DSA-44", "ML-DSA-44", "ML-DSA-44", "ML-DSA-44", "ML-DSA-44", "MLDSA44-Ed25519", "MLDSA44-Ed25519", "ML-DSA-65", "ML-DSA-87",
    ]);
  });
});
