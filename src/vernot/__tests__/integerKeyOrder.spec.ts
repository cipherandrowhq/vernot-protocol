/**
 * Section 7.4 (draft-00): N entries follow the J text order. JS objects put
 * integer-like keys first, so the encoder refuses objects where that order is lost.
 */
import { describe, expect, it } from "vitest";
import { encodeVernotN, decodeVernotN } from "../encoderN";
import type { VernotJ } from "../core";

const base: VernotJ = {
  id: "req_0123456789ab", type: "deal_proposal", content: "x", confidence: 0.9,
  metadata: {}, timestamp: "2026-12-03T12:00:00.000Z", signature: "a".repeat(64),
};
const enc = (metadata: Record<string, unknown>) => encodeVernotN({ ...base, metadata });

describe("N metadata entry order with integer-like keys", () => {
  it("refuses {b, 2}, which JS reorders to {2, b}", async () => {
    await expect(enc(JSON.parse('{"b":1,"2":2}'))).rejects.toThrow(/invalid_message.*integer-like/);
  });
  it("refuses it when nested", async () => {
    await expect(enc({ outer: JSON.parse('{"z":1,"0":2}') })).rejects.toThrow(/integer-like/);
  });
  it("refuses two integer-like keys", async () => {
    await expect(enc(JSON.parse('{"2":1,"1":2}'))).rejects.toThrow(/integer-like/);
  });
  it("accepts a lone integer-like key, where order cannot change", async () => {
    const back = decodeVernotN(await enc({ "7": "a" }));
    expect(back.metadata).toEqual({ "7": "a" });
  });
  it("accepts keys that only look numeric: '01', '-1', '1.5', '4294967295'", async () => {
    const m = JSON.parse('{"b":1,"01":2,"-1":3,"1.5":4,"4294967295":5}');
    expect(Object.keys(decodeVernotN(await enc(m)).metadata)).toEqual(["b", "01", "-1", "1.5", "4294967295"]);
  });
});
