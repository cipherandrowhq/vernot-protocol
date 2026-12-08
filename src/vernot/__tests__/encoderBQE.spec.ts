/**
 * VERNOT-BQE Encoder/Decoder Tests
 * Coverage target: src/vernot/encoderBQE.ts
 * Tests: roundtrip encode/decode, encryption, signing, key generation, error handling
 */

import { describe, it, expect } from "vitest";
import {
  encodeVernotBQE,
  decodeVernotBQE,
  generateMLKEM768KeyPair,
  generateBQERecipientKeyPair,
} from "../encoderBQE";
import { generateMLDSA44KeyPair } from "../encoderNQ";
import { VERSION } from "../codebook";
import type { VernotJ } from "../core";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeMsg(overrides: Partial<VernotJ> = {}): VernotJ {
  return {
    id: "resp_abc123def456",
    type: "deal_counter",
    content: "Counter at $1.95/mile for the Chicago-Dallas lane",
    confidence: 0.88,
    metadata: { deal_id: "deal_0001", reasoning: "Margin holds at this rate" },
    timestamp: "2026-03-16T12:00:00.000Z",
    signature: "a".repeat(64),
    ...overrides,
  };
}

// ─── ML-KEM-768 Key Generation ───────────────────────────────────────────────

describe("generateMLKEM768KeyPair", () => {
  it("generates a key pair with publicKey and secretKey", () => {
    const keys = generateMLKEM768KeyPair();
    expect(keys.publicKey).toBeInstanceOf(Uint8Array);
    expect(keys.secretKey).toBeInstanceOf(Uint8Array);
    expect(keys.publicKey.length).toBeGreaterThan(0);
    expect(keys.secretKey.length).toBeGreaterThan(0);
  });

  it("generates unique key pairs", () => {
    const k1 = generateMLKEM768KeyPair();
    const k2 = generateMLKEM768KeyPair();
    // Public keys should differ
    const same = k1.publicKey.every((b, i) => b === k2.publicKey[i]);
    expect(same).toBe(false);
  });
});

// ─── BQE Round-trip ──────────────────────────────────────────────────────────

describe("encodeVernotBQE / decodeVernotBQE — round-trip", () => {
  it("round-trips a standard message with signing and encryption", async () => {
    const dsaKeys = await generateMLDSA44KeyPair();
    const kemKeys = generateBQERecipientKeyPair();
    const msg = makeMsg();

    const encoded = await encodeVernotBQE(
      msg,
      dsaKeys.secretKey,
      dsaKeys.publicKey,
      kemKeys.publicKey,
      { nowMs: Date.parse(msg.timestamp) }
    );

    expect(encoded).toBeInstanceOf(Uint8Array);
    expect(encoded[0]).toBe(VERSION.BQE);

    const { msg: decoded, verified, decrypted, keyId } = await decodeVernotBQE(
      encoded,
      dsaKeys.publicKey,
      kemKeys.secretKey
    );

    expect(verified).toBe(true);
    expect(decrypted).toBe(true);
    expect(decoded.type).toBe("deal_counter");
    expect(decoded.content).toBe("Counter at $1.95/mile for the Chicago-Dallas lane");
    expect(decoded.confidence).toBeCloseTo(0.88, 3);
    expect(decoded.metadata).toEqual({ deal_id: "deal_0001", reasoning: "Margin holds at this rate" });
    expect(decoded.id).toBe("resp_abc123def456");
    expect(keyId).toBe(dsaKeys.keyId);
  });

  it("round-trips null confidence", async () => {
    const dsaKeys = await generateMLDSA44KeyPair();
    const kemKeys = generateBQERecipientKeyPair();
    const msg = makeMsg({ confidence: null });

    const encoded = await encodeVernotBQE(msg, dsaKeys.secretKey, dsaKeys.publicKey, kemKeys.publicKey, { nowMs: Date.parse(msg.timestamp) });
    const { msg: decoded } = await decodeVernotBQE(encoded, dsaKeys.publicKey, kemKeys.secretKey);
    expect(decoded.confidence).toBeNull();
  });

  it("round-trips empty metadata", async () => {
    const dsaKeys = await generateMLDSA44KeyPair();
    const kemKeys = generateBQERecipientKeyPair();
    const msg = makeMsg({ metadata: {} });

    const encoded = await encodeVernotBQE(msg, dsaKeys.secretKey, dsaKeys.publicKey, kemKeys.publicKey, { nowMs: Date.parse(msg.timestamp) });
    const { msg: decoded } = await decodeVernotBQE(encoded, dsaKeys.publicKey, kemKeys.secretKey);
    expect(decoded.metadata).toEqual({});
  });

  it("round-trips all deal types", async () => {
    const dsaKeys = await generateMLDSA44KeyPair();
    const kemKeys = generateBQERecipientKeyPair();

    for (const type of ["deal_proposal", "deal_counter", "deal_accept", "deal_reject"]) {
      const msg = makeMsg({ type });
      const encoded = await encodeVernotBQE(msg, dsaKeys.secretKey, dsaKeys.publicKey, kemKeys.publicKey, { nowMs: Date.parse(msg.timestamp) });
      const { msg: decoded, decrypted } = await decodeVernotBQE(encoded, dsaKeys.publicKey, kemKeys.secretKey);
      expect(decrypted).toBe(true);
      expect(decoded.type).toBe(type);
    }
  });
});

// ─── Signature + Encryption Verification ─────────────────────────────────────

describe("encodeVernotBQE — security verification", () => {
  it("fails verification with wrong sender public key", async () => {
    const signerKeys = await generateMLDSA44KeyPair();
    const wrongKeys = await generateMLDSA44KeyPair();
    const kemKeys = generateBQERecipientKeyPair();
    const msg = makeMsg();

    const encoded = await encodeVernotBQE(msg, signerKeys.secretKey, signerKeys.publicKey, kemKeys.publicKey);
    const { verified } = await decodeVernotBQE(encoded, wrongKeys.publicKey, kemKeys.secretKey);
    expect(verified).toBe(false);
  });

  it("fails decryption with wrong recipient secret key", async () => {
    const dsaKeys = await generateMLDSA44KeyPair();
    const kemKeysCorrect = generateBQERecipientKeyPair();
    const kemKeysWrong = generateBQERecipientKeyPair();
    const msg = makeMsg();

    const encoded = await encodeVernotBQE(msg, dsaKeys.secretKey, dsaKeys.publicKey, kemKeysCorrect.publicKey);
    const { decrypted } = await decodeVernotBQE(encoded, dsaKeys.publicKey, kemKeysWrong.secretKey);
    expect(decrypted).toBe(false);
  });
});

// ─── Error Handling ──────────────────────────────────────────────────────────

describe("decodeVernotBQE — error handling", () => {
  it("throws when version byte is not BQE", async () => {
    const dsaKeys = await generateMLDSA44KeyPair();
    const kemKeys = generateBQERecipientKeyPair();
    const buf = new Uint8Array(5000);
    buf[0] = 0x01; // Wrong version

    await expect(
      decodeVernotBQE(buf, dsaKeys.publicKey, kemKeys.secretKey)
    ).rejects.toThrow(/Not VERNOT-BQE/);
  });
});

describe("encodeVernotBQE — invalid input", () => {
  it("throws on unknown message type", async () => {
    const dsaKeys = await generateMLDSA44KeyPair();
    const kemKeys = generateBQERecipientKeyPair();
    const msg = makeMsg({ type: "not_a_real_type" });

    await expect(
      encodeVernotBQE(msg, dsaKeys.secretKey, dsaKeys.publicKey, kemKeys.publicKey)
    ).rejects.toThrow(/unknown type/);
  });
});

// ─── Wire Format ─────────────────────────────────────────────────────────────

describe("encodeVernotBQE — wire format", () => {
  it("sets version byte 0x08 at position 0", async () => {
    const dsaKeys = await generateMLDSA44KeyPair();
    const kemKeys = generateBQERecipientKeyPair();
    const msg = makeMsg();

    const encoded = await encodeVernotBQE(msg, dsaKeys.secretKey, dsaKeys.publicKey, kemKeys.publicKey, { nowMs: Date.parse(msg.timestamp) });
    expect(encoded[0]).toBe(VERSION.BQE);
  });

  it("puts the type byte at position 1", async () => {
    const dsaKeys = await generateMLDSA44KeyPair();
    const kemKeys = generateBQERecipientKeyPair();
    const msg = makeMsg({ type: "deal_proposal" });

    const encoded = await encodeVernotBQE(msg, dsaKeys.secretKey, dsaKeys.publicKey, kemKeys.publicKey, { nowMs: Date.parse(msg.timestamp) });
    expect(encoded[1]).toBe(0x01); // TYPE_MAP["deal_proposal"]
  });

  it("encodes confidence as uint16 BE in bytes 2-3", async () => {
    const dsaKeys = await generateMLDSA44KeyPair();
    const kemKeys = generateBQERecipientKeyPair();
    const msg = makeMsg({ confidence: 0.95 });

    const encoded = await encodeVernotBQE(msg, dsaKeys.secretKey, dsaKeys.publicKey, kemKeys.publicKey, { nowMs: Date.parse(msg.timestamp) });
    const view = new DataView(encoded.buffer, encoded.byteOffset);
    expect(view.getUint16(2, false)).toBe(9500);
  });

  it("encodes null confidence as 0xFFFF sentinel", async () => {
    const dsaKeys = await generateMLDSA44KeyPair();
    const kemKeys = generateBQERecipientKeyPair();
    const msg = makeMsg({ confidence: null });

    const encoded = await encodeVernotBQE(msg, dsaKeys.secretKey, dsaKeys.publicKey, kemKeys.publicKey, { nowMs: Date.parse(msg.timestamp) });
    const view = new DataView(encoded.buffer, encoded.byteOffset);
    expect(view.getUint16(2, false)).toBe(0xFFFF);
  });
});
