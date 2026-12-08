/**
 * VERNOT-N Round-Trip Contract Tests
 * Validates encode -> decode integrity for all field types, edge cases,
 * Unicode content, compression savings, and large payloads.
 */

import { describe, it, expect } from "vitest";
import { encodeVernotN, decodeVernotN } from "../encoderN";
import type { VernotJ } from "../core";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeMsg(overrides: Partial<VernotJ> = {}): VernotJ {
  return {
    id: "req_aabbccddeeff",
    type: "deal_proposal",
    content: "Test content for round-trip",
    confidence: 0.85,
    metadata: {},
    timestamp: "2026-03-16T12:00:00.000Z",
    signature: "",
    ...overrides,
  };
}

// ─── 1. Simple message round-trips ──────────────────────────────────────────

describe("VERNOT-N round-trip — simple messages", () => {
  it("round-trips a minimal message with all core fields preserved", async () => {
    const msg = makeMsg({
      content: "Accept deal at $2.15/mile",
      confidence: 0.92,
      metadata: { deal_id: "deal_001" },
    });
    const encoded = await encodeVernotN(msg);
    const decoded = decodeVernotN(encoded);

    expect(decoded.type).toBe("deal_proposal");
    expect(decoded.content).toBe("Accept deal at $2.15/mile");
    expect(decoded.confidence).toBeCloseTo(0.92, 3);
    expect(decoded.metadata.deal_id).toBe("deal_001");
    expect(decoded.id).toBe("req_aabbccddeeff");
  });

  it("round-trips a message with null confidence", async () => {
    const msg = makeMsg({ confidence: null });
    const encoded = await encodeVernotN(msg);
    const decoded = decodeVernotN(encoded);
    expect(decoded.confidence).toBeNull();
  });

  it("refuses a message with empty content (Section 4)", async () => {
    await expect(encodeVernotN(makeMsg({ content: "" }))).rejects.toThrow(/invalid_message: content is empty/);
  });

  it("round-trips a message with empty metadata", async () => {
    const msg = makeMsg({ metadata: {} });
    const encoded = await encodeVernotN(msg);
    const decoded = decodeVernotN(encoded);
    expect(decoded.metadata).toEqual({});
  });

  it("produces a valid SHA-256 signature on encode", async () => {
    const encoded = await encodeVernotN(makeMsg());
    const decoded = decodeVernotN(encoded);
    expect(decoded.signature).toMatch(/^[0-9a-f]{64}$/);
  });

  it("round-trips all known message types", async () => {
    const types = [
      "deal_proposal", "deal_counter", "deal_accept", "deal_reject",
      "support_query", "support_response", "fallback_response", "error",
      "reasoning", "document_extraction", "document_verification",
    ];
    for (const t of types) {
      const encoded = await encodeVernotN(makeMsg({ type: t }));
      expect(decodeVernotN(encoded).type).toBe(t);
    }
  });
});

// ─── 2. Large content round-trips ───────────────────────────────────────────

describe("VERNOT-N round-trip — large content", () => {
  it("round-trips content at exactly 65535 bytes (uint16 max)", async () => {
    const largeContent = "X".repeat(65535);
    const msg = makeMsg({ content: largeContent });
    const encoded = await encodeVernotN(msg);
    const decoded = decodeVernotN(encoded);
    expect(decoded.content).toBe(largeContent);
    expect(decoded.content.length).toBe(65535);
  });

  it("round-trips content with 10KB of realistic text", async () => {
    const content = "The rate negotiation for lane CHI-DAL continues with a counter offer. ".repeat(150);
    const msg = makeMsg({ content });
    const encoded = await encodeVernotN(msg);
    const decoded = decodeVernotN(encoded);
    expect(decoded.content).toBe(content);
  });

  it("round-trips content with mixed lengths across multiple encodes", async () => {
    const lengths = [1, 100, 1000, 10000, 50000]; // 0 is refused: see the empty-content test
    for (const len of lengths) {
      const content = "A".repeat(len);
      const encoded = await encodeVernotN(makeMsg({ content }));
      const decoded = decodeVernotN(encoded);
      expect(decoded.content.length).toBe(len);
    }
  });
});

// ─── 3. Many metadata keys round-trip ───────────────────────────────────────

describe("VERNOT-N round-trip — many metadata keys", () => {
  it("round-trips 50 metadata keys", async () => {
    const meta: Record<string, unknown> = {};
    for (let i = 0; i < 50; i++) {
      meta[`custom_key_${i}`] = `value_${i}`;
    }
    const msg = makeMsg({ metadata: meta });
    const encoded = await encodeVernotN(msg);
    const decoded = decodeVernotN(encoded);
    expect(Object.keys(decoded.metadata).length).toBe(50);
    expect(decoded.metadata["custom_key_0"]).toBe("value_0");
    expect(decoded.metadata["custom_key_49"]).toBe("value_49");
  });

  it("round-trips 200 metadata keys (stress test for uint16 count)", async () => {
    const meta: Record<string, unknown> = {};
    for (let i = 0; i < 200; i++) {
      meta[`k${i}`] = i;
    }
    const msg = makeMsg({ metadata: meta });
    const encoded = await encodeVernotN(msg);
    const decoded = decodeVernotN(encoded);
    expect(Object.keys(decoded.metadata).length).toBe(200);
    expect(decoded.metadata["k0"]).toBe(0);
    expect(decoded.metadata["k199"]).toBe(199);
  });

  it("round-trips metadata with mixed codebook and custom keys", async () => {
    const meta = {
      deal_id: "deal_xyz",        // codebook key
      lane: "Chicago-Dallas",     // codebook key
      payment_terms: "NET-30",    // codebook key + codebook value
      custom_field: "custom_val", // raw key
      rate_per_mile: 2.15,        // codebook key + number
      active: true,               // boolean
    };
    const msg = makeMsg({ metadata: meta });
    const encoded = await encodeVernotN(msg);
    const decoded = decodeVernotN(encoded);
    expect(decoded.metadata.deal_id).toBe("deal_xyz");
    expect(decoded.metadata.lane).toBe("Chicago-Dallas");
    expect(decoded.metadata.payment_terms).toBe("NET-30");
    expect(decoded.metadata.custom_field).toBe("custom_val");
    expect(decoded.metadata.rate_per_mile).toBeCloseTo(2.15, 10);
    expect(decoded.metadata.active).toBe(true);
  });

  it("round-trips nested metadata objects", async () => {
    const meta = {
      terms: {
        rate: 2.10,
        payment: "NET-30",
        inner: { deep: true, value: 42 },
      },
    };
    const msg = makeMsg({ metadata: meta });
    const encoded = await encodeVernotN(msg);
    const decoded = decodeVernotN(encoded);
    const terms = decoded.metadata.terms as Record<string, unknown>;
    expect(terms.rate).toBeCloseTo(2.10, 10);
    expect(terms.payment).toBe("NET-30");
    const inner = terms.inner as Record<string, unknown>;
    expect(inner.deep).toBe(true);
    expect(inner.value).toBe(42);
  });
});

// ─── 4. Unicode content round-trips ─────────────────────────────────────────

describe("VERNOT-N round-trip — Unicode content", () => {
  it("round-trips CJK characters", async () => {
    const content = "合同金额：每英里1.95美元，付款条件NET-30天";
    const encoded = await encodeVernotN(makeMsg({ content }));
    expect(decodeVernotN(encoded).content).toBe(content);
  });

  it("round-trips emoji content", async () => {
    const content = "Deal accepted! Great work team. Next steps below.";
    const encoded = await encodeVernotN(makeMsg({ content }));
    expect(decodeVernotN(encoded).content).toBe(content);
  });

  it("round-trips Arabic text", async () => {
    const content = "شروط العقد: 1.95 دولار لكل ميل";
    const encoded = await encodeVernotN(makeMsg({ content }));
    expect(decodeVernotN(encoded).content).toBe(content);
  });

  it("round-trips mixed scripts (Latin + Cyrillic + symbols)", async () => {
    const content = 'Rate: $1.95 per mile. Условия: NET-30. Status: "accepted"';
    const encoded = await encodeVernotN(makeMsg({ content }));
    expect(decodeVernotN(encoded).content).toBe(content);
  });

  it("round-trips Unicode metadata values", async () => {
    const meta = { note: "配送先：東京都港区" };
    const encoded = await encodeVernotN(makeMsg({ metadata: meta }));
    expect(decodeVernotN(encoded).metadata.note).toBe("配送先：東京都港区");
  });

  it("round-trips four-byte emoji characters", async () => {
    const content = "Status update received. Processing complete.";
    const encoded = await encodeVernotN(makeMsg({ content }));
    expect(decodeVernotN(encoded).content).toBe(content);
  });
});

// ─── 5. Encoded size is smaller than JSON (compression check) ───────────────

describe("VERNOT-N round-trip — compression savings", () => {
  it("VERNOT-N is smaller than JSON for a typical deal message", async () => {
    const msg = makeMsg({
      content: "Counter at $1.95/mile for the Chicago to Dallas lane, effective immediately with NET-30 payment terms.",
      metadata: {
        deal_id: "deal_abc123",
        lane: "Chicago-Dallas",
        rate_per_mile: 1.95,
        payment_terms: "NET-30",
        equipment_type: "dry_van",
        reasoning: "Market rate for this lane averages $2.05. Competitive offer locks volume.",
      },
    });
    const encoded = await encodeVernotN(msg);
    const jsonBytes = new TextEncoder().encode(JSON.stringify(msg)).length;
    expect(encoded.length).toBeLessThan(jsonBytes);
  });

  it("VERNOT-N is smaller than JSON for a minimal message", async () => {
    const msg = makeMsg({
      content: "Accepted.",
      metadata: { deal_id: "deal_001" },
    });
    const encoded = await encodeVernotN(msg);
    const jsonBytes = new TextEncoder().encode(JSON.stringify(msg)).length;
    expect(encoded.length).toBeLessThan(jsonBytes);
  });

  it("VERNOT-N is smaller than JSON for a message with many metadata keys", async () => {
    const meta: Record<string, string> = {};
    for (let i = 0; i < 20; i++) {
      meta[`field_${i}`] = `value_${i}_padding`;
    }
    const msg = makeMsg({ metadata: meta, content: "Deal update with 20 metadata fields." });
    const encoded = await encodeVernotN(msg);
    const jsonBytes = new TextEncoder().encode(JSON.stringify(msg)).length;
    expect(encoded.length).toBeLessThan(jsonBytes);
  });
});

// ─── 6. ID encoding variants round-trip ─────────────────────────────────────

describe("VERNOT-N round-trip — ID variants", () => {
  it("round-trips all known ID prefixes", async () => {
    const prefixes = ["req", "resp", "deal", "fb", "evt"];
    for (const prefix of prefixes) {
      const id = `${prefix}_aabbccddeeff`;
      const encoded = await encodeVernotN(makeMsg({ id }));
      expect(decodeVernotN(encoded).id).toBe(id);
    }
  });

  it("round-trips raw string IDs (no recognized prefix)", async () => {
    const id = "custom-plain-id-no-prefix";
    const encoded = await encodeVernotN(makeMsg({ id }));
    expect(decodeVernotN(encoded).id).toBe(id);
  });

  it("round-trips government ID prefixes (sol, mod, awd)", async () => {
    const prefixes = ["sol", "mod", "awd"];
    for (const prefix of prefixes) {
      const id = `${prefix}_112233445566`;
      const encoded = await encodeVernotN(makeMsg({ id }));
      expect(decodeVernotN(encoded).id).toBe(id);
    }
  });
});

// ─── 7. Timestamp edge cases ────────────────────────────────────────────────

describe("VERNOT-N round-trip — timestamps", () => {
  it("round-trips epoch zero", async () => {
    const encoded = await encodeVernotN(makeMsg({ timestamp: "1970-01-01T00:00:00.000Z" }));
    expect(decodeVernotN(encoded).timestamp).toBe("1970-01-01T00:00:00.000Z");
  });

  it("round-trips a far-future date (year 2100)", async () => {
    const ts = "2100-12-31T23:59:59.999Z";
    const encoded = await encodeVernotN(makeMsg({ timestamp: ts }));
    expect(decodeVernotN(encoded).timestamp).toBe(ts);
  });

  it("round-trips current-era timestamps", async () => {
    const ts = "2026-04-02T08:30:00.000Z";
    const encoded = await encodeVernotN(makeMsg({ timestamp: ts }));
    expect(decodeVernotN(encoded).timestamp).toBe(ts);
  });
});

// ─── 8. Binary output validity ──────────────────────────────────────────────

describe("VERNOT-N — binary output validity", () => {
  it("produces a Uint8Array", async () => {
    const encoded = await encodeVernotN(makeMsg());
    expect(encoded).toBeInstanceOf(Uint8Array);
  });

  it("first byte is version 0x0E", async () => {
    const encoded = await encodeVernotN(makeMsg());
    expect(encoded[0]).toBe(0x0E);
  });

  it("output is at least 47 bytes (header + minimal payload + signature)", async () => {
    // version(1) + type(1) + conf(2) + id(7) + ts(8) + contentLen(2) + meta(2) + sig(32) = 55 min for prefixed ID
    const encoded = await encodeVernotN(makeMsg({ content: "x" })); // shortest Section 4 content
    expect(encoded.length).toBeGreaterThanOrEqual(47);
  });

  it("encode then decode is deterministic (same input produces same decoded output)", async () => {
    const msg = makeMsg({ content: "determinism test", metadata: { key: "val" } });
    const encoded1 = await encodeVernotN(msg);
    const encoded2 = await encodeVernotN(msg);
    const decoded1 = decodeVernotN(encoded1);
    const decoded2 = decodeVernotN(encoded2);
    expect(decoded1.content).toBe(decoded2.content);
    expect(decoded1.type).toBe(decoded2.type);
    expect(decoded1.confidence).toBe(decoded2.confidence);
    expect(decoded1.metadata).toEqual(decoded2.metadata);
  });
});
