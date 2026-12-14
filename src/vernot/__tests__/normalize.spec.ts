import { describe, it, expect } from "vitest";
import V from "../../../test-vectors/vernot-norm.json";
import { commitPayload, encodeNorm, checkNorm, parseNorm, normalizePayload, argumentsHash, NORM_META_KEY } from "../normalize";

const openaiRaw = JSON.stringify({ id: "chatcmpl-1", model: "gpt-x", choices: [{ finish_reason: "tool_calls", message: { content: "SECRET TEXT", tool_calls: [{ id: "c1", type: "function", function: { name: "quote", arguments: "{\"to\":\"DAL\",\"from\":\"CHI\"}" } }] } }], usage: { prompt_tokens: 12, completion_tokens: 5 } });
const anthropicRaw = JSON.stringify({ id: "msg_1", model: "claude-opus-5-5", stop_reason: "tool_use", content: [{ type: "text", text: "SECRET TEXT" }, { type: "tool_use", id: "tu1", name: "quote", input: { from: "CHI", to: "DAL" } }], usage: { input_tokens: 12, output_tokens: 5 } });
const geminiRaw = JSON.stringify({ responseId: "r1", modelVersion: "gemini-x", candidates: [{ finishReason: "STOP", content: { parts: [{ functionCall: { name: "quote", args: { to: "DAL", from: "CHI" } } }] } }], usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 5 } });
const mcpRaw = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "quote", arguments: { from: "CHI", to: "DAL" } } });

describe("provider normalization and dual hash", () => {
  it("maps four providers onto one record, with the same argument hash for the same arguments", () => {
    const rs = [commitPayload("openai", openaiRaw), commitPayload("anthropic", anthropicRaw), commitPayload("google", geminiRaw), commitPayload("mcp", mcpRaw)];
    const h = argumentsHash({ from: "CHI", to: "DAL" });
    for (const r of rs) expect(r.record.tool_calls![0]).toMatchObject({ name: "quote", arguments_sha256: h });
    expect(rs[0].record).toMatchObject({ model: "gpt-x", finish_reasons: ["tool_calls"], input_tokens: 12, output_tokens: 5, response_id: "chatcmpl-1" });
    expect(rs[1].record).toMatchObject({ model: "claude-opus-5-5", finish_reasons: ["tool_use"], input_tokens: 12 });
    expect(rs[2].record).toMatchObject({ model: "gemini-x", finish_reasons: ["STOP"], output_tokens: 5 });
    expect(rs[3].record.operation).toBe("execute_tool");
  });

  it("never carries message text", () => {
    for (const [p, raw] of [["openai", openaiRaw], ["anthropic", anthropicRaw]] as const) expect(encodeNorm(commitPayload(p, raw))).not.toContain("SECRET");
  });

  it("commits to the exact bytes: whitespace changes raw_sha256 but not the record", () => {
    const a = commitPayload("anthropic", anthropicRaw), b = commitPayload("anthropic", JSON.stringify(JSON.parse(anthropicRaw), null, 2));
    expect(a.raw_sha256).not.toBe(b.raw_sha256);
    expect(a.norm_sha256).toBe(b.norm_sha256);
  });

  it("round trips through metadata and checks against the raw payload", () => {
    const c = commitPayload("openai", openaiRaw, { traceId: "4bf92f3577b34da6a3ce929d0e0e4736" });
    const msg = { metadata: { [NORM_META_KEY]: encodeNorm(c) } };
    expect(parseNorm(encodeNorm(c))).toEqual(c);
    expect(checkNorm(msg, { raw: openaiRaw })).toMatchObject({ ok: true });
    expect(checkNorm(msg, { raw: openaiRaw.replace("12", "13") })).toMatchObject({ ok: false, reason: "norm_mismatch" });
  });

  it("rejects a tampered record, extra members and a missing required record", () => {
    const text = encodeNorm(commitPayload("openai", openaiRaw));
    expect(parseNorm(text.replace("gpt-x", "gpt-y"))).toBeNull();
    expect(parseNorm(JSON.stringify({ ...JSON.parse(text), x: 1 }))).toBeNull();
    expect(checkNorm({ metadata: {} }, { required: true })).toMatchObject({ reason: "norm_required" });
    expect(checkNorm({ metadata: {} })).toEqual({ ok: true, none: true });
    expect(checkNorm({ metadata: { [NORM_META_KEY]: "nope" } })).toMatchObject({ reason: "norm_invalid" });
  });

  it("refuses non-objects, bad JSON and bad trace ids", () => {
    expect(() => normalizePayload("openai", [])).toThrow();
    expect(() => commitPayload("openai", "not json")).toThrow();
    expect(() => normalizePayload("openai", {}, { traceId: "0".repeat(32) })).toThrow();
  });
});

describe("vernot.norm test vectors (spec 12.11)", () => {
  for (const v of V.vectors) {
    it(`reproduces: ${v.name}`, () => {
      const c = commitPayload(v.provider as "openai", v.raw, v.trace_id ? { traceId: v.trace_id } : {});
      expect(c.raw_sha256).toBe(v.raw_sha256);
      expect(c.norm_sha256).toBe(v.norm_sha256);
      expect(encodeNorm(c)).toBe(v.metadata);
      expect(checkNorm({ metadata: { [NORM_META_KEY]: v.metadata } }, { raw: v.raw })).toMatchObject({ ok: true });
    });
  }
  for (const v of V.invalid) it(`rejects: ${v.name}`, () => {
    expect(checkNorm({ metadata: { [NORM_META_KEY]: v.metadata } })).toMatchObject({ ok: false, reason: "norm_invalid" });
  });
});
