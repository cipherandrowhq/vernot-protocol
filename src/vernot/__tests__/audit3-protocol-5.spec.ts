// audit3 PRO-05: receipts. verifyReceipt judges the attester key at the
// self-asserted attested_at and accepts any checkpoint the log key signed, with no
// witness, monitor state or consistency to a checkpoint the verifier already
// trusts. Whoever holds the attester and log keys (both CR secrets in one Durable
// Object) can, after the attester key is revoked, mint a backdated receipt in a
// forked log for wire bytes whose signature never verified.
import { describe, expect, it } from "vitest";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import { type KeyRecord } from "../verifier";
import { signAttestation, attestationLeaf, verifyReceipt, inspectWire, type Attestation, type Receipt } from "../receipts/attestation";
import { MerkleTree, MemoryNodeStore, leafHash } from "../receipts/merkle";
import { signCheckpoint, logIdOf } from "../receipts/checkpoint";
import { b64url } from "../mcpEnvelope";

const ORIGIN = "receipts.test/vernot/v1";

describe("audit3 PRO-05: backdated receipt from a forked log after attester revocation", () => {
  it("is refused", async () => {
    const [victim, recipient, attester, logKey] = await Promise.all([1, 2, 3, 4].map(() => generateMLDSA44KeyPair()));
    // Attester key revoked (compromise found) on 2026-12-03.
    const attRec: KeyRecord = { key_id: attester.keyId, public_key: attester.publicKey, algorithm: "ML-DSA-44", agent_id: "attester", owner: "cr",
      registered_at: "2026-06-01T00:00:00.000Z", expires_at: null, revoked_at: "2026-12-03T00:00:00.000Z" };
    // A real victim wire, then tampered: its signature no longer verifies.
    const good = await encodeVernotNQ2({ id: "msg_0123456789ab", type: "task_request", content: "Pay carrier $100", confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "" },
      victim.secretKey, victim.publicKey, recipient.keyId);
    const wire = good.slice(); wire[10] ^= 0x01;
    const f = inspectWire(wire);
    const a: Attestation = { v: 1, attester_key_id: attester.keyId, message_sha256: f.sha256, message_format: f.format, signer_key_id: f.signerKeyId,
      recipient_key_id: f.recipientKeyId, rule_set: "vernot-core@1", results: { signature: "pass", key_status: "pass" },
      attested_at: "2026-11-01T00:00:00.000Z", log_id: logIdOf(logKey.publicKey), log_index: 0 };
    const signed = signAttestation(a, attester.secretKey);
    const tree = new MerkleTree(new MemoryNodeStore());
    tree.appendLeafHash(leafHash(attestationLeaf(signed)));
    const receipt: Receipt = { ...signed, inclusion: { tree_size: 1, hashes: [] },
      checkpoint: signCheckpoint({ origin: ORIGIN, size: 1, root: tree.root(1), time: "2026-11-01T00:00:01.000Z" }, logKey.secretKey, logKey.publicKey) };
    const v = await verifyReceipt(receipt, wire, { resolver: { resolve: () => attRec }, logs: [{ publicKey: logKey.publicKey, origin: ORIGIN }], skipSignerCheck: true });
    expect(v.ok).toBe(false);
  });
});
