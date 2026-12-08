/**
 * Codebook lookups must not resolve Object.prototype names (audit round 1, A1).
 */
import { describe, expect, it } from "vitest";
import { encodeVernotN, decodeVernotN } from "../encoderN";
import { encodeVernotNQ, decodeVernotNQ, generateMLDSA44KeyPair } from "../encoderNQ";
import { encodeVernotBQE, generateBQERecipientKeyPair } from "../encoderBQE";
import type { VernotJ } from "../core";

const PROTO_NAMES = ["constructor", "toString", "valueOf", "hasOwnProperty", "__proto__", "isPrototypeOf"];

const base = (o: Partial<VernotJ> = {}): VernotJ => ({
  id: "req_0123456789ab",
  type: "deal_proposal",
  content: "Rate is 2.10 per mile",
  confidence: 0.9,
  metadata: {},
  timestamp: "2026-12-03T12:00:00.000Z",
  signature: "a".repeat(64),
  ...o,
});

describe("prototype names are plain strings to every codebook", () => {
  for (const name of PROTO_NAMES) {
    it(`type "${name}" is refused by N, NQ and BQE encoders`, async () => {
      await expect(encodeVernotN(base({ type: name }))).rejects.toThrow(/unknown type/);
      const dsa = await generateMLDSA44KeyPair();
      await expect(encodeVernotNQ(base({ type: name }), dsa.secretKey, dsa.publicKey)).rejects.toThrow(/unknown type/);
      const kem = generateBQERecipientKeyPair();
      await expect(encodeVernotBQE(base({ type: name }), dsa.secretKey, dsa.publicKey, kem.publicKey)).rejects.toThrow(/unknown type/);
    });

    it(`metadata key and value "${name}" round-trip unchanged`, async () => {
      const metadata: Record<string, unknown> = {};
      Object.defineProperty(metadata, name, { value: name, enumerable: true, writable: true, configurable: true });
      metadata.other = name;
      const d = decodeVernotN(await encodeVernotN(base({ metadata })));
      expect(Object.keys(d.metadata)).toEqual([name, "other"]);
      expect(Object.getOwnPropertyDescriptor(d.metadata, name)?.value).toBe(name);
      expect(d.metadata.other).toBe(name);
    });

    it(`id "${name}_0123456789ab" round-trips unchanged`, async () => {
      const id = `${name}_0123456789ab`;
      const d = decodeVernotN(await encodeVernotN(base({ id })));
      expect(d.id).toBe(id);
      expect(d.content).toBe(base().content);
    });
  }

  it("a __proto__ object value cannot hide fields in decoded metadata", async () => {
    const metadata = JSON.parse('{"__proto__":{"rate_per_mile":9.99}}');
    const d = decodeVernotN(await encodeVernotN(base({ metadata })));
    expect(Object.getPrototypeOf(d.metadata)).toBe(Object.prototype);
    expect((d.metadata as Record<string, unknown>).rate_per_mile).toBeUndefined();
    expect(Object.keys(d.metadata)).toEqual(["__proto__"]);
  });

  it("NQ verifies only the content that was signed (constructor_ id PoC)", async () => {
    const dsa = await generateMLDSA44KeyPair();
    const msg = base({ id: "constructor_0123456789ab" });
    const r = await decodeVernotNQ(await encodeVernotNQ(msg, dsa.secretKey, dsa.publicKey), dsa.publicKey);
    expect(r.verified).toBe(true);
    expect(r.msg.id).toBe(msg.id);
    expect(r.msg.content).toBe(msg.content);
  });
});
