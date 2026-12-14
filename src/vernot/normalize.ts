/**
 * Provider normalization with a dual-hash commitment (draft; not in the spec yet).
 *
 * An agent talks to OpenAI, Anthropic, Gemini and MCP tools, each with its own payload shape. This
 * module reads one such payload locally and builds a small canonical record from it (model, response
 * id, finish reasons, token usage, tool calls). Field names follow the OpenTelemetry GenAI
 * attribute names, which are still experimental upstream, so the record is versioned (`vernot_norm`).
 *
 * The record carries no message text. Tool arguments appear only as SHA-256 hashes. The signed
 * message gets two commitments in `vernot.norm` metadata: `raw_sha256` (the exact bytes the provider
 * sent) and `norm_sha256` (the JCS of the normalized record). Anyone holding the raw payload can run
 * the same function and compare, so the normalized view is checkable against the original bytes.
 * Like `vernot.model` (spec 12.9), it is a claim by the signer that the signature binds to the message.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { jcs } from "./jcs";
import { bytesToHex } from "./codebook";
import type { VernotJ } from "./core";

export const NORM_META_KEY = "vernot.norm";
export type NormProvider = "openai" | "anthropic" | "google" | "mcp";

export interface NormToolCall {
  id?: string;
  name: string;
  /** SHA-256 (hex) of the arguments: JCS text of the parsed JSON, or the UTF-8 string when it is not JSON. */
  arguments_sha256: string;
}

export interface NormalizedRecord {
  vernot_norm: 1;
  /** Attribute names follow OTel GenAI (experimental upstream). */
  schema: "otel-genai";
  provider: NormProvider;
  operation: "chat" | "execute_tool";
  response_id?: string;
  model?: string;
  finish_reasons?: string[];
  input_tokens?: number;
  output_tokens?: number;
  tool_calls?: NormToolCall[];
  /** W3C trace id (32 hex), when the caller passes one. Providers do not send it. */
  trace_id?: string;
  is_error?: boolean;
}

export interface NormalizeOptions { traceId?: string }

const te = new TextEncoder();
const hex = (b: Uint8Array) => bytesToHex(sha256(b));
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const str = (x: unknown) => (typeof x === "string" && x.length > 0 ? x : undefined);
const count = (x: unknown) => (typeof x === "number" && Number.isSafeInteger(x) && x >= 0 ? x : undefined);

/** Hash of tool arguments: a JSON object/array by its JCS text, a string by its UTF-8 bytes (parsed first when it is JSON). */
export function argumentsHash(args: unknown): string {
  if (typeof args === "string") {
    try { const v = JSON.parse(args); return hex(te.encode(jcs(v))); } catch { return hex(te.encode(args)); }
  }
  return hex(te.encode(jcs(args ?? {})));
}

function call(id: unknown, name: unknown, args: unknown): NormToolCall | null {
  const n = str(name);
  if (!n) return null;
  const i = str(id);
  return { ...(i ? { id: i } : {}), name: n, arguments_sha256: argumentsHash(args) };
}

function openai(p: Record<string, unknown>): Partial<NormalizedRecord> {
  const out: Partial<NormalizedRecord> = {};
  const calls: NormToolCall[] = [], finish: string[] = [];
  for (const c of Array.isArray(p.choices) ? p.choices : []) {
    if (!isObj(c)) continue;
    const f = str(c.finish_reason); if (f) finish.push(f);
    const m = isObj(c.message) ? c.message : {};
    for (const t of Array.isArray(m.tool_calls) ? m.tool_calls : []) {
      const fn = isObj(t) && isObj(t.function) ? t.function : null;
      const k = fn && call((t as Record<string, unknown>).id, fn.name, fn.arguments); if (k) calls.push(k);
    }
  }
  // Responses API: output items of type function_call.
  for (const o of Array.isArray(p.output) ? p.output : []) {
    if (isObj(o) && o.type === "function_call") { const k = call(o.call_id ?? o.id, o.name, o.arguments); if (k) calls.push(k); }
  }
  if (finish.length) out.finish_reasons = finish;
  else if (str(p.status)) out.finish_reasons = [p.status as string];
  const u = isObj(p.usage) ? p.usage : {};
  out.input_tokens = count(u.prompt_tokens ?? u.input_tokens);
  out.output_tokens = count(u.completion_tokens ?? u.output_tokens);
  if (calls.length) out.tool_calls = calls;
  return out;
}

function anthropic(p: Record<string, unknown>): Partial<NormalizedRecord> {
  const calls: NormToolCall[] = [];
  for (const b of Array.isArray(p.content) ? p.content : []) {
    if (isObj(b) && b.type === "tool_use") { const k = call(b.id, b.name, b.input); if (k) calls.push(k); }
  }
  const u = isObj(p.usage) ? p.usage : {};
  return {
    ...(str(p.stop_reason) ? { finish_reasons: [p.stop_reason as string] } : {}),
    input_tokens: count(u.input_tokens), output_tokens: count(u.output_tokens),
    ...(calls.length ? { tool_calls: calls } : {}),
  };
}

function google(p: Record<string, unknown>): Partial<NormalizedRecord> {
  const calls: NormToolCall[] = [], finish: string[] = [];
  for (const c of Array.isArray(p.candidates) ? p.candidates : []) {
    if (!isObj(c)) continue;
    const f = str(c.finishReason); if (f) finish.push(f);
    const parts = isObj(c.content) && Array.isArray(c.content.parts) ? c.content.parts : [];
    for (const part of parts) {
      const fc = isObj(part) && isObj(part.functionCall) ? part.functionCall : null;
      const k = fc && call(fc.id, fc.name, fc.args); if (k) calls.push(k);
    }
  }
  const u = isObj(p.usageMetadata) ? p.usageMetadata : {};
  return {
    ...(finish.length ? { finish_reasons: finish } : {}),
    input_tokens: count(u.promptTokenCount), output_tokens: count(u.candidatesTokenCount),
    ...(calls.length ? { tool_calls: calls } : {}),
  };
}

/** MCP: a tools/call request ({method, params}), or its result ({content, isError}) with the call alongside. */
function mcp(p: Record<string, unknown>): Partial<NormalizedRecord> {
  const params = isObj(p.params) ? p.params : p;
  const k = call(undefined, params.name, params.arguments);
  return { operation: "execute_tool", ...(k ? { tool_calls: [k] } : {}), ...(typeof p.isError === "boolean" ? { is_error: p.isError } : {}) };
}

/** Builds the canonical record from a parsed provider payload. Throws TypeError when it is not a JSON object. */
export function normalizePayload(provider: NormProvider, payload: unknown, opts: NormalizeOptions = {}): NormalizedRecord {
  if (!isObj(payload)) throw new TypeError("normalizePayload: payload must be a JSON object");
  const part = provider === "openai" ? openai(payload) : provider === "anthropic" ? anthropic(payload) : provider === "google" ? google(payload) : mcp(payload);
  const rec: NormalizedRecord = {
    vernot_norm: 1, schema: "otel-genai", provider, operation: "chat",
    ...(str(payload.id ?? payload.responseId) ? { response_id: (payload.id ?? payload.responseId) as string } : {}),
    ...(str(payload.model ?? payload.modelVersion) ? { model: (payload.model ?? payload.modelVersion) as string } : {}),
    ...part,
  };
  if (opts.traceId !== undefined) {
    if (!/^[0-9a-f]{32}$/.test(opts.traceId) || /^0+$/.test(opts.traceId)) throw new TypeError("normalizePayload: traceId must be 32 lowercase hex and not all zero");
    rec.trace_id = opts.traceId;
  }
  // Drop undefined members so the JCS text is the same however the record was built.
  return JSON.parse(JSON.stringify(rec)) as NormalizedRecord;
}

/** What `vernot.norm` holds: the record plus the two commitments. */
export interface NormCommitment { vernot_norm_commit: 1; raw_sha256: string; norm_sha256: string; record: NormalizedRecord }

/**
 * Normalizes the provider's exact bytes (a string or Uint8Array as received, not re-serialized) and
 * returns both hashes. `raw_sha256` covers those bytes as given.
 */
export function commitPayload(provider: NormProvider, raw: string | Uint8Array, opts: NormalizeOptions = {}): NormCommitment {
  const bytes = typeof raw === "string" ? te.encode(raw) : raw;
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes)); } catch { throw new TypeError("commitPayload: raw payload is not valid UTF-8 JSON"); }
  const record = normalizePayload(provider, parsed, opts);
  return { vernot_norm_commit: 1, raw_sha256: hex(bytes), norm_sha256: hex(te.encode(jcs(record))), record };
}

/** The metadata value for `vernot.norm`: the commitment's JCS text. */
export const encodeNorm = (c: NormCommitment): string => jcs(c);

export type NormReason = "norm_invalid" | "norm_mismatch" | "norm_required";
export type NormResult = { ok: true; commitment: NormCommitment } | { ok: true; none: true } | { ok: false; reason: NormReason; detail?: string };

const HEX64 = /^[0-9a-f]{64}$/;

/** Parses a `vernot.norm` value. Null unless it is well formed, in JCS form, and its norm_sha256 matches its record. */
export function parseNorm(v: unknown): NormCommitment | null {
  if (typeof v !== "string") return null;
  let o: unknown;
  try { o = JSON.parse(v); } catch { return null; }
  if (!isObj(o) || jcs(o) !== v) return null;
  if (Object.keys(o).sort().join() !== "norm_sha256,raw_sha256,record,vernot_norm_commit" || o.vernot_norm_commit !== 1) return null;
  if (typeof o.raw_sha256 !== "string" || !HEX64.test(o.raw_sha256) || typeof o.norm_sha256 !== "string" || !HEX64.test(o.norm_sha256)) return null;
  if (!isObj(o.record) || o.record.vernot_norm !== 1) return null;
  if (hex(te.encode(jcs(o.record))) !== o.norm_sha256) return null;
  return o as unknown as NormCommitment;
}

/**
 * Reads the commitment a verified message carries. With `raw` (the provider bytes), also re-runs the
 * normalizer and requires both hashes to match: the normalized view is then proven to come from those bytes.
 * Run it only on a verified message.
 */
export function checkNorm(msg: Pick<VernotJ, "metadata">, expect: { required?: boolean; raw?: string | Uint8Array; provider?: NormProvider } = {}): NormResult {
  const v = msg.metadata?.[NORM_META_KEY];
  if (v === undefined) return expect.required ? { ok: false, reason: "norm_required" } : { ok: true, none: true };
  const c = parseNorm(v);
  if (!c) return { ok: false, reason: "norm_invalid" };
  if (expect.raw !== undefined) {
    const provider = expect.provider ?? c.record.provider;
    let again: NormCommitment;
    try { again = commitPayload(provider, expect.raw, c.record.trace_id ? { traceId: c.record.trace_id } : {}); } catch (e) { return { ok: false, reason: "norm_mismatch", detail: (e as Error).message }; }
    if (again.raw_sha256 !== c.raw_sha256) return { ok: false, reason: "norm_mismatch", detail: "raw bytes differ" };
    if (again.norm_sha256 !== c.norm_sha256) return { ok: false, reason: "norm_mismatch", detail: "normalized record differs" };
  }
  return { ok: true, commitment: c };
}
