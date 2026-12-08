/**
 * VERNOT Validator Tests
 * Coverage target: src/vernot/validator.ts
 */

import { describe, it, expect } from "vitest";
import { validateVernot } from "../validator";

// ── Helpers ──

function validMsg(overrides: Record<string, unknown> = {}) {
  return {
    id: "msg_001",
    type: "deal_proposal",
    content: "Offering $2.10/mile for Dallas-Chicago lane",
    timestamp: "2026-03-16T12:00:00.000Z",
    signature: "a".repeat(64),
    ...overrides,
  };
}

// ── Valid messages ──

describe("validateVernot — valid messages", () => {
  it("accepts a valid deal_proposal with all required fields", () => {
    const result = validateVernot(validMsg());
    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.message.id).toBe("msg_001");
      expect(result.message.type).toBe("deal_proposal");
    }
  });

  it("accepts all valid message types", () => {
    const types = [
      "deal_proposal", "deal_counter", "deal_accept", "deal_reject",
      "support_query", "support_response", "fallback_response", "error", "reasoning",
    ];
    for (const t of types) {
      const result = validateVernot(validMsg({ type: t }));
      expect(result.valid).toBe(true);
    }
  });

  it("accepts optional confidence when present and valid", () => {
    const result = validateVernot(validMsg({ confidence: 0.85 }));
    expect(result.valid).toBe(true);
  });

  it("accepts confidence at boundaries (0.0 and 1.0)", () => {
    expect(validateVernot(validMsg({ confidence: 0.0 })).valid).toBe(true);
    expect(validateVernot(validMsg({ confidence: 1.0 })).valid).toBe(true);
  });

  it("accepts null confidence", () => {
    expect(validateVernot(validMsg({ confidence: null })).valid).toBe(true);
  });

  it("accepts undefined confidence (omitted)", () => {
    expect(validateVernot(validMsg({ confidence: undefined })).valid).toBe(true);
  });

  it("accepts valid metadata object", () => {
    const result = validateVernot(validMsg({ metadata: { deal_id: "d1" } }));
    expect(result.valid).toBe(true);
  });

  it("accepts valid attachments array", () => {
    const result = validateVernot(validMsg({
      attachments: [{
        ref_id: 1,
        mime_type: "application/pdf",
        filename: "contract.pdf",
        size_bytes: 1024,
        sha256: "abc123",
        storage_uri: "s3://bucket/file",
      }],
    }));
    expect(result.valid).toBe(true);
  });
});

// ── Invalid inputs ──

describe("validateVernot — invalid inputs", () => {
  it("rejects null input", () => {
    const result = validateVernot(null);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.errors).toContain("Input must be a JSON object");
  });

  it("rejects undefined input", () => {
    expect(validateVernot(undefined).valid).toBe(false);
  });

  it("rejects string input", () => {
    expect(validateVernot("hello").valid).toBe(false);
  });

  it("rejects number input", () => {
    expect(validateVernot(42).valid).toBe(false);
  });

  it("rejects empty object (missing all required fields)", () => {
    const result = validateVernot({});
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.errors.length).toBeGreaterThanOrEqual(4);
    }
  });
});

// ── Required field validation ──

describe("validateVernot — required fields", () => {
  it("rejects missing id", () => {
    const { id, ...rest } = validMsg();
    const result = validateVernot(rest);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.errors.some(e => e.includes("id"))).toBe(true);
  });

  it("rejects empty string id", () => {
    const result = validateVernot(validMsg({ id: "" }));
    expect(result.valid).toBe(false);
  });

  it("rejects non-string id", () => {
    const result = validateVernot(validMsg({ id: 123 }));
    expect(result.valid).toBe(false);
  });

  it("rejects invalid type", () => {
    const result = validateVernot(validMsg({ type: "not_a_valid_type" }));
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.errors.some(e => e.includes("type"))).toBe(true);
  });

  it("rejects missing content", () => {
    const { content, ...rest } = validMsg();
    const result = validateVernot(rest);
    expect(result.valid).toBe(false);
  });

  it("rejects whitespace-only content", () => {
    const result = validateVernot(validMsg({ content: "   " }));
    expect(result.valid).toBe(false);
  });

  it("rejects missing timestamp", () => {
    const { timestamp, ...rest } = validMsg();
    const result = validateVernot(rest);
    expect(result.valid).toBe(false);
  });

  it("rejects missing signature", () => {
    const { signature, ...rest } = validMsg();
    const result = validateVernot(rest);
    expect(result.valid).toBe(false);
  });
});

// ── Confidence validation ──

describe("validateVernot — confidence validation", () => {
  it("rejects confidence below 0", () => {
    const result = validateVernot(validMsg({ confidence: -0.1 }));
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.errors.some(e => e.includes("confidence"))).toBe(true);
  });

  it("rejects confidence above 1", () => {
    const result = validateVernot(validMsg({ confidence: 1.01 }));
    expect(result.valid).toBe(false);
  });

  it("rejects NaN confidence", () => {
    const result = validateVernot(validMsg({ confidence: NaN }));
    expect(result.valid).toBe(false);
  });

  it("rejects string confidence", () => {
    const result = validateVernot(validMsg({ confidence: "high" }));
    expect(result.valid).toBe(false);
  });
});

// ── Metadata validation ──

describe("validateVernot — metadata validation", () => {
  it("rejects array metadata", () => {
    const result = validateVernot(validMsg({ metadata: [1, 2, 3] }));
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.errors.some(e => e.includes("metadata"))).toBe(true);
  });

  it("rejects string metadata", () => {
    const result = validateVernot(validMsg({ metadata: "bad" }));
    expect(result.valid).toBe(false);
  });

  it("accepts undefined metadata (omitted)", () => {
    expect(validateVernot(validMsg()).valid).toBe(true);
  });
});

// ── Attachments validation ──

describe("validateVernot — attachments validation", () => {
  it("rejects non-array attachments", () => {
    const result = validateVernot(validMsg({ attachments: "not-array" }));
    expect(result.valid).toBe(false);
  });

  it("rejects attachment missing ref_id", () => {
    const result = validateVernot(validMsg({
      attachments: [{ mime_type: "a/b", filename: "f", size_bytes: 1, sha256: "h", storage_uri: "s" }],
    }));
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.errors.some(e => e.includes("ref_id"))).toBe(true);
  });

  it("rejects attachment that is not an object", () => {
    const result = validateVernot(validMsg({ attachments: [null] }));
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.errors.some(e => e.includes("must be an object"))).toBe(true);
  });

  it("rejects attachment missing all fields", () => {
    const result = validateVernot(validMsg({ attachments: [{}] }));
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.errors.some(e => e.includes("ref_id"))).toBe(true);
      expect(result.errors.some(e => e.includes("mime_type"))).toBe(true);
      expect(result.errors.some(e => e.includes("filename"))).toBe(true);
      expect(result.errors.some(e => e.includes("size_bytes"))).toBe(true);
      expect(result.errors.some(e => e.includes("sha256"))).toBe(true);
      expect(result.errors.some(e => e.includes("storage_uri"))).toBe(true);
    }
  });

  it("validates multiple attachments independently", () => {
    const result = validateVernot(validMsg({
      attachments: [
        { ref_id: 1, mime_type: "a/b", filename: "f", size_bytes: 1, sha256: "h", storage_uri: "s" },
        { ref_id: "bad" }, // invalid
      ],
    }));
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.errors.some(e => e.includes("attachments[1]"))).toBe(true);
    }
  });
});

// ── Return shape ──

describe("validateVernot — return shape", () => {
  it("valid result contains fully typed message", () => {
    const result = validateVernot(validMsg({ confidence: 0.5, metadata: { x: 1 } }));
    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.message.id).toBe("msg_001");
      expect(result.message.type).toBe("deal_proposal");
      expect(result.message.confidence).toBe(0.5);
      expect(result.message.metadata).toEqual({ x: 1 });
      expect(result.message.timestamp).toBeDefined();
      expect(result.message.signature).toBeDefined();
    }
  });

  it("invalid result contains errors array", () => {
    const result = validateVernot({});
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(Array.isArray(result.errors)).toBe(true);
      expect(result.errors.length).toBeGreaterThan(0);
    }
  });
});
