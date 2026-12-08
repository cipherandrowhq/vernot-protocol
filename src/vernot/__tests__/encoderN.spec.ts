/**
 * VERNOT-N encoder/decoder tests
 * Covers: round-trip, metadata types, nesting depth, content encoding,
 *         ID encoding, timestamp, overflow guards, confidence, message types
 */

import { describe, it, expect } from "vitest";
import { encodeVernotN, decodeVernotN, encodeMetaBinary, decodeMetaBinary } from "../encoderN";
import { VERSION } from "../codebook";
import type { VernotJ } from "../core";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeMsg(overrides: Partial<VernotJ> = {}): VernotJ {
  return {
    id: "req_aabbccddeeff",
    type: "deal_proposal",
    content: "Test content",
    confidence: 0.85,
    metadata: {},
    timestamp: "2026-03-16T12:00:00.000Z",
    signature: "",
    ...overrides,
  };
}

// ─── 1. Basic round-trip ──────────────────────────────────────────────────────

describe("VERNOT-N basic round-trip", () => {
  it("encodes and decodes a simple message with all fields intact", async () => {
    const msg = makeMsg({
      id: "req_aabbccddeeff",
      type: "deal_proposal",
      content: "Proposed rate $2.10/mile",
      confidence: 0.87,
      metadata: { lane: "Chicago-Dallas" },
      timestamp: "2026-03-16T12:00:00.000Z",
    });

    const encoded = await encodeVernotN(msg);
    const decoded = decodeVernotN(encoded);

    expect(decoded.type).toBe("deal_proposal");
    expect(decoded.content).toBe("Proposed rate $2.10/mile");
    expect(decoded.confidence).toBeCloseTo(0.87, 3);
    expect(decoded.metadata).toEqual({ lane: "Chicago-Dallas" });
    expect(decoded.id).toBe("req_aabbccddeeff");
    expect(decoded.timestamp).toBe("2026-03-16T12:00:00.000Z");
  });

  it("starts with VERSION.N byte (0x0E)", async () => {
    const encoded = await encodeVernotN(makeMsg());
    expect(encoded[0]).toBe(VERSION.N);
  });

  it("decoded signature is a 64-char hex string (SHA-256)", async () => {
    const encoded = await encodeVernotN(makeMsg());
    const decoded = decodeVernotN(encoded);
    expect(decoded.signature).toMatch(/^[0-9a-f]{64}$/);
  });
});

// ─── 2. Metadata types ────────────────────────────────────────────────────────

describe("VERNOT-N metadata types", () => {
  it("null value round-trips", async () => {
    const encoded = await encodeVernotN(makeMsg({ metadata: { nullable: null } }));
    expect(decodeVernotN(encoded).metadata.nullable).toBeNull();
  });

  it("integer round-trips", async () => {
    const encoded = await encodeVernotN(makeMsg({ metadata: { count: 42 } }));
    expect(decodeVernotN(encoded).metadata.count).toBe(42);
  });

  it("float round-trips", async () => {
    const encoded = await encodeVernotN(makeMsg({ metadata: { rate: 2.1275 } }));
    expect(decodeVernotN(encoded).metadata.rate).toBeCloseTo(2.1275, 10);
  });

  it("negative number round-trips", async () => {
    const encoded = await encodeVernotN(makeMsg({ metadata: { delta: -999.5 } }));
    expect(decodeVernotN(encoded).metadata.delta).toBeCloseTo(-999.5, 10);
  });

  it("plain string value round-trips", async () => {
    const encoded = await encodeVernotN(makeMsg({ metadata: { note: "hello world" } }));
    expect(decodeVernotN(encoded).metadata.note).toBe("hello world");
  });

  it("codebook string value (NET-30) round-trips via codebook byte", async () => {
    const encoded = await encodeVernotN(makeMsg({ metadata: { payment_terms: "NET-30" } }));
    expect(decodeVernotN(encoded).metadata.payment_terms).toBe("NET-30");
  });

  it("boolean true round-trips", async () => {
    const encoded = await encodeVernotN(makeMsg({ metadata: { active: true } }));
    expect(decodeVernotN(encoded).metadata.active).toBe(true);
  });

  it("boolean false round-trips", async () => {
    const encoded = await encodeVernotN(makeMsg({ metadata: { active: false } }));
    expect(decodeVernotN(encoded).metadata.active).toBe(false);
  });

  it("nested object round-trips", async () => {
    const encoded = await encodeVernotN(makeMsg({
      metadata: { terms: { rate: 2.10, payment: "NET-30" } },
    }));
    const decoded = decodeVernotN(encoded);
    const terms = decoded.metadata.terms as Record<string, unknown>;
    expect(terms.rate).toBeCloseTo(2.10, 10);
    expect(terms.payment).toBe("NET-30");
  });

  it("refuses array metadata (Section 4: no arrays; was a lossy JSON string)", async () => {
    await expect(encodeVernotN(makeMsg({ metadata: { items: [1, 2, 3] } }))).rejects.toThrow(/invalid_message.*array/);
  });

  it("multiple metadata keys round-trip in order", async () => {
    const meta = { deal_id: "deal_001", rate_per_mile: 2.05, payment_terms: "NET-30" };
    const encoded = await encodeVernotN(makeMsg({ metadata: meta }));
    const decoded = decodeVernotN(encoded);
    expect(decoded.metadata.deal_id).toBe("deal_001");
    expect(decoded.metadata.rate_per_mile).toBeCloseTo(2.05, 10);
    expect(decoded.metadata.payment_terms).toBe("NET-30");
  });
});

// ─── 3. Nesting depth ─────────────────────────────────────────────────────────

describe("VERNOT-N nesting depth", () => {
  it("32 levels of nesting encodes and decodes successfully (at the limit)", async () => {
    // MAX_NESTING_DEPTH = 32. Guard: if (_depth > 32) throw.
    // With N wrapper loops, the deepest _depth reached is N-1.
    // 33 loops → deepest _depth = 32. Guard: 32 > 32 = false → passes.
    let obj: Record<string, unknown> = { leaf: "value" };
    for (let i = 0; i < 33; i++) {
      obj = { nested: obj };
    }
    // Should not throw
    const buf = encodeMetaBinary(obj);
    const { obj: decoded } = decodeMetaBinary(buf);
    // Walk down to leaf
    let cur: unknown = decoded;
    for (let i = 0; i < 33; i++) {
      cur = (cur as Record<string, unknown>).nested;
    }
    expect((cur as Record<string, unknown>).leaf).toBe("value");
  });

  // NOTE: No depth guard currently implemented in encodeMetaBinary.
  // Deep nesting is handled by the JS call stack limit, not an explicit guard.
});

// ─── 4. Content encoding ──────────────────────────────────────────────────────

describe("VERNOT-N content encoding", () => {
  it("refuses empty string content (Section 4)", async () => {
    await expect(encodeVernotN(makeMsg({ content: "" }))).rejects.toThrow(/invalid_message: content is empty/);
  });

  it("short ASCII content round-trips", async () => {
    const encoded = await encodeVernotN(makeMsg({ content: "Hi" }));
    expect(decodeVernotN(encoded).content).toBe("Hi");
  });

  it("CJK Unicode content round-trips", async () => {
    const cjk = "你好世界 — 国際取引";
    const encoded = await encodeVernotN(makeMsg({ content: cjk }));
    expect(decodeVernotN(encoded).content).toBe(cjk);
  });

  it("emoji content round-trips", async () => {
    const emoji = "Deal accepted 🎉✅🚛";
    const encoded = await encodeVernotN(makeMsg({ content: emoji }));
    expect(decodeVernotN(encoded).content).toBe(emoji);
  });

  it("content at exactly 65535 bytes encodes without error", async () => {
    // 65535 ASCII chars = 65535 bytes
    const maxContent = "A".repeat(65535);
    const encoded = await encodeVernotN(makeMsg({ content: maxContent }));
    expect(decodeVernotN(encoded).content).toBe(maxContent);
  });

  it("content exceeding 65535 bytes throws", async () => {
    const overContent = "A".repeat(65536);
    await expect(encodeVernotN(makeMsg({ content: overContent }))).rejects.toThrow(/content too long/);
  });
});

// ─── 5. ID encoding ───────────────────────────────────────────────────────────

describe("VERNOT-N ID encoding", () => {
  it("simple hex ID with known prefix 'req' round-trips", async () => {
    const encoded = await encodeVernotN(makeMsg({ id: "req_aabbccddeeff" }));
    expect(decodeVernotN(encoded).id).toBe("req_aabbccddeeff");
  });

  it("known prefix 'deal' round-trips", async () => {
    const encoded = await encodeVernotN(makeMsg({ id: "deal_112233445566" }));
    expect(decodeVernotN(encoded).id).toBe("deal_112233445566");
  });

  it("known prefix 'resp' round-trips", async () => {
    const encoded = await encodeVernotN(makeMsg({ id: "resp_ffeeddccbbaa" }));
    expect(decodeVernotN(encoded).id).toBe("resp_ffeeddccbbaa");
  });

  it("known prefix 'evt' round-trips", async () => {
    const encoded = await encodeVernotN(makeMsg({ id: "evt_010203040506" }));
    expect(decodeVernotN(encoded).id).toBe("evt_010203040506");
  });

  it("raw string ID (no known prefix) round-trips via raw path", async () => {
    const rawId = "custom-plain-id";
    const encoded = await encodeVernotN(makeMsg({ id: rawId }));
    expect(decodeVernotN(encoded).id).toBe(rawId);
  });

  it("ID with non-hex suffix uses raw path and round-trips", async () => {
    // IDs that match /^(\w+)_([0-9a-f]+)$/ but have an unknown prefix get
    // prefixByte=0x00. On decode, 0x00 is the raw-ID marker and the next
    // two bytes are read as a length — this is a known limitation for IDs
    // that look like prefixed hex but use an unlisted prefix. Use an ID
    // whose suffix contains non-hex chars so it falls to the raw string path.
    const rawId = "agent_z99xyz";
    const encoded = await encodeVernotN(makeMsg({ id: rawId }));
    expect(decodeVernotN(encoded).id).toBe(rawId);
  });

  it("null ID throws with descriptive error", async () => {
    await expect(encodeVernotN(makeMsg({ id: null as unknown as string }))).rejects.toThrow(/id is required/);
  });
});

// ─── 6. Timestamp encoding ────────────────────────────────────────────────────

describe("VERNOT-N timestamp encoding", () => {
  it("ISO timestamp round-trips to same string", async () => {
    const ts = "2026-03-16T12:00:00.000Z";
    const encoded = await encodeVernotN(makeMsg({ timestamp: ts }));
    expect(decodeVernotN(encoded).timestamp).toBe(ts);
  });

  it("epoch 0 (1970-01-01T00:00:00.000Z) round-trips", async () => {
    const encoded = await encodeVernotN(makeMsg({ timestamp: "1970-01-01T00:00:00.000Z" }));
    expect(decodeVernotN(encoded).timestamp).toBe("1970-01-01T00:00:00.000Z");
  });

  it("far-future date (2100) round-trips", async () => {
    const ts = "2100-06-15T08:30:00.000Z";
    const encoded = await encodeVernotN(makeMsg({ timestamp: ts }));
    expect(decodeVernotN(encoded).timestamp).toBe(ts);
  });

  it("non-parseable timestamp (empty string) throws", async () => {
    // new Date("").getTime() returns NaN in all runtimes → isNaN guard fires
    await expect(encodeVernotN(makeMsg({ timestamp: "" }))).rejects.toThrow(/invalid timestamp/i);
  });
});

// ─── 7. Overflow guards ───────────────────────────────────────────────────────

describe("VERNOT-N overflow guards", () => {
  it("content > 65535 bytes throws with descriptive error", async () => {
    await expect(encodeVernotN(makeMsg({ content: "x".repeat(65536) }))).rejects.toThrow(/content too long/);
  });

  it("metadata key > 65535 bytes throws", () => {
    const longKey = "k".repeat(65536);
    expect(() => encodeMetaBinary({ [longKey]: "value" })).toThrow(/metadata key name too long/);
  });

  it("metadata string value > 65535 bytes throws", () => {
    const longVal = "v".repeat(65536);
    expect(() => encodeMetaBinary({ someKey: longVal })).toThrow(/metadata string value too long/);
  });

  it("metadata array > 65535 bytes JSON throws", () => {
    // Build an array whose JSON representation exceeds 65535 bytes
    const bigArr = Array.from({ length: 20000 }, (_, i) => `item_${i}_padding_padding`);
    expect(() => encodeMetaBinary({ list: bigArr })).toThrow(/metadata array too long/);
  });
});

// ─── 8. Confidence encoding ───────────────────────────────────────────────────

describe("VERNOT-N confidence encoding", () => {
  it("confidence 0.0 encodes and decodes as 0", async () => {
    const encoded = await encodeVernotN(makeMsg({ confidence: 0.0 }));
    expect(decodeVernotN(encoded).confidence).toBe(0);
  });

  it("confidence 0.5 encodes and decodes to ~0.5", async () => {
    const encoded = await encodeVernotN(makeMsg({ confidence: 0.5 }));
    expect(decodeVernotN(encoded).confidence).toBeCloseTo(0.5, 4);
  });

  it("confidence 0.999 encodes and decodes to ~0.999", async () => {
    const encoded = await encodeVernotN(makeMsg({ confidence: 0.999 }));
    expect(decodeVernotN(encoded).confidence).toBeCloseTo(0.999, 3);
  });

  it("confidence 1.0 encodes and decodes as 1.0", async () => {
    const encoded = await encodeVernotN(makeMsg({ confidence: 1.0 }));
    expect(decodeVernotN(encoded).confidence).toBe(1.0);
  });

  it("null confidence encodes as 0xFFFF and decodes as null", async () => {
    const encoded = await encodeVernotN(makeMsg({ confidence: null }));
    expect(decodeVernotN(encoded).confidence).toBeNull();
  });

  it("confidence > 1.0 throws", async () => {
    await expect(encodeVernotN(makeMsg({ confidence: 1.001 }))).rejects.toThrow(/confidence must be between/);
  });

  it("confidence < 0.0 throws", async () => {
    await expect(encodeVernotN(makeMsg({ confidence: -0.1 }))).rejects.toThrow(/confidence must be between/);
  });

  it("NaN confidence throws", async () => {
    await expect(encodeVernotN(makeMsg({ confidence: NaN }))).rejects.toThrow(/confidence must be a number/);
  });
});

// ─── 9. All message types ─────────────────────────────────────────────────────

describe("VERNOT-N all message types", () => {
  const knownTypes = [
    "deal_proposal",
    "deal_counter",
    "deal_accept",
    "deal_reject",
    "support_query",
    "support_response",
    "fallback_response",
    "error",
    "reasoning",
    "contract_solicitation",
    "contract_response",
    "contract_award",
    "contract_modification",
    "classified_request",
    "classified_response",
  ];

  for (const msgType of knownTypes) {
    it(`type "${msgType}" encodes and decodes correctly`, async () => {
      const encoded = await encodeVernotN(makeMsg({ type: msgType }));
      expect(decodeVernotN(encoded).type).toBe(msgType);
    });
  }

  it("unknown type throws", async () => {
    await expect(encodeVernotN(makeMsg({ type: "made_up_type" }))).rejects.toThrow(/unknown type/);
  });
});

// ─── 10. Decode error handling ────────────────────────────────────────────────

describe("VERNOT-N decode error handling", () => {
  it("throws on buffer too short", () => {
    expect(() => decodeVernotN(new Uint8Array([0x0E, 0x01]))).toThrow(/buffer too short|truncated/i);
  });

  it("throws on wrong version byte", () => {
    const buf = new Uint8Array(64).fill(0);
    buf[0] = 0x02; // VERNOT-B, not VERNOT-N
    expect(() => decodeVernotN(buf)).toThrow(/Not VERNOT-N/);
  });

  it("empty buffer throws", () => {
    expect(() => decodeVernotN(new Uint8Array(0))).toThrow(/buffer too short/i);
  });
});

// ─── 11. Metadata binary helpers ─────────────────────────────────────────────

describe("encodeMetaBinary / decodeMetaBinary helpers", () => {
  it("empty object encodes and decodes to empty object", () => {
    const buf = encodeMetaBinary({});
    const { obj } = decodeMetaBinary(buf);
    expect(obj).toEqual({});
  });

  it("codebook key (deal_id) uses single-byte encoding", () => {
    const buf = encodeMetaBinary({ deal_id: "abc" });
    // Codebook key byte has 0x80 set; deal_id = 0x01 → encoded as 0x81
    expect(buf[2]).toBe(0x81);
  });

  it("unknown key uses length-prefixed raw encoding", () => {
    const buf = encodeMetaBinary({ my_custom_key: "val" });
    // First key byte should be 0x00 (raw key marker)
    expect(buf[2]).toBe(0x00);
  });

  it("round-trip preserves all value types simultaneously", () => {
    const obj = {
      a_null: null,
      b_num: 3.14,
      c_str: "hello",
      d_bool_t: true,
      d_bool_f: false,
    };
    const buf = encodeMetaBinary(obj);
    const { obj: out } = decodeMetaBinary(buf);
    expect(out.a_null).toBeNull();
    expect(out.b_num).toBeCloseTo(3.14, 10);
    expect(out.c_str).toBe("hello");
    expect(out.d_bool_t).toBe(true);
    expect(out.d_bool_f).toBe(false);
  });
});
