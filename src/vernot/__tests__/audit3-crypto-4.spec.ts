/**
 * audit3 crypto PoC 4 (CRY-04): verifySuite3Signature (used by the attester for
 * receipts) does not check the carried sender public key that trails the
 * signature. Anyone can swap those 1312 unsigned bytes and get a second wire,
 * with a different SHA-256, that still "verifies" and can be attested. decodeSuite3
 * rejects the same wire (key_mismatch). Asserts the SECURE behaviour; fails today.
 */
import { describe, it, expect } from "vitest";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";
import { encodeVernotBQE } from "../encoderBQE";
import { verifySuite3Signature } from "../bqeSuite3";

describe("CRY-04: one signed BQE message, one wire (third-party path)", () => {
  it("rejects a suite 0x03 wire whose carried key is not the signer's", async () => {
    const alice = ml_dsa44.keygen();
    const mallory = ml_dsa44.keygen();
    const bob = ml_kem768_x25519.keygen();
    const wire = await encodeVernotBQE({
      id: "m1", type: "deal_accept", content: "ok", confidence: null, metadata: {},
      timestamp: new Date().toISOString(), signature: "",
    }, alice.secretKey, alice.publicKey, bob.publicKey);
    expect(wire[5] & 1).toBe(1);
    const swapped = wire.slice();
    swapped.set(mallory.publicKey, wire.length - 1312);

    const r = await verifySuite3Signature(swapped, alice.publicKey);
    expect(r.verified).toBe(false);
  });
});
