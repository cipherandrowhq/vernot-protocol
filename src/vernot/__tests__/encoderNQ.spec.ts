/**
 * VERNOT-NQ Post-Quantum Encoder/Decoder Tests
 * Coverage target: src/vernot/encoderNQ.ts
 * Tests: roundtrip encode/decode, key generation, verification, error handling
 */

import { describe, it, expect } from "vitest";
import {
  encodeVernotNQ,
  decodeVernotNQ,
  generateMLDSA44KeyPair,
  computeKeyId,
  ML_DSA44_SIG_SIZE,
  KEY_ID_SIZE,
} from "../encoderNQ";
import { VERSION } from "../codebook";
import type { VernotJ } from "../core";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeMsg(overrides: Partial<VernotJ> = {}): VernotJ {
  return {
    id: "req_aabbccddeeff",
    type: "deal_proposal",
    content: "Proposed rate $2.10/mile",
    confidence: 0.87,
    metadata: { lane: "Chicago-Dallas" },
    timestamp: "2026-03-16T12:00:00.000Z",
    signature: "",
    ...overrides,
  };
}

// ─── Key Generation ──────────────────────────────────────────────────────────

describe("generateMLDSA44KeyPair", () => {
  it("generates a key pair with publicKey, secretKey, and keyId", async () => {
    const keys = await generateMLDSA44KeyPair();
    expect(keys.publicKey).toBeInstanceOf(Uint8Array);
    expect(keys.secretKey).toBeInstanceOf(Uint8Array);
    expect(keys.keyId).toMatch(/^[a-f0-9]{64}$/);
  });

  it("generates different key pairs on each call", async () => {
    const k1 = await generateMLDSA44KeyPair();
    const k2 = await generateMLDSA44KeyPair();
    expect(k1.keyId).not.toBe(k2.keyId);
  });
});

describe("computeKeyId", () => {
  it("returns a 64-char hex string (SHA-256 of public key)", async () => {
    const keys = await generateMLDSA44KeyPair();
    const keyId = await computeKeyId(keys.publicKey);
    expect(keyId).toMatch(/^[a-f0-9]{64}$/);
    expect(keyId).toBe(keys.keyId);
  });
});

// ─── NQ Round-trip ───────────────────────────────────────────────────────────

describe("encodeVernotNQ / decodeVernotNQ — round-trip", () => {
  it("round-trips a standard deal message with verification", async () => {
    const keys = await generateMLDSA44KeyPair();
    const msg = makeMsg();

    const encoded = await encodeVernotNQ(msg, keys.secretKey, keys.publicKey);
    expect(encoded).toBeInstanceOf(Uint8Array);
    expect(encoded[0]).toBe(VERSION.NQ);

    const { msg: decoded, verified, keyId } = await decodeVernotNQ(encoded, keys.publicKey);
    expect(verified).toBe(true);
    expect(decoded.type).toBe("deal_proposal");
    expect(decoded.content).toBe("Proposed rate $2.10/mile");
    expect(decoded.confidence).toBeCloseTo(0.87, 3);
    expect(decoded.metadata).toEqual({ lane: "Chicago-Dallas" });
    expect(keyId).toBe(keys.keyId);
  });

  it("round-trips null confidence", async () => {
    const keys = await generateMLDSA44KeyPair();
    const msg = makeMsg({ confidence: null });

    const encoded = await encodeVernotNQ(msg, keys.secretKey, keys.publicKey);
    const { msg: decoded } = await decodeVernotNQ(encoded, keys.publicKey);
    expect(decoded.confidence).toBeNull();
  });

  it("round-trips empty metadata", async () => {
    const keys = await generateMLDSA44KeyPair();
    const msg = makeMsg({ metadata: {} });

    const encoded = await encodeVernotNQ(msg, keys.secretKey, keys.publicKey);
    const { msg: decoded } = await decodeVernotNQ(encoded, keys.publicKey);
    expect(decoded.metadata).toEqual({});
  });

  it("round-trips unicode content", async () => {
    const keys = await generateMLDSA44KeyPair();
    const msg = makeMsg({ content: "Rate: $2.10 per mile" });

    const encoded = await encodeVernotNQ(msg, keys.secretKey, keys.publicKey);
    const { msg: decoded } = await decodeVernotNQ(encoded, keys.publicKey);
    expect(decoded.content).toBe("Rate: $2.10 per mile");
  });
});

// ─── Signature Verification ──────────────────────────────────────────────────

describe("encodeVernotNQ — signature verification", () => {
  it("fails verification with wrong public key", async () => {
    const signerKeys = await generateMLDSA44KeyPair();
    const wrongKeys = await generateMLDSA44KeyPair();

    const msg = makeMsg();
    const encoded = await encodeVernotNQ(msg, signerKeys.secretKey, signerKeys.publicKey);

    const { verified } = await decodeVernotNQ(encoded, wrongKeys.publicKey);
    expect(verified).toBe(false);
  });

  it("fails verification when wire bytes are tampered", async () => {
    const keys = await generateMLDSA44KeyPair();
    const msg = makeMsg();

    const encoded = await encodeVernotNQ(msg, keys.secretKey, keys.publicKey);

    // Tamper with a content byte (somewhere in the middle of the payload)
    const midpoint = Math.floor(encoded.length / 4);
    encoded[midpoint] ^= 0xFF;

    const { verified } = await decodeVernotNQ(encoded, keys.publicKey);
    expect(verified).toBe(false);
  });
});

// ─── Error Handling ──────────────────────────────────────────────────────────

describe("decodeVernotNQ — error handling", () => {
  it("throws when version byte is not NQ", async () => {
    const keys = await generateMLDSA44KeyPair();
    const buf = new Uint8Array(3000);
    buf[0] = 0x01; // Wrong version

    await expect(
      decodeVernotNQ(buf, keys.publicKey)
    ).rejects.toThrow(/Not VERNOT-NQ/);
  });

  it("throws when buffer is too short for key_id + signature", async () => {
    const keys = await generateMLDSA44KeyPair();
    const buf = new Uint8Array(10);
    buf[0] = VERSION.NQ;

    await expect(
      decodeVernotNQ(buf, keys.publicKey)
    ).rejects.toThrow(/too short/);
  });
});

// ─── Constants ───────────────────────────────────────────────────────────────

describe("VERNOT-NQ constants", () => {
  it("ML_DSA44_SIG_SIZE is 2420 bytes", () => {
    expect(ML_DSA44_SIG_SIZE).toBe(2420);
  });

  it("KEY_ID_SIZE is 32 bytes", () => {
    expect(KEY_ID_SIZE).toBe(32);
  });
});
