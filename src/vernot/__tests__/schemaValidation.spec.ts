/**
 * VERNOT-J Schema Validation Tests
 * Verifies the validator enforces the VernotJ contract correctly.
 * Coverage: validator.ts, core.ts (VernotJ interface)
 */

import { describe, it, expect } from "vitest";
import { validateVernot } from "../validator";
import { signMessage, generateId } from "../core";
import type { VernotJ } from "../core";

// ── Helpers ──────────────────────────────────────────────────────────────────

const SIG_64 = "ab".repeat(32);

async function makeValid(overrides: Partial<VernotJ> = {}): Promise<VernotJ> {
  const id = overrides.id ?? generateId("resp");
  const type = overrides.type ?? "deal_counter";
  const content = overrides.content ?? "Counter at $1.95/mile";
  const timestamp = overrides.timestamp ?? "2026-03-16T12:00:00.000Z";
  const signature = overrides.signature ?? await signMessage(id, type, content, timestamp);

  return {
    id,
    type,
    content,
    confidence: overrides.confidence !== undefined ? overrides.confidence : 0.85,
    metadata: overrides.metadata ?? { deal_id: "deal_001" },
    timestamp,
    signature,
    ...(overrides.attachments ? { attachments: overrides.attachments } : {}),
  };
}

// ── 1. Twenty valid messages with varied fields ─────────────────────────────

describe("schemaValidation — 20 valid messages validate successfully", () => {
  const validBuilders: Array<{ name: string; build: () => Promise<VernotJ> }> = [
    { name: "deal_proposal 0.95", build: () => makeValid({ type: "deal_proposal", confidence: 0.95 }) },
    { name: "deal_counter 0.85", build: () => makeValid({ type: "deal_counter", confidence: 0.85 }) },
    { name: "deal_accept 1.0", build: () => makeValid({ type: "deal_accept", confidence: 1.0 }) },
    { name: "deal_reject 0.0", build: () => makeValid({ type: "deal_reject", confidence: 0.0 }) },
    { name: "support_query null conf", build: () => makeValid({ type: "support_query", confidence: null }) },
    { name: "support_response 0.77", build: () => makeValid({ type: "support_response", confidence: 0.77 }) },
    { name: "fallback_response 0.60", build: () => makeValid({ type: "fallback_response", confidence: 0.60 }) },
    { name: "error null conf", build: () => makeValid({ type: "error", confidence: null }) },
    { name: "reasoning 0.88", build: () => makeValid({ type: "reasoning", confidence: 0.88 }) },
    { name: "empty metadata", build: () => makeValid({ metadata: {} }) },
    { name: "rich metadata", build: () => makeValid({ metadata: { deal_id: "d1", lane: "CHI-DAL", rate: 1.95 } }) },
    { name: "long content", build: () => makeValid({ content: "A".repeat(5000) }) },
    { name: "Unicode content", build: () => makeValid({ content: "合同金额：1.95美元" }) },
    { name: "confidence 0.5", build: () => makeValid({ confidence: 0.5 }) },
    { name: "confidence 0.001", build: () => makeValid({ confidence: 0.001 }) },
    { name: "confidence 0.999", build: () => makeValid({ confidence: 0.999 }) },
    { name: "minimal fields", build: () => makeValid({ metadata: {}, content: "x" }) },
    { name: "future timestamp", build: () => makeValid({ timestamp: "2030-01-01T00:00:00.000Z" }) },
    { name: "nested metadata", build: () => makeValid({ metadata: { terms: { rate: 2.0 } } }) },
    { name: "deal_proposal with reasoning", build: () => makeValid({ type: "deal_proposal", metadata: { reasoning: "Strategic move" } }) },
  ];

  for (const { name, build } of validBuilders) {
    it(`validates: ${name}`, async () => {
      const msg = await build();
      const result = validateVernot(msg);
      expect(result.valid, `Expected valid for "${name}", got errors: ${!result.valid ? (result as any).errors?.join(", ") : ""}`).toBe(true);
    });
  }
});

// ── 2. Missing required fields ──────────────────────────────────────────────

describe("schemaValidation — missing required fields fail validation", () => {
  it("fails when id is missing", async () => {
    const msg = await makeValid();
    delete (msg as any).id;
    const result = validateVernot(msg);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.errors.some(e => e.includes("id"))).toBe(true);
  });

  it("fails when type is missing", async () => {
    const msg = await makeValid();
    delete (msg as any).type;
    const result = validateVernot(msg);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.errors.some(e => e.includes("type"))).toBe(true);
  });

  it("fails when content is missing", async () => {
    const msg = await makeValid();
    delete (msg as any).content;
    const result = validateVernot(msg);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.errors.some(e => e.includes("content"))).toBe(true);
  });

  it("fails when timestamp is missing", async () => {
    const msg = await makeValid();
    delete (msg as any).timestamp;
    const result = validateVernot(msg);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.errors.some(e => e.includes("timestamp"))).toBe(true);
  });

  it("fails when signature is missing", async () => {
    const msg = await makeValid();
    delete (msg as any).signature;
    const result = validateVernot(msg);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.errors.some(e => e.includes("signature"))).toBe(true);
  });

  it("fails when content is empty string", async () => {
    const msg = await makeValid({ content: "" });
    const result = validateVernot(msg);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.errors.some(e => e.includes("content"))).toBe(true);
  });

  it("fails when content is whitespace-only", async () => {
    const msg = await makeValid({ content: "   " });
    const result = validateVernot(msg);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.errors.some(e => e.includes("content"))).toBe(true);
  });

  it("fails when id is empty string", async () => {
    const msg = await makeValid({ id: "" });
    const result = validateVernot(msg);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.errors.some(e => e.includes("id"))).toBe(true);
  });
});

// ── 3. Extra fields are allowed (forward compatibility) ─────────────────────

describe("schemaValidation — extra fields are allowed (forward compatibility)", () => {
  it("extra top-level fields do not cause validation failure", async () => {
    const msg = await makeValid();
    (msg as any).future_field = "some_value";
    (msg as any).version = "3.0";
    const result = validateVernot(msg);
    expect(result.valid).toBe(true);
  });

  it("extra metadata keys do not cause validation failure", async () => {
    const msg = await makeValid({
      metadata: { custom_key: "custom_value", another: 42 },
    });
    const result = validateVernot(msg);
    expect(result.valid).toBe(true);
  });

  it("attachments field is accepted when valid", async () => {
    const msg = await makeValid({
      attachments: [{
        ref_id: 1,
        mime_type: "application/pdf",
        filename: "doc.pdf",
        size_bytes: 1024,
        sha256: "cd".repeat(32),
        storage_uri: "https://storage.example.com/doc.pdf",
        uploaded_at: "2026-03-16T12:00:00.000Z",
      }],
    });
    const result = validateVernot(msg);
    expect(result.valid).toBe(true);
  });
});

// ── 4. Invalid types are rejected ───────────────────────────────────────────

describe("schemaValidation — invalid types are rejected", () => {
  const invalidTypes = [
    "unknown_type",
    "DEAL_PROPOSAL",  // case sensitive
    "deal-proposal",  // wrong separator
    "",
    "message",
    "chat",
    "negotiation",
    "proposal",
  ];

  for (const type of invalidTypes) {
    it(`rejects type "${type}"`, async () => {
      const msg = await makeValid();
      (msg as any).type = type;
      const result = validateVernot(msg);
      expect(result.valid).toBe(false);
      if (!result.valid) expect(result.errors.some(e => e.includes("type"))).toBe(true);
    });
  }
});

// ── 5. Confidence range (0-1, null allowed) ─────────────────────────────────

describe("schemaValidation — confidence range enforcement", () => {
  it("accepts confidence 0.0", async () => {
    const msg = await makeValid({ confidence: 0.0 });
    const result = validateVernot(msg);
    expect(result.valid).toBe(true);
  });

  it("accepts confidence 1.0", async () => {
    const msg = await makeValid({ confidence: 1.0 });
    const result = validateVernot(msg);
    expect(result.valid).toBe(true);
  });

  it("accepts confidence 0.5", async () => {
    const msg = await makeValid({ confidence: 0.5 });
    const result = validateVernot(msg);
    expect(result.valid).toBe(true);
  });

  it("accepts null confidence", async () => {
    const msg = await makeValid({ confidence: null });
    const result = validateVernot(msg);
    expect(result.valid).toBe(true);
  });

  it("accepts undefined confidence (treated as optional)", async () => {
    const msg = await makeValid();
    delete (msg as any).confidence;
    const result = validateVernot(msg);
    // Validator treats undefined confidence as optional (no error)
    expect(result.valid).toBe(true);
  });

  it("rejects confidence > 1.0", async () => {
    const msg = await makeValid({ confidence: 1.5 });
    const result = validateVernot(msg);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.errors.some(e => e.includes("confidence"))).toBe(true);
  });

  it("rejects confidence < 0.0", async () => {
    const msg = await makeValid({ confidence: -0.1 });
    const result = validateVernot(msg);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.errors.some(e => e.includes("confidence"))).toBe(true);
  });

  it("rejects confidence = NaN", async () => {
    const msg = await makeValid({ confidence: NaN });
    const result = validateVernot(msg);
    expect(result.valid).toBe(false);
  });

  it("rejects confidence as string", async () => {
    const msg = await makeValid();
    (msg as any).confidence = "0.5";
    const result = validateVernot(msg);
    expect(result.valid).toBe(false);
  });
});

// ── 6. Empty metadata vs populated metadata ─────────────────────────────────

describe("schemaValidation — empty metadata vs populated metadata", () => {
  it("accepts empty metadata object {}", async () => {
    const msg = await makeValid({ metadata: {} });
    const result = validateVernot(msg);
    expect(result.valid).toBe(true);
  });

  it("accepts populated metadata", async () => {
    const msg = await makeValid({ metadata: { deal_id: "d1", rate: 1.95 } });
    const result = validateVernot(msg);
    expect(result.valid).toBe(true);
  });

  it("accepts undefined metadata (optional)", async () => {
    const msg = await makeValid();
    delete (msg as any).metadata;
    const result = validateVernot(msg);
    expect(result.valid).toBe(true);
  });

  it("rejects metadata as array", async () => {
    const msg = await makeValid();
    (msg as any).metadata = ["not", "an", "object"];
    const result = validateVernot(msg);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.errors.some(e => e.includes("metadata"))).toBe(true);
  });

  it("rejects metadata as string", async () => {
    const msg = await makeValid();
    (msg as any).metadata = "not an object";
    const result = validateVernot(msg);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.errors.some(e => e.includes("metadata"))).toBe(true);
  });

  it("rejects metadata as number", async () => {
    const msg = await makeValid();
    (msg as any).metadata = 42;
    const result = validateVernot(msg);
    expect(result.valid).toBe(false);
  });
});

// ── 7. Input type guards ────────────────────────────────────────────────────

describe("schemaValidation — input type guards", () => {
  it("rejects null input", () => {
    const result = validateVernot(null);
    expect(result.valid).toBe(false);
  });

  it("rejects undefined input", () => {
    const result = validateVernot(undefined);
    expect(result.valid).toBe(false);
  });

  it("rejects string input", () => {
    const result = validateVernot("not an object");
    expect(result.valid).toBe(false);
  });

  it("rejects number input", () => {
    const result = validateVernot(42);
    expect(result.valid).toBe(false);
  });

  it("rejects array input", () => {
    const result = validateVernot([1, 2, 3]);
    expect(result.valid).toBe(false);
  });
});

// ── 8. Validated message shape ──────────────────────────────────────────────

describe("schemaValidation — valid result returns VernotJ shape", () => {
  it("returns all required fields on valid input", async () => {
    const msg = await makeValid({
      type: "deal_proposal",
      confidence: 0.9,
      content: "Test content",
      metadata: { key: "val" },
    });
    const result = validateVernot(msg);
    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.message.id).toBe(msg.id);
      expect(result.message.type).toBe("deal_proposal");
      expect(result.message.content).toBe("Test content");
      expect(result.message.confidence).toBe(0.9);
      expect(result.message.metadata).toEqual({ key: "val" });
      expect(result.message.timestamp).toBe(msg.timestamp);
      expect(result.message.signature).toBe(msg.signature);
    }
  });

  it("null confidence is preserved in validated message", async () => {
    const msg = await makeValid({ confidence: null });
    const result = validateVernot(msg);
    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.message.confidence).toBeNull();
    }
  });
});

// ── 9. Attachment validation ────────────────────────────────────────────────

describe("schemaValidation — attachment validation", () => {
  it("rejects attachments that are not an array", async () => {
    const msg = await makeValid();
    (msg as any).attachments = "not an array";
    const result = validateVernot(msg);
    expect(result.valid).toBe(false);
  });

  it("rejects attachments with missing ref_id", async () => {
    const msg = await makeValid({
      attachments: [{
        mime_type: "application/pdf",
        filename: "doc.pdf",
        size_bytes: 1024,
        sha256: "cd".repeat(32),
        storage_uri: "https://storage.example.com/doc.pdf",
        uploaded_at: "2026-03-16T12:00:00.000Z",
      } as any],
    });
    const result = validateVernot(msg);
    expect(result.valid).toBe(false);
  });

  it("accepts valid attachments array", async () => {
    const msg = await makeValid({
      attachments: [{
        ref_id: 1,
        mime_type: "application/pdf",
        filename: "contract.pdf",
        size_bytes: 2048,
        sha256: "ef".repeat(32),
        storage_uri: "https://storage.example.com/contract.pdf",
        uploaded_at: "2026-03-16T12:00:00.000Z",
      }],
    });
    const result = validateVernot(msg);
    expect(result.valid).toBe(true);
  });

  it("accepts empty attachments array", async () => {
    const msg = await makeValid({ attachments: [] });
    const result = validateVernot(msg);
    expect(result.valid).toBe(true);
  });
});
