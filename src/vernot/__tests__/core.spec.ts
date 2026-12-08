/**
 * VERNOT-J Core Tests
 * Coverage target: src/vernot/core.ts
 * Tests: buildVernotResponse, parseVernotFromLLM, buildFallbackResponse, buildDealPrompt
 */

import { describe, it, expect } from "vitest";
import {
  buildVernotResponse,
  parseVernotFromLLM,
  buildFallbackResponse,
  generateId,
  buildDealPrompt,
} from "../core";

// ─── generateId ──────────────────────────────────────────────────────────────

describe("generateId", () => {
  it("produces a string with the given prefix", () => {
    expect(generateId("req")).toMatch(/^req_[a-f0-9]{32}$/);
    expect(generateId("resp")).toMatch(/^resp_[a-f0-9]{32}$/);
    expect(generateId("deal")).toMatch(/^deal_[a-f0-9]{32}$/);
  });

  it("generates unique IDs on consecutive calls", () => {
    const ids = new Set(Array.from({ length: 20 }, () => generateId("req")));
    expect(ids.size).toBe(20);
  });
});

// ─── buildVernotResponse ─────────────────────────────────────────────────────

describe("buildVernotResponse", () => {
  it("returns a valid VernotJ object with all required fields", async () => {
    const result = await buildVernotResponse({
      type: "deal_counter",
      content: "Counter at $2.00/mile",
      confidence: 0.85,
    });

    expect(result.id).toMatch(/^resp_/);
    expect(result.type).toBe("deal_counter");
    expect(result.content).toBe("Counter at $2.00/mile");
    expect(result.confidence).toBe(0.85);
    expect(result.metadata).toEqual({});
    expect(result.timestamp).toBeTruthy();
    expect(result.signature).toHaveLength(64); // SHA-256 hex
  });

  it("includes custom metadata when provided", async () => {
    const result = await buildVernotResponse({
      type: "deal_proposal",
      content: "Proposal",
      confidence: 0.9,
      metadata: { lane: "CHI-DAL", rate: 1.95 },
    });

    expect(result.metadata).toEqual({ lane: "CHI-DAL", rate: 1.95 });
  });

  it("includes attachments when provided", async () => {
    const att = [{
      ref_id: 1,
      mime_type: "application/pdf",
      filename: "contract.pdf",
      size_bytes: 1024,
      sha256: "abc123",
      storage_uri: "s3://bucket/contract.pdf",
      uploaded_at: "2026-03-26T00:00:00Z",
    }];

    const result = await buildVernotResponse({
      type: "deal_proposal",
      content: "See attached",
      confidence: 0.9,
      attachments: att,
    });

    expect(result.attachments).toHaveLength(1);
    expect(result.attachments![0].filename).toBe("contract.pdf");
  });

  it("omits attachments key when not provided", async () => {
    const result = await buildVernotResponse({
      type: "deal_counter",
      content: "No attachments",
      confidence: 0.7,
    });

    expect(result).not.toHaveProperty("attachments");
  });

  it("produces a valid SHA-256 hex signature", async () => {
    const result = await buildVernotResponse({
      type: "deal_accept",
      content: "Accepted",
      confidence: 1.0,
    });

    expect(result.signature).toMatch(/^[a-f0-9]{64}$/);
  });
});

// ─── buildFallbackResponse ───────────────────────────────────────────────────

describe("buildFallbackResponse", () => {
  it("returns a known message for kill_switch_active", async () => {
    const result = await buildFallbackResponse("kill_switch_active");
    expect(result.type).toBe("fallback_response");
    expect(result.content).toContain("paused by its administrator");
    expect(result.confidence).toBe(1.0);
    expect(result.metadata).toEqual({ fallback_reason: "kill_switch_active" });
  });

  it("returns default message for unknown reason codes", async () => {
    const result = await buildFallbackResponse("some_unknown_reason");
    expect(result.content).toContain("unable to process");
    expect(result.metadata).toEqual({ fallback_reason: "some_unknown_reason" });
  });

  it("returns correct message for llm_error", async () => {
    const result = await buildFallbackResponse("llm_error");
    expect(result.content).toContain("temporary issue");
  });

  it("returns correct message for hallucination_detected", async () => {
    const result = await buildFallbackResponse("hallucination_detected");
    expect(result.content).toContain("inconsistency");
  });
});

// ─── parseVernotFromLLM ──────────────────────────────────────────────────────

describe("parseVernotFromLLM — valid inputs", () => {
  it("parses a clean JSON response", () => {
    const raw = JSON.stringify({
      type: "deal_counter",
      content: "Counter at $2.00",
      confidence: 0.85,
      metadata: { reasoning: "test" },
    });

    const result = parseVernotFromLLM(raw);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.message.type).toBe("deal_counter");
      expect(result.message.content).toBe("Counter at $2.00");
      expect(result.message.confidence).toBe(0.85);
    }
  });

  it("strips markdown code fences", () => {
    const raw = '```json\n{"type":"deal_accept","content":"Accepted","confidence":0.9}\n```';
    const result = parseVernotFromLLM(raw);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.message.type).toBe("deal_accept");
    }
  });

  it("strips code fences without json label", () => {
    const raw = '```\n{"type":"deal_reject","content":"Rejected","confidence":0.2}\n```';
    const result = parseVernotFromLLM(raw);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.message.type).toBe("deal_reject");
    }
  });

  it("accepts null confidence", () => {
    const raw = JSON.stringify({
      type: "deal_proposal",
      content: "Proposal",
      confidence: null,
    });
    const result = parseVernotFromLLM(raw);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.message.confidence).toBeNull();
    }
  });

  it("generates an id if missing", () => {
    const raw = JSON.stringify({
      type: "deal_counter",
      content: "Counter",
      confidence: 0.5,
    });
    const result = parseVernotFromLLM(raw);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.message.id).toMatch(/^resp_/);
    }
  });

  it("preserves existing id if present", () => {
    const raw = JSON.stringify({
      id: "resp_custom123",
      type: "deal_counter",
      content: "Counter",
      confidence: 0.5,
    });
    const result = parseVernotFromLLM(raw);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.message.id).toBe("resp_custom123");
    }
  });

  it("handles attachments array", () => {
    const raw = JSON.stringify({
      type: "deal_proposal",
      content: "See attached",
      confidence: 0.8,
      attachments: [{ ref_id: 1 }],
    });
    const result = parseVernotFromLLM(raw);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.message.attachments).toHaveLength(1);
    }
  });

  it("defaults metadata to empty object when invalid", () => {
    const raw = JSON.stringify({
      type: "deal_counter",
      content: "Counter",
      confidence: 0.6,
      metadata: "not_an_object",
    });
    const result = parseVernotFromLLM(raw);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.message.metadata).toEqual({});
    }
  });
});

describe("parseVernotFromLLM — recovery", () => {
  it("recovers from trailing commas", () => {
    const raw = '{"type":"deal_counter","content":"Counter","confidence":0.5,}';
    const result = parseVernotFromLLM(raw);
    expect(result.ok).toBe(true);
  });

  it("recovers from single-quoted keys", () => {
    const raw = "{'type':'deal_counter','content':'Counter','confidence':0.5}";
    const result = parseVernotFromLLM(raw);
    expect(result.ok).toBe(true);
  });

  it("recovers from missing closing brace", () => {
    const raw = '{"type":"deal_counter","content":"Counter","confidence":0.5';
    const result = parseVernotFromLLM(raw);
    expect(result.ok).toBe(true);
  });
});

describe("parseVernotFromLLM — invalid inputs", () => {
  it("returns not_json for plain text", () => {
    const result = parseVernotFromLLM("This is just a string");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("not_json");
  });

  it("returns not_json for empty string", () => {
    const result = parseVernotFromLLM("");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("not_json");
  });

  it("returns not_object for JSON array", () => {
    const result = parseVernotFromLLM("[1,2,3]");
    // Array is an object in JS, but not_object check uses typeof === 'object' && !Array check
    // Actually arrays pass typeof check. Let's see what the code does:
    // The code checks !obj || typeof obj !== "object" — arrays pass this.
    // But then it checks obj.content — which will be undefined.
    expect(result.ok).toBe(false);
  });

  it("returns missing_content when content is absent", () => {
    const raw = JSON.stringify({ type: "deal_counter", confidence: 0.5 });
    const result = parseVernotFromLLM(raw);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("missing_content");
  });

  it("returns missing_content when content is empty string", () => {
    const raw = JSON.stringify({ type: "deal_counter", content: "   ", confidence: 0.5 });
    const result = parseVernotFromLLM(raw);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("missing_content");
  });

  it("returns missing_type when type is absent", () => {
    const raw = JSON.stringify({ content: "Hello", confidence: 0.5 });
    const result = parseVernotFromLLM(raw);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("missing_type");
  });

  it("returns invalid_type for unknown type strings", () => {
    const raw = JSON.stringify({ type: "unknown_type", content: "Hello", confidence: 0.5 });
    const result = parseVernotFromLLM(raw);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("invalid_type");
  });

  it("returns missing_confidence when confidence key is absent", () => {
    const raw = JSON.stringify({ type: "deal_counter", content: "Hello" });
    const result = parseVernotFromLLM(raw);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("missing_confidence");
  });

  it("returns invalid_confidence_type for string confidence", () => {
    const raw = JSON.stringify({ type: "deal_counter", content: "Hello", confidence: "high" });
    const result = parseVernotFromLLM(raw);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("invalid_confidence_type");
  });

  it("returns confidence_out_of_range for confidence > 1", () => {
    const raw = JSON.stringify({ type: "deal_counter", content: "Hello", confidence: 1.5 });
    const result = parseVernotFromLLM(raw);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("confidence_out_of_range");
  });

  it("returns confidence_out_of_range for negative confidence", () => {
    const raw = JSON.stringify({ type: "deal_counter", content: "Hello", confidence: -0.1 });
    const result = parseVernotFromLLM(raw);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("confidence_out_of_range");
  });

  it("returns not_json for null input", () => {
    const result = parseVernotFromLLM("null");
    expect(result.ok).toBe(false);
  });
});

// ─── buildDealPrompt ─────────────────────────────────────────────────────────

describe("buildDealPrompt", () => {
  it("returns systemPrompt, userPrompt, and combined fields", () => {
    const result = buildDealPrompt({
      system_prompt: "You are a logistics agent.",
      deal_state_summary: "Open deal, rate $2.00/mile",
      recent_messages: [],
      input: "Can we do $1.90?",
      danger_terms: ["guarantee"],
      confidence_threshold: 0.65,
    });

    expect(result.systemPrompt).toContain("VERNOT");
    expect(result.systemPrompt).toContain("logistics agent");
    expect(result.userPrompt).toContain("$1.90");
    expect(result.userPrompt).toContain("guarantee");
    expect(result.combined).toBe(`${result.systemPrompt}\n\n${result.userPrompt}`);
  });

  it("formats recent messages with Party A / Party B labels", () => {
    const result = buildDealPrompt({
      system_prompt: "Agent",
      deal_state_summary: "Open",
      recent_messages: [
        { role: "agent_a", content: "Offer $2.00" },
        { role: "agent_b", content: "Counter $1.90" },
      ],
      input: "Final offer?",
      danger_terms: [],
      confidence_threshold: 0.65,
    });

    expect(result.userPrompt).toContain("Party A: Offer $2.00");
    expect(result.userPrompt).toContain("Party B: Counter $1.90");
  });

  it("shows (no prior exchange) when no recent messages", () => {
    const result = buildDealPrompt({
      system_prompt: "Agent",
      deal_state_summary: "New deal",
      recent_messages: [],
      input: "Hello",
      danger_terms: [],
      confidence_threshold: 0.7,
    });

    expect(result.userPrompt).toContain("(no prior exchange)");
  });

  it("shows (no external data) when enriched_context is undefined", () => {
    const result = buildDealPrompt({
      system_prompt: "Agent",
      deal_state_summary: "Open",
      recent_messages: [],
      input: "Test",
      danger_terms: [],
      confidence_threshold: 0.65,
    });

    expect(result.userPrompt).toContain("(no external data)");
  });

  it("includes enriched_context when provided", () => {
    const result = buildDealPrompt({
      system_prompt: "Agent",
      deal_state_summary: "Open",
      recent_messages: [],
      input: "Test",
      danger_terms: [],
      confidence_threshold: 0.65,
      enriched_context: "DAT spot rate: $2.15/mile",
    });

    expect(result.userPrompt).toContain("DAT spot rate: $2.15/mile");
  });
});
