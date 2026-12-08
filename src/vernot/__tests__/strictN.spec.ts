/** Round-2 R2-A6/A7: the N parser and encoder enforce Section 4 and canonical forms. */
import { describe, expect, it } from "vitest";
import { encodeVernotN, decodeVernotN } from "../encoderN";
import { encodeVernotNQ2, decodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import type { VernotJ } from "../core";

const base = (o: Partial<VernotJ> = {}): VernotJ => ({
  id: "req_0123456789ab", type: "task_request", content: "Run it", confidence: 0.5,
  metadata: { deal_id: "d1" }, timestamp: "2026-12-03T12:00:00.000Z", signature: "", ...o,
});

/** Locate the content field of an N wire for `base()` (literal-free layout). */
async function wire(o: Partial<VernotJ> = {}) { return encodeVernotN(base(o)); }

describe("encodeVernotN enforces Section 4", () => {
  it.each([
    ["empty content", { content: "   " }],
    ["confidence over 1", { confidence: 1.5 }],
    ["non-canonical timestamp", { timestamp: "2026-12-03T12:00:00Z" }],
    ["array metadata", { metadata: { a: [1, 2] } }],
  ])("refuses %s", async (_n, o) => {
    await expect(encodeVernotN(base(o as Partial<VernotJ>))).rejects.toThrow(/invalid_message|confidence must be between/);
  });
});

describe("decodeVernotN enforces Section 4 and canonical forms", () => {
  it("refuses whitespace-only content", async () => {
    const w = await wire({ content: "X" });
    const i = w.indexOf(0x58); // "X"
    w[i] = 0x20;
    expect(() => decodeVernotN(w)).toThrow(/invalid_message/);
  });

  it("refuses a timestamp past 9999-12-31", async () => {
    const w = await wire();
    // timestamp follows version, type, confidence (2) and the 7-byte compact id
    const v = new DataView(w.buffer, w.byteOffset);
    expect(v.getUint32(11, false) * 2 ** 32 + v.getUint32(15, false)).toBe(Date.parse("2026-12-03T12:00:00.000Z"));
    v.setUint32(11, 0x0000e677, false); v.setUint32(15, 0xd21fdc00, false); // 253402300800000, year 10000
    expect(() => decodeVernotN(w)).toThrow(/invalid_message/);
  });

  it("refuses a literal metadata key that has a code", async () => {
    const w = await wire({ metadata: { deal_id: "d1" } });
    // rebuild metadata with the literal form of deal_id
    const coded = w.indexOf(0x81);
    const lit = new TextEncoder().encode("deal_id");
    const out = new Uint8Array(w.length + 2 + lit.length);
    out.set(w.subarray(0, coded));
    out[coded] = 0x00; out[coded + 1] = 0; out[coded + 2] = lit.length; out.set(lit, coded + 3);
    out.set(w.subarray(coded + 1), coded + 3 + lit.length);
    expect(() => decodeVernotN(out)).toThrow(/invalid_message/);
  });

  it("refuses a literal id that has a compact form", async () => {
    const lit = await wire({ id: "Req_0123456789ab" }); // literal (capital R)
    const i = lit.indexOf(0x52); // "R"
    lit[i] = 0x72; // now "req_0123456789ab" written literally
    expect(() => decodeVernotN(lit)).toThrow(/invalid_message/);
  });

  it("NQ v2 still round-trips a valid message", async () => {
    const k = await generateMLDSA44KeyPair();
    const w = await encodeVernotNQ2(base(), k.secretKey, k.publicKey, k.keyId);
    expect((await decodeVernotNQ2(w, k.publicKey, { recipientKeyIds: [k.keyId] })).verified).toBe(true);
  });
});
