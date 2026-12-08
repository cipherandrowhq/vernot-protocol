/**
 * NQ version 2 (0x11): ML-DSA context "vernot-nq-v2", a signed recipient key ID
 * that the verifier must match, and a signature that also covers key_id
 * (round-1 B1/B2, round-2 crypto M2).
 */
import { describe, expect, it } from "vitest";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { encodeVernotNQ2, decodeVernotNQ2, generateMLDSA44KeyPair, NQ2_BROADCAST } from "../encoderNQ";
import { ReplayGuard } from "../replayGuard";
import type { VernotJ } from "../core";

const msg = (): VernotJ => ({
  id: "task_0123456789ab", type: "task_request", content: "Summarise the Q3 invoices", confidence: null,
  metadata: {}, timestamp: new Date().toISOString(), signature: "",
});

async function parties() {
  const a = await generateMLDSA44KeyPair();
  const b = await generateMLDSA44KeyPair();
  const c = await generateMLDSA44KeyPair();
  return { a, b, c };
}

describe("VERNOT-NQ version 2", () => {
  it("starts with 0x11 and verifies at the named recipient", async () => {
    const { a, b } = await parties();
    const w = await encodeVernotNQ2(msg(), a.secretKey, a.publicKey, b.keyId);
    expect(w[0]).toBe(0x11);
    const r = await decodeVernotNQ2(w, a.publicKey, { recipientKeyIds: [b.keyId], replayGuard: new ReplayGuard() });
    expect(r).toMatchObject({ verified: true, to: b.keyId });
    expect(r.msg.content).toBe("Summarise the Q3 invoices");
  });

  it("is refused at any other recipient", async () => {
    const { a, b, c } = await parties();
    const w = await encodeVernotNQ2(msg(), a.secretKey, a.publicKey, b.keyId);
    const r = await decodeVernotNQ2(w, a.publicKey, { recipientKeyIds: [c.keyId] });
    expect(r).toMatchObject({ verified: false, rejectReason: "recipient_mismatch" });
    expect(r.msg.content).toBe("");
  });

  it("refuses a broadcast unless the verifier opts in", async () => {
    const { a, b } = await parties();
    const w = await encodeVernotNQ2(msg(), a.secretKey, a.publicKey, NQ2_BROADCAST);
    expect((await decodeVernotNQ2(w, a.publicKey, { recipientKeyIds: [b.keyId] })).rejectReason).toBe("recipient_mismatch");
    expect((await decodeVernotNQ2(w, a.publicKey, { recipientKeyIds: [b.keyId], acceptBroadcast: true })).verified).toBe(true);
  });

  it("fails if the recipient field is changed", async () => {
    const { a, b, c } = await parties();
    const w = await encodeVernotNQ2(msg(), a.secretKey, a.publicKey, b.keyId);
    const toStart = w.length - 2420 - 32 - 32;
    w.set(Buffer.from(c.keyId, "hex"), toStart);
    expect((await decodeVernotNQ2(w, a.publicKey, { recipientKeyIds: [c.keyId] })).rejectReason).toBe("bad_signature");
  });

  it("signs under the vernot-nq-v2 context, so an empty-context signature fails", async () => {
    const { a, b } = await parties();
    const w = await encodeVernotNQ2(msg(), a.secretKey, a.publicKey, b.keyId);
    const signed = w.slice(0, w.length - 2420);
    w.set(ml_dsa44.sign(signed, a.secretKey), w.length - 2420);
    expect((await decodeVernotNQ2(w, a.publicKey, { recipientKeyIds: [b.keyId] })).rejectReason).toBe("bad_signature");
  });

  it("refuses a recipient that is not 64 hex characters", async () => {
    const { a } = await parties();
    await expect(encodeVernotNQ2(msg(), a.secretKey, a.publicKey, "bob")).rejects.toThrow(/invalid_message/);
  });

  it("applies the replay guard", async () => {
    const { a, b } = await parties();
    const w = await encodeVernotNQ2(msg(), a.secretKey, a.publicKey, b.keyId);
    const g = new ReplayGuard();
    expect((await decodeVernotNQ2(w, a.publicKey, { recipientKeyIds: [b.keyId], replayGuard: g })).verified).toBe(true);
    expect((await decodeVernotNQ2(w, a.publicKey, { recipientKeyIds: [b.keyId], replayGuard: g })).rejectReason).toBe("replay");
  });
});
