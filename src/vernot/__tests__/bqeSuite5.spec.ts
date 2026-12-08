import { describe, it, expect } from "vitest";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { compositeKeygen } from "../composite";
import { encodeVernotBQE, generateBQERecipientKeyPair, verifyBQEDisclosure, decodeVernotBQE } from "../encoderBQE";
import { verifySuite3Signature } from "../bqeSuite3";
import { verifyVernot, StaticKeyResolver, sendSuiteFor, type KeyRecord } from "../verifier";
import { ReplayGuard } from "../replayGuard";
import type { VernotJ } from "../core";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const sha = async (b: Uint8Array) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));
const rec = async (pk: Uint8Array, algorithm: KeyRecord["algorithm"], formats?: string[]): Promise<KeyRecord> => ({
  key_id: await sha(pk), public_key: pk, algorithm, agent_id: "a", owner: "o",
  registered_at: "2026-01-01T00:00:00Z", expires_at: null, revoked_at: null, ...(formats ? { formats } : {}),
});
const msg = (): VernotJ => ({
  id: `m_${hex(crypto.getRandomValues(new Uint8Array(12)))}`, type: "agent_message", content: "wire $2.15/mi to acct 4471",
  confidence: 0.9, metadata: { lane: "CHI-DAL" }, timestamp: new Date().toISOString(), signature: "",
});

describe("BQE suite 0x05: X-Wing encryption, composite ML-DSA-44 + Ed25519 signature (spec 9.8)", () => {
  const comp = compositeKeygen(new Uint8Array(64).fill(7));
  const kem = generateBQERecipientKeyPair();
  const live = async (wire: Uint8Array, r: KeyRecord) => verifyVernot(wire, {
    resolver: new StaticKeyResolver([r]), mode: "live", replayGuard: new ReplayGuard(), recipientSecretKey: kem.secretKey,
  });

  it("round-trips, carries a 2,484-byte signature and decrypts", async () => {
    const m = msg();
    const wire = await encodeVernotBQE(m, comp.secretKey, comp.publicKey, kem.publicKey, { suite: 0x05 });
    expect(wire[4]).toBe(0x05);
    const v = await live(wire, await rec(comp.publicKey, "MLDSA44-Ed25519"));
    expect(v.rejectReason).toBeUndefined();
    expect(v.verified).toBe(true);
    expect(v.msg.content).toBe(m.content);
    expect(v.msg.metadata).toEqual(m.metadata);
  });

  it("breaking either half of the signature fails", async () => {
    const r = await rec(comp.publicKey, "MLDSA44-Ed25519");
    const wire = await encodeVernotBQE(msg(), comp.secretKey, comp.publicKey, kem.publicKey, { suite: 0x05 });
    const sigStart = wire.length - 1344 - 2484;
    for (const off of [sigStart + 5, sigStart + 2484 - 3]) {
      const bad = Uint8Array.from(wire); bad[off] ^= 1;
      expect((await live(bad, r)).rejectReason).toBe("bad_signature");
    }
  });

  it("refuses suite 0x05 signed by a pure ML-DSA key record, and a composite key on suite 0x03", async () => {
    const wire = await encodeVernotBQE(msg(), comp.secretKey, comp.publicKey, kem.publicKey, { suite: 0x05 });
    const asMl = { ...(await rec(comp.publicKey, "ML-DSA-44")) };
    expect((await live(wire, asMl)).rejectReason).toBe("key_mismatch");
    await expect(encodeVernotBQE(msg(), comp.secretKey, comp.publicKey, kem.publicKey, { suite: 0x03 })).rejects.toThrow();
    const ml = ml_dsa44.keygen(new Uint8Array(32).fill(3));
    await expect(encodeVernotBQE(msg(), ml.secretKey, ml.publicKey, kem.publicKey, { suite: 0x05 })).rejects.toThrow();
  });

  it("relabelling the suite byte breaks framing or the signature", async () => {
    const r = await rec(comp.publicKey, "MLDSA44-Ed25519");
    const wire = await encodeVernotBQE(msg(), comp.secretKey, comp.publicKey, kem.publicKey, { suite: 0x05 });
    for (const s of [0x03, 0x04]) {
      const b = Uint8Array.from(wire); b[4] = s;
      expect((await live(b, r)).verified).toBe(false);
    }
  });

  it("enforces formats: a composite key that lists only NQ4 cannot send BQE5", async () => {
    const wire = await encodeVernotBQE(msg(), comp.secretKey, comp.publicKey, kem.publicKey, { suite: 0x05 });
    expect((await live(wire, await rec(comp.publicKey, "MLDSA44-Ed25519", ["NQ4"]))).rejectReason).toBe("format_not_allowed");
    expect((await live(wire, await rec(comp.publicKey, "MLDSA44-Ed25519", ["BQE5"]))).verified).toBe(true);
  });

  it("replay is refused", async () => {
    const r = await rec(comp.publicKey, "MLDSA44-Ed25519");
    const wire = await encodeVernotBQE(msg(), comp.secretKey, comp.publicKey, kem.publicKey, { suite: 0x05 });
    const guard = new ReplayGuard();
    const opts = { resolver: new StaticKeyResolver([r]), mode: "live" as const, replayGuard: guard, recipientSecretKey: kem.secretKey };
    expect((await verifyVernot(wire, opts)).verified).toBe(true);
    expect((await verifyVernot(wire, opts)).rejectReason).toBe("replay");
  });

  it("third parties can check the signature and a disclosed key", async () => {
    const wire = await encodeVernotBQE(msg(), comp.secretKey, comp.publicKey, kem.publicKey, { suite: 0x05 });
    expect((await verifySuite3Signature(wire, comp.publicKey)).verified).toBe(true);
    const d = await decodeVernotBQE(wire, comp.publicKey, kem.secretKey);
    expect(d.verified).toBe(true);
    const disc = await verifyBQEDisclosure(wire, comp.publicKey, (d as { disclosureKey: Uint8Array }).disclosureKey);
    expect(disc.verified).toBe(true);
  });

  it("sendSuiteFor picks 0x05 for a composite sender only when the recipient lists it", () => {
    const x = { algorithm: "X-Wing", expires_at: null, revoked_at: null };
    expect(sendSuiteFor({ ...x, suites: [3] }, Date.now(), "MLDSA44-Ed25519")).toBeNull();
    expect(sendSuiteFor({ ...x, suites: [3, 5] }, Date.now(), "MLDSA44-Ed25519")).toBe(5);
    expect(sendSuiteFor({ ...x, suites: [3, 5] })).toBe(3);
  });
});
