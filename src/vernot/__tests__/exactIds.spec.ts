/**
 * VERNOT-N keeps every ID exactly (audit round 1, A6 encoder side / K1).
 */
import { describe, expect, it } from "vitest";
import { encodeVernotN, decodeVernotN } from "../encoderN";
import type { VernotJ } from "../core";

const m = (id: string): VernotJ => ({
  id, type: "deal_proposal", content: "x", confidence: null, metadata: {},
  timestamp: "2026-12-03T12:00:00.000Z", signature: "a".repeat(64),
});

describe("IDs round-trip exactly", () => {
  for (const id of [
    "req_0123456789ab", "resp_ffffffffffff", // compact form
    "req_ABC", "req_abc", "req_0123456789AB", "req_0123456789abcdef", "req_0123456789a",
    "REQ_0123456789ab", "agent-7/msg-42", "nosuchprefix_0123456789ab", "req__0123456789ab",
  ]) {
    it(id, async () => {
      expect(decodeVernotN(await encodeVernotN(m(id))).id).toBe(id);
    });
  }

  it("uses the 7-byte compact form only for <prefix>_<12 lowercase hex>", async () => {
    const compact = await encodeVernotN(m("req_0123456789ab"));
    const raw = await encodeVernotN(m("req_0123456789AB"));
    expect(raw.length - compact.length).toBe(3 + "req_0123456789AB".length - 7);
  });

  it("refuses lengths that would wrap a uint16", async () => {
    await expect(encodeVernotN(m("x".repeat(65536)))).rejects.toThrow(/id too long/);
    const many: Record<string, unknown> = {};
    for (let i = 0; i < 65536; i++) many[`k${i}`] = null;
    await expect(encodeVernotN({ ...m("req_0123456789ab"), metadata: many })).rejects.toThrow(/too many metadata keys/);
  });
});
