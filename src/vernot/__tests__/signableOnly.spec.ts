/**
 * Signing encoders refuse messages that break Section 4 (audit round 1, A7).
 */
import { describe, expect, it } from "vitest";
import { encodeVernotNQ, generateMLDSA44KeyPair } from "../encoderNQ";
import { encodeVernotBQE, generateBQERecipientKeyPair } from "../encoderBQE";
import type { VernotJ } from "../core";

const ok: VernotJ = {
  id: "req_0123456789ab", type: "deal_proposal", content: "Rate is 2.10 per mile",
  confidence: 0.9, metadata: { lane: "A", nested: { n: 1 } },
  timestamp: "2026-12-03T12:00:00.000Z", signature: "a".repeat(64),
};

const bad: Array<[string, Partial<VernotJ> | Record<string, unknown>]> = [
  ["empty id", { id: "" }],
  ["numeric id", { id: 42 }],
  ["empty content", { content: "" }],
  ["whitespace content", { content: "  \n\t" }],
  ["lone surrogate in content", { content: "a\ud800b" }],
  ["confidence 7", { confidence: 7 }],
  ["confidence -0.1", { confidence: -0.1 }],
  ["confidence NaN", { confidence: NaN }],
  ["timestamp 'whenever'", { timestamp: "whenever" }],
  ["timestamp without milliseconds", { timestamp: "2026-12-03T12:00:00Z" }],
  ["timestamp with offset", { timestamp: "2026-12-03T12:00:00.000+01:00" }],
  ["impossible date", { timestamp: "2026-02-30T12:00:00.000Z" }],
  ["array metadata", { metadata: [] }],
  ["null metadata", { metadata: null }],
  ["array value", { metadata: { a: [1, 2] } }],
  ["Infinity value", { metadata: { a: Infinity } }],
  ["Date value", { metadata: { a: new Date(0) } }],
  ["function value", { metadata: { a: () => 1 } }],
  ["bigint value", { metadata: { a: 1n } }],
  ["deep nesting", { metadata: (() => { let o: Record<string, unknown> = {}; for (let i = 0; i < 70; i++) o = { x: o }; return o; })() }],
];

describe("signing encoders enforce Section 4", () => {
  it("accept a valid message", async () => {
    const dsa = await generateMLDSA44KeyPair();
    const kem = generateBQERecipientKeyPair();
    await expect(encodeVernotNQ(ok, dsa.secretKey, dsa.publicKey)).resolves.toBeInstanceOf(Uint8Array);
    await expect(encodeVernotBQE(ok, dsa.secretKey, dsa.publicKey, kem.publicKey)).resolves.toBeInstanceOf(Uint8Array);
  });

  for (const [name, patch] of bad) {
    it(`refuse ${name}`, async () => {
      const dsa = await generateMLDSA44KeyPair();
      const kem = generateBQERecipientKeyPair();
      const m = { ...ok, ...patch } as VernotJ;
      await expect(encodeVernotNQ(m, dsa.secretKey, dsa.publicKey)).rejects.toThrow(/invalid_message/);
      await expect(encodeVernotBQE(m, dsa.secretKey, dsa.publicKey, kem.publicKey)).rejects.toThrow(/invalid_message/);
    });
  }
});
