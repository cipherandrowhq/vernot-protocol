/**
 * The VERNOT-N decoder rejects every non-canonical or malformed input (audit round 1, A6 decode side).
 */
import { describe, expect, it } from "vitest";
import { encodeVernotN, decodeVernotN } from "../encoderN";
import type { VernotJ } from "../core";

const base = (o: Partial<VernotJ> = {}): VernotJ => ({
  id: "req_0123456789ab", type: "deal_proposal", content: "Rate is 2.10 per mile",
  confidence: 0.9, metadata: { lane: "A" }, timestamp: "2026-12-03T12:00:00.000Z",
  signature: "a".repeat(64), ...o,
});

/** Offset of the metadata count for a compact-id message with the given content. */
const metaAt = (content: string) => 4 + 7 + 8 + 2 + new TextEncoder().encode(content).length;

async function wire(o: Partial<VernotJ> = {}) { return encodeVernotN(base(o)); }

function splice(w: Uint8Array, at: number, remove: number, insert: number[]): Uint8Array {
  const out = new Uint8Array(w.length - remove + insert.length);
  out.set(w.slice(0, at), 0);
  out.set(insert, at);
  out.set(w.slice(at + remove), at + insert.length);
  return out;
}

describe("strict VERNOT-N decode", () => {
  it("still decodes canonical output", async () => {
    const d = decodeVernotN(await wire({ metadata: { lane: "A", n: 1.5, ok: true, z: null, sub: { a: "b" } } }));
    expect(d.metadata).toEqual({ lane: "A", n: 1.5, ok: true, z: null, sub: { a: "b" } });
  });

  // Literal key "zq" and literal string "zz" (neither is in a codebook):
  // count(2) | 0x00 len(2) "zq" | 0x03 len(2) "zz"
  it("rejects a reserved value tag", async () => {
    const w = await wire({ metadata: { zq: "zz" } });
    const tagAt = metaAt(base().content) + 7;
    expect(w[tagAt]).toBe(0x03);
    w[tagAt] = 0x04;
    expect(() => decodeVernotN(w)).toThrow(/invalid_message/);
    w[tagAt] = 0x07;
    expect(() => decodeVernotN(w)).toThrow(/invalid_message/);
  });

  it("rejects an unknown value code instead of returning unk_N", async () => {
    const w = await wire({ metadata: { zq: "zz" } });
    const v = splice(w, metaAt(base().content) + 7, 5, [0x02, 0xfe]);
    expect(() => decodeVernotN(v)).toThrow(/unknown_metadata_value/);
  });

  it("rejects an unknown key code and key bytes 0x01-0x7F", async () => {
    const w = await wire({ metadata: { zq: "zz" } });
    const keyAt = metaAt(base().content) + 2;
    expect(() => decodeVernotN(splice(w, keyAt, 5, [0xff]))).toThrow(/unknown_metadata_key/);
    expect(() => decodeVernotN(splice(w, keyAt, 1, [0x05]))).toThrow(/invalid_message/);
  });

  it("rejects confidence 10001-65534", async () => {
    const w = await wire();
    w[2] = 0x27; w[3] = 0x11; // 10001
    expect(() => decodeVernotN(w)).toThrow(/invalid_message/);
    w[2] = 0xff; w[3] = 0x00;
    expect(() => decodeVernotN(w)).toThrow(/invalid_message/);
  });

  function nested(depth: number): Uint8Array {
    const head = [0x0e, 0x01, 0x23, 0x28, 0x00, 0x00, 0x01, 0x61, ...new Array(8).fill(0), 0x00, 0x01, 0x63]; // content "c" (Section 4: non-empty)
    const meta: number[] = [];
    for (let i = 0; i < depth; i++) meta.push(0x00, 0x01, 0x00, 0x00, 0x01, 0x78, 0x05); // count 1, literal key "x", object
    meta.push(0x00, 0x00); // innermost: empty object
    return new Uint8Array([...head, ...meta, ...new Array(32).fill(0)]);
  }

  it("accepts nesting depth 64 and rejects 65, without overflowing the stack", () => {
    expect(() => decodeVernotN(nested(64))).not.toThrow();
    expect(() => decodeVernotN(nested(65))).toThrow(/invalid_message.*depth/);
    expect(() => decodeVernotN(nested(20000))).toThrow(/invalid_message.*depth/);
  });

  it("rejects duplicate metadata keys", async () => {
    const w = await wire({ metadata: { zq: "zz", zr: "zz" } });
    const r = metaAt(base().content) + 12 + 4;
    expect(w[r]).toBe("r".charCodeAt(0));
    w[r] = "q".charCodeAt(0);
    expect(() => decodeVernotN(w)).toThrow(/invalid_message.*duplicate/);
  });

  it("rejects trailing bytes and a short digest", async () => {
    const w = await wire();
    expect(() => decodeVernotN(new Uint8Array([...w, 0]))).toThrow(/invalid_message/);
    expect(() => decodeVernotN(w.slice(0, w.length - 1))).toThrow(/truncated|invalid_message/);
  });

  it("rejects a metadata count larger than its entries", async () => {
    const w = await wire({ metadata: { zq: "zz" } });
    const m = metaAt(base().content);
    w[m + 1] = 2;
    expect(() => decodeVernotN(w)).toThrow(/truncated|invalid_message/);
  });

  it("rejects invalid UTF-8", async () => {
    const w = await wire({ content: "abc" });
    w[4 + 7 + 8 + 2] = 0xff;
    expect(() => decodeVernotN(w)).toThrow(/invalid_message/);
  });

  it("reports truncation as truncated, never a RangeError", async () => {
    const w = await wire({ metadata: { lane: "A", n: 1.5 } });
    for (let n = 1; n < w.length - 32; n++) {
      let err: unknown;
      try { decodeVernotN(w.slice(0, n)); } catch (e) { err = e; }
      expect(String(err)).toMatch(/truncated|invalid_message|buffer too short/);
    }
  });
});
