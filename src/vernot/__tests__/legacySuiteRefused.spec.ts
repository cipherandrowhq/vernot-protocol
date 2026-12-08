/**
 * BQE legacy suite 0x01 is decode-only and refused by default (audit round 1, A3).
 */
import { describe, expect, it } from "vitest";
import {
  encodeVernotBQE,
  encodeVernotBQELegacyArchivalOnly,
  decodeVernotBQE,
  generateMLKEM768KeyPair,
} from "../encoderBQE";
import { generateMLDSA44KeyPair } from "../encoderNQ";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import type { VernotJ } from "../core";

const msg: VernotJ = {
  id: "resp_abc123def456", type: "deal_counter", content: "Counter at $1.95/mile",
  confidence: 0.88, metadata: { deal_id: "deal_0001" },
  timestamp: new Date().toISOString(), signature: "a".repeat(64),
};

async function sha256(b: Uint8Array) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", b));
}

describe("BQE legacy suite 0x01", () => {
  it("is never produced by encodeVernotBQE", async () => {
    const dsa = await generateMLDSA44KeyPair();
    const kem = generateMLKEM768KeyPair();
    await expect(encodeVernotBQE(msg, dsa.secretKey, dsa.publicKey, kem.publicKey)).rejects.toThrow(/legacy suite 0x01/);
  });

  it("is refused by default and returns no plaintext", async () => {
    const dsa = await generateMLDSA44KeyPair();
    const kem = generateMLKEM768KeyPair();
    const enc = await encodeVernotBQELegacyArchivalOnly(msg, dsa.secretKey, dsa.publicKey, kem.publicKey);
    const r = await decodeVernotBQE(enc, dsa.publicKey, kem.secretKey);
    expect(r.verified).toBe(false);
    expect(r.decrypted).toBe(false);
    expect(r.rejectReason).toBe("legacy_suite");
    expect(r.msg.content).toBe("");
    expect(r.msg.metadata).toEqual({});
  });

  it("still decodes with allowLegacy for archives", async () => {
    const dsa = await generateMLDSA44KeyPair();
    const kem = generateMLKEM768KeyPair();
    const enc = await encodeVernotBQELegacyArchivalOnly(msg, dsa.secretKey, dsa.publicKey, kem.publicKey);
    const r = await decodeVernotBQE(enc, dsa.publicKey, kem.secretKey, { allowLegacy: true });
    expect(r.verified).toBe(true);
    expect(r.decrypted).toBe(true);
    expect(r.hybrid).toBe(false);
    expect(r.msg.content).toBe(msg.content);
  });

  it("rejects a re-signed message whose key_id names someone else", async () => {
    const victim = await generateMLDSA44KeyPair();
    const attacker = await generateMLDSA44KeyPair();
    const kem = generateMLKEM768KeyPair();
    const enc = await encodeVernotBQELegacyArchivalOnly(msg, attacker.secretKey, attacker.publicKey, kem.publicKey);
    // Swap in the victim's key_id and re-sign the unsigned part with the attacker key.
    const unsignedEnd = enc.length - 2 - 2420 - 1312;
    const unsigned = enc.slice(0, unsignedEnd);
    unsigned.set(await sha256(victim.publicKey), 6);
    const sig = ml_dsa44.sign(unsigned, attacker.secretKey);
    const forged = new Uint8Array(unsignedEnd + 2 + sig.length);
    forged.set(unsigned, 0);
    new DataView(forged.buffer).setUint16(unsignedEnd, sig.length, false);
    forged.set(sig, unsignedEnd + 2);
    const r = await decodeVernotBQE(forged, attacker.publicKey, kem.secretKey, { allowLegacy: true });
    expect(r.verified).toBe(false);
    expect(r.decrypted).toBe(false);
    expect(r.rejectReason).toBe("key_mismatch");
  });

  it("does not decrypt when the signature fails", async () => {
    const dsa = await generateMLDSA44KeyPair();
    const other = await generateMLDSA44KeyPair();
    const kem = generateMLKEM768KeyPair();
    const enc = await encodeVernotBQELegacyArchivalOnly(msg, dsa.secretKey, dsa.publicKey, kem.publicKey);
    const r = await decodeVernotBQE(enc, other.publicKey, kem.secretKey, { allowLegacy: true });
    expect(r.verified).toBe(false);
    expect(r.decrypted).toBe(false);
    expect(r.msg.content).toBe("");
  });
});
