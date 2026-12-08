/**
 * Decoders return no message fields unless every check passes (audit round 1, A2).
 */
import { describe, expect, it } from "vitest";
import { encodeVernotBQE, decodeVernotBQE, generateBQERecipientKeyPair } from "../encoderBQE";
import { encodeVernotNQ, decodeVernotNQ, generateMLDSA44KeyPair } from "../encoderNQ";
import { ReplayGuard } from "../replayGuard";
import type { VernotJ } from "../core";

const now = Date.now();
const msg = (o: Partial<VernotJ> = {}): VernotJ => ({
  id: "resp_abc123def456", type: "deal_counter", content: "PAY ATTACKER",
  confidence: 0.5, metadata: { deal_id: "deal_0001" },
  timestamp: new Date(now).toISOString(), signature: "a".repeat(64), ...o,
});

function expectEmpty(m: VernotJ) {
  expect(m.content).toBe("");
  expect(m.id).toBe("");
  expect(m.metadata).toEqual({});
  expect(m.timestamp).toBe("");
}

describe("NQ fails closed", () => {
  it("returns no content when signed by another key", async () => {
    const attacker = await generateMLDSA44KeyPair();
    const victim = await generateMLDSA44KeyPair();
    const r = await decodeVernotNQ(await encodeVernotNQ(msg(), attacker.secretKey, attacker.publicKey), victim.publicKey);
    expect(r.verified).toBe(false);
    expect(r.rejectReason).toBe("key_mismatch");
    expectEmpty(r.msg);
  });

  it("returns no content on a bad signature", async () => {
    const k = await generateMLDSA44KeyPair();
    const w = await encodeVernotNQ(msg(), k.secretKey, k.publicKey);
    w[20] ^= 1;
    const r = await decodeVernotNQ(w, k.publicKey);
    expect(r.verified).toBe(false);
    expect(r.rejectReason).toBe("bad_signature");
    expectEmpty(r.msg);
  });

  it("returns no content on a replay", async () => {
    const k = await generateMLDSA44KeyPair();
    const g = new ReplayGuard();
    const w = await encodeVernotNQ(msg(), k.secretKey, k.publicKey);
    expect((await decodeVernotNQ(w, k.publicKey, { replayGuard: g })).verified).toBe(true);
    const r = await decodeVernotNQ(w, k.publicKey, { replayGuard: g });
    expect(r.rejectReason).toBe("replay");
    expectEmpty(r.msg);
  });
});

describe("BQE suite 0x02 fails closed", () => {
  it("does not decrypt when signed by another key", async () => {
    const attacker = await generateMLDSA44KeyPair();
    const victim = await generateMLDSA44KeyPair();
    const kem = generateBQERecipientKeyPair();
    const w = await encodeVernotBQE(msg(), attacker.secretKey, attacker.publicKey, kem.publicKey, { suite: 0x02 });
    const r = await decodeVernotBQE(w, victim.publicKey, kem.secretKey);
    expect(r.verified).toBe(false);
    expect(r.decrypted).toBe(false);
    expect(r.rejectReason).toBe("key_mismatch");
    expectEmpty(r.msg);
  });

  it("is not verified when decryption fails, and reports decrypt_failed", async () => {
    const k = await generateMLDSA44KeyPair();
    const kem = generateBQERecipientKeyPair();
    const other = generateBQERecipientKeyPair();
    const r = await decodeVernotBQE(await encodeVernotBQE(msg(), k.secretKey, k.publicKey, kem.publicKey, { suite: 0x02 }), k.publicKey, other.secretKey);
    expect(r.verified).toBe(false);
    expect(r.decrypted).toBe(false);
    expect(r.rejectReason).toBe("decrypt_failed");
    expectEmpty(r.msg);
  });

  it("does not decrypt a replay", async () => {
    const k = await generateMLDSA44KeyPair();
    const kem = generateBQERecipientKeyPair();
    const g = new ReplayGuard();
    const w = await encodeVernotBQE(msg(), k.secretKey, k.publicKey, kem.publicKey, { suite: 0x02 });
    expect((await decodeVernotBQE(w, k.publicKey, kem.secretKey, { replayGuard: g })).verified).toBe(true);
    const r = await decodeVernotBQE(w, k.publicKey, kem.secretKey, { replayGuard: g });
    expect(r.rejectReason).toBe("replay");
    expect(r.decrypted).toBe(false);
    expectEmpty(r.msg);
  });
});
