/** The faster digest path (sync SHA-256 for small inputs) must write the same bytes as Web Crypto. */
import { describe, it, expect } from "vitest";
import { encodeVernotN, encodeVernotNBody, decodeVernotN, checkNDigest } from "../encoderN";
import { encodeVernotNQ2, decodeVernotNQ2, generateMLDSA44KeyPair, computeKeyId } from "../encoderNQ";
import type { VernotJ } from "../core";

const te = new TextEncoder();
const base = (content: string): VernotJ => ({
  id: "resp_3f9a0c12be44", type: "approval_granted", content, confidence: 0.95,
  metadata: { rate_per_mile: 2.41, payment_terms: "NET-30" }, timestamp: "2026-12-04T06:00:00.000Z", signature: "",
});
const webDigest = async (m: VernotJ) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", te.encode(`${m.id}|${m.type}|${m.content}|${m.timestamp}`)));
// digest input = id|type|content|timestamp; the fixed parts are 59 bytes here.
const fixed = te.encode(`resp_3f9a0c12be44|approval_granted||2026-12-04T06:00:00.000Z`).length;

describe("VERNOT-N digest paths", () => {
  for (const total of [80, 4095, 4096, 4097, 9000]) {
    it(`digest input of ${total} bytes matches Web Crypto`, async () => {
      const m = base("a".repeat(total - fixed));
      const wire = await encodeVernotN(m);
      expect(wire.slice(-32)).toEqual(await webDigest(m));
      expect(wire.slice(0, -32)).toEqual(encodeVernotNBody(m));
      expect(await checkNDigest(decodeVernotN(wire))).toBe(true);
    });
  }

  it("a changed byte still fails the digest on both paths", async () => {
    for (const total of [200, 6000]) {
      const wire = await encodeVernotN(base("b".repeat(total - fixed)));
      wire[30] ^= 1;
      expect(await checkNDigest(decodeVernotN(wire))).toBe(false);
    }
  });

  it("encodeVernotNBody runs every encode check", () => {
    expect(() => encodeVernotNBody({ ...base("x"), confidence: 2 })).toThrow();
    expect(() => encodeVernotNBody({ ...base("   ") })).toThrow(/invalid_message/);
    expect(() => encodeVernotNBody({ ...base("x"), type: "nope" as any })).toThrow();
  });

  it("NQ2 still signs the N body without the digest", async () => {
    const kp = await generateMLDSA44KeyPair();
    const to = await computeKeyId(kp.publicKey);
    const m = base("Approved.");
    const wire = await encodeVernotNQ2(m, kp.secretKey, kp.publicKey, to);
    const body = encodeVernotNBody(m);
    expect(wire.slice(1, body.length)).toEqual(body.slice(1));
    const r = await decodeVernotNQ2(wire, kp.publicKey, { recipientKeyIds: [to] });
    expect(r.verified).toBe(true);
  });
});
