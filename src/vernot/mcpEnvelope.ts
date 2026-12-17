/**
 * Signed MCP tool calls and results (spec Section 6.4).
 *
 * The signed message rides in `_meta["vernot/envelope"]` as the Section 6.3 JSON
 * envelope. Its `content` is the JCS form of what MCP carries, so a receiver
 * re-canonicalises the plain params and compares bytes. A body over 65,535 bytes
 * is signed by digest instead (NQ only).
 */
import { bytesToHex } from "../lib/hex";
import { VERSION } from "./codebook";
import { nqSigSize, KEY_ID_SIZE } from "./encoderNQ";
import type { VernotJ } from "./core";
import { isIJsonValue } from "./ijson";
import { signerOk, type SignerCheck } from "./signer";

export { parseIJson, isIJsonValue } from "./ijson";

export const MCP_META_KEY = "vernot/envelope";

/** Section 4 content limit. Larger JCS bodies are signed by digest. */
export const CONTENT_MAX_BYTES = 65535;

const te = new TextEncoder();

async function sha256Hex(s: string): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", te.encode(s))));
}

/** The signed content for a JCS body: the body itself, or its digest when too large. */
export async function signedContent(body: string): Promise<string> {
  const size = te.encode(body).length;
  if (size <= CONTENT_MAX_BYTES) return body;
  return jcs({ vernot_digest: "sha256-jcs", sha256: await sha256Hex(body), size });
}

/** True when `content` signs exactly `body`, directly or by digest. */
export async function contentSigns(content: string, body: string): Promise<boolean> {
  if (content === body) return true;
  let d: { vernot_digest?: unknown; sha256?: unknown; size?: unknown };
  try { d = JSON.parse(content); } catch { return false; }
  if (!d || d.vernot_digest !== "sha256-jcs" || jcs(d) !== content || Object.keys(d).length !== 3) return false;
  const size = te.encode(body).length;
  return size > CONTENT_MAX_BYTES && d.size === size && d.sha256 === (await sha256Hex(body));
}

export function isDigest(content: string): boolean {
  try { return (JSON.parse(content) as { vernot_digest?: unknown })?.vernot_digest !== undefined; } catch { return false; }
}

export type EnvelopeFormat = "NQ" | "NQ2" | "NQ3" | "NQ4" | "NQ5" | "NQ6" | "NQ7" | "BQE" | "SJ1";

export interface VernotEnvelope {
  vernot: 1;
  format: EnvelopeFormat;
  key_id: string;
  wire: string;
}

export { jcs } from "./jcs";
import { jcs } from "./jcs";

// ─── Envelope ───────────────────────────────────────────────────────────────

export const b64url = (b: Uint8Array): string => {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

export const fromB64url = (s: string): Uint8Array => {
  if (!/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) throw new Error("invalid_message: bad base64url");
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};

function formatOf(wire: Uint8Array): EnvelopeFormat {
  if (wire[0] === VERSION.NQ2) return "NQ2";
  if (wire[0] === VERSION.NQ3) return "NQ3";
  if (wire[0] === VERSION.NQ4) return "NQ4";
  if (wire[0] === VERSION.NQ5) return "NQ5";
  if (wire[0] === VERSION.NQ6) return "NQ6";
  if (wire[0] === VERSION.NQ7) return "NQ7";
  if (wire[0] === VERSION.NQ) return "NQ";
  if (wire[0] === VERSION.BQE) return "BQE";
  throw new Error("unknown_version");
}

/** key_id position: NQ, NQ2, NQ3 and NQ4 carry it just before the signature; BQE at offset 6. */
function keyIdOf(wire: Uint8Array, format: EnvelopeFormat): string {
  if (format === "BQE") return bytesToHex(wire.slice(6, 38));
  const start = wire.length - nqSigSize(wire[0]) - KEY_ID_SIZE;
  if (start < 4) throw new Error("truncated");
  return bytesToHex(wire.slice(start, start + KEY_ID_SIZE));
}

export function toEnvelope(wire: Uint8Array): VernotEnvelope {
  const format = formatOf(wire);
  return { vernot: 1, format, key_id: keyIdOf(wire, format), wire: b64url(wire) };
}

/** Parses an envelope and checks its hints against the wire. Verify the wire next. */
export function fromEnvelope(env: unknown): Uint8Array {
  const e = env as Partial<VernotEnvelope> | null;
  if (!e || typeof e !== "object" || e.vernot !== 1 || typeof e.wire !== "string" || typeof e.key_id !== "string") {
    throw new Error("invalid_message: bad envelope");
  }
  const wire = fromB64url(e.wire);
  const format = formatOf(wire);
  if (e.format !== format) throw new Error("invalid_message: envelope format does not match wire");
  if (e.key_id !== keyIdOf(wire, format)) throw new Error("key_mismatch");
  return wire;
}

// ─── tools/call ─────────────────────────────────────────────────────────────

export interface ToolCallParams {
  name: string;
  arguments?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

/** `_meta` members whose names start with this are signed with a tools/call (spec 6.4). */
export const MCP_SIGNED_META_PREFIX = "vernot.";

/** True for a `_meta` that is a plain JSON object. Any other `_meta` (a string, an array) is refused. */
export function isMetaObject(meta: unknown): meta is Record<string, unknown> {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return false;
  const proto = Object.getPrototypeOf(meta);
  return proto === Object.prototype || proto === null;
}

/** The `vernot.*` members of a `_meta`, or undefined when it has none. The envelope (`vernot/envelope`) is never one. */
export function signedMcpMeta(meta: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  const keys = Object.keys(meta).filter((k) => k.startsWith(MCP_SIGNED_META_PREFIX));
  return keys.length ? Object.fromEntries(keys.map((k) => [k, meta[k]])) : undefined;
}

/** A `_meta` without its `vernot.*` members (the envelope, `vernot/envelope`, stays). */
export function unsignedMcpMeta(meta: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(meta).filter(([k]) => !k.startsWith(MCP_SIGNED_META_PREFIX)));
}

/** The signed body of a tools/call: `_meta` only when there are `vernot.*` members, so other calls sign what they did before. */
function toolCallBody(name: string, args: Record<string, unknown>, meta: Record<string, unknown> | undefined) {
  return meta ? { name, arguments: args, _meta: meta } : { name, arguments: args };
}

/**
 * The message a client signs for a tools/call. Sign it (NQ2 or BQE), then attach the wire.
 * `meta`: the call's `vernot.*` `_meta` members (see signedMcpMeta), signed with it.
 */
export async function toolCallMessage(name: string, args: Record<string, unknown>, id: string, timestamp = new Date().toISOString(), meta?: Record<string, unknown>): Promise<VernotJ> {
  if (meta !== undefined && meta !== null && !isMetaObject(meta)) throw new TypeError("tools/call: _meta must be a plain JSON object");
  const signed = signedMcpMeta(meta ?? undefined);
  for (const [k, v] of Object.entries(signed ?? {})) {
    // The receiver refuses a signed member that is not I-JSON, so fail here, at the sender.
    if (v === undefined || !isIJsonValue(v)) throw new TypeError(`tools/call: _meta["${k}"] is signed and must be I-JSON (no undefined, functions, non-finite numbers or integers beyond 2^53 - 1)`);
  }
  return {
    id, type: "tool_call", content: await signedContent(jcs(toolCallBody(name, args, signed))), confidence: null,
    metadata: {}, timestamp, signature: "",
  };
}

/**
 * Puts the envelope on the params. With BQE the plain arguments are emptied and the plain
 * `vernot.*` `_meta` members removed: they travel only inside the encrypted wire.
 */
export function attachToolCall(params: ToolCallParams, wire: Uint8Array): ToolCallParams {
  const meta = params._meta ?? {};
  if (!isMetaObject(meta)) throw new TypeError("tools/call: _meta must be a plain JSON object");
  const env = toEnvelope(wire);
  if (env.format === "BQE" && jcs(toolCallBody(params.name, params.arguments ?? {}, signedMcpMeta(meta))).length > CONTENT_MAX_BYTES) {
    throw new RangeError("BQE tool call over 65,535 bytes: send the data as an attachment bound by hash");
  }
  const bqe = env.format === "BQE";
  return {
    ...params,
    arguments: bqe ? {} : params.arguments ?? {},
    _meta: { ...(bqe ? unsignedMcpMeta(meta) : meta), [MCP_META_KEY]: env },
  };
}

export type BindingResult =
  | { ok: true; name: string; arguments: Record<string, unknown>; meta?: Record<string, unknown> }
  | { ok: false; reason: "binding_mismatch" | "invalid_message" };

const ok = (name: string, args: Record<string, unknown>, meta: Record<string, unknown> | undefined): BindingResult =>
  meta ? { ok: true, name, arguments: args, meta } : { ok: true, name, arguments: args };

/**
 * After the wire verified: checks the verified message is a tool_call for these
 * params, and returns the arguments to run with. `meta` holds the signed
 * `vernot.*` `_meta` members, when the call has any: use it, never the plain ones.
 * NQ: the plain `vernot.*` members must equal the signed ones.
 * BQE: the plain arguments must be empty and the plain `_meta` must carry no
 * `vernot.*` member at all; the decrypted arguments and members are returned.
 */
export async function bindToolCall(params: ToolCallParams, verified: VernotJ, format: EnvelopeFormat): Promise<BindingResult> {
  // A signed read or list (mcp_method set) is never a tool call.
  if (verified.type !== "tool_call" || verified.metadata.mcp_method !== undefined) return { ok: false, reason: "binding_mismatch" };
  if (params._meta !== undefined && params._meta !== null && !isMetaObject(params._meta)) return { ok: false, reason: "invalid_message" };
  const plainMeta = signedMcpMeta(params._meta);
  // Spec 6.4: plain params that are not I-JSON are refused before any JCS form is computed.
  if (!isIJsonValue(toolCallBody(params.name, params.arguments ?? {}, plainMeta))) return { ok: false, reason: "binding_mismatch" };
  if (isDigest(verified.content)) {
    // Signed by digest: only NQ, where the plain params carry the body.
    if (format === "BQE") return { ok: false, reason: "invalid_message" };
    const args = params.arguments ?? {};
    return (await contentSigns(verified.content, jcs(toolCallBody(params.name, args, plainMeta))))
      ? ok(params.name, args, plainMeta)
      : { ok: false, reason: "binding_mismatch" };
  }
  let signed: { name?: unknown; arguments?: unknown; _meta?: unknown };
  try { signed = JSON.parse(verified.content); } catch { return { ok: false, reason: "invalid_message" }; }
  if (!signed || typeof signed !== "object" || typeof signed.name !== "string" ||
      !signed.arguments || typeof signed.arguments !== "object" || Array.isArray(signed.arguments)) {
    return { ok: false, reason: "invalid_message" };
  }
  // Exactly name, arguments and, when present, a non-empty _meta of vernot.* members only.
  if (Object.keys(signed).some((k) => k !== "name" && k !== "arguments" && k !== "_meta")) return { ok: false, reason: "invalid_message" };
  let signedMeta: Record<string, unknown> | undefined;
  if (signed._meta !== undefined) {
    const sm = signed._meta;
    if (!sm || typeof sm !== "object" || Array.isArray(sm)) return { ok: false, reason: "invalid_message" };
    const keys = Object.keys(sm);
    if (keys.length === 0 || keys.some((k) => !k.startsWith(MCP_SIGNED_META_PREFIX))) return { ok: false, reason: "invalid_message" };
    signedMeta = sm as Record<string, unknown>;
  }
  // Signed content that has no JCS form (a number like 1e400) is refused, never thrown.
  let signedJcs: string;
  try { signedJcs = jcs(signed); } catch { return { ok: false, reason: "invalid_message" }; }
  if (signedJcs !== verified.content) return { ok: false, reason: "invalid_message" };
  if (signed.name !== params.name) return { ok: false, reason: "binding_mismatch" };
  const plain = params.arguments ?? {};
  if (format === "BQE") {
    if (Object.keys(plain).length !== 0) return { ok: false, reason: "binding_mismatch" };
    // The signed vernot.* members travel only encrypted; a plain one is refused, equal or not.
    if (plainMeta !== undefined) return { ok: false, reason: "binding_mismatch" };
  } else if (jcs(toolCallBody(params.name, plain, plainMeta)) !== verified.content) {
    return { ok: false, reason: "binding_mismatch" };
  }
  return ok(signed.name, signed.arguments as Record<string, unknown>, signedMeta);
}

// ─── tools/call result ──────────────────────────────────────────────────────

export interface ToolResult {
  content: unknown[];
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

const resultBody = (r: ToolResult) => ({
  content: r.content,
  isError: r.isError === true,
  ...(r.structuredContent !== undefined ? { structuredContent: r.structuredContent } : {}),
});

/** The message a server signs for a result, tied to the request's message id. */
export async function toolResultMessage(result: ToolResult, inReplyTo: string, id: string, timestamp = new Date().toISOString()): Promise<VernotJ> {
  return {
    id, type: "tool_result", content: await signedContent(jcs(resultBody(result))), confidence: null,
    metadata: { in_reply_to: inReplyTo }, timestamp, signature: "",
  };
}

/** Plain content sent beside a BQE result; the real result travels only inside the wire. */
export const BQE_PLACEHOLDER_CONTENT: unknown[] = [{ type: "text", text: "vernot: encrypted result" }];

/** Puts the envelope on the result. With BQE the plain content is replaced and structuredContent dropped. */
export function attachToolResult(result: ToolResult, wire: Uint8Array): ToolResult {
  const env = toEnvelope(wire);
  const _meta = { ...(result._meta ?? {}), [MCP_META_KEY]: env };
  if (env.format !== "BQE") return { ...result, _meta };
  if (jcs(resultBody(result)).length > CONTENT_MAX_BYTES) {
    throw new RangeError("BQE tool result over 65,535 bytes: send the data as an attachment bound by hash");
  }
  const { structuredContent: _drop, ...rest } = result;
  return { ...rest, content: BQE_PLACEHOLDER_CONTENT, _meta };
}

export type ToolResultBinding =
  | { ok: true; result: ToolResult }
  | { ok: false; reason: "binding_mismatch" | "invalid_message" | "wrong_signer" };

/** Parses a signed result body, refusing anything that is not its own JCS form. */
function parseResultBody(content: string): ToolResult | null {
  let b: Record<string, unknown>;
  try { b = JSON.parse(content); } catch { return null; }
  if (!b || typeof b !== "object" || Array.isArray(b) || !Array.isArray(b.content) || typeof b.isError !== "boolean") return null;
  const sc = b.structuredContent;
  if (sc !== undefined && (!sc || typeof sc !== "object" || Array.isArray(sc))) return null;
  if (Object.keys(b).some((k) => k !== "content" && k !== "isError" && k !== "structuredContent")) return null;
  if (jcs(b) !== content) return null;
  return { content: b.content, isError: b.isError, ...(sc !== undefined ? { structuredContent: sc as Record<string, unknown> } : {}) };
}

/**
 * After the wire verified: checks it is the result of our request, signed by the server we
 * called (`from`: the verifier's signer and the server's key IDs or agent and owner), and
 * returns the result to use. For BQE the plain content must be the placeholder and the
 * decrypted result is returned.
 */
export async function bindToolResultChecked(result: ToolResult, verified: VernotJ, requestId: string, format: EnvelopeFormat, from: SignerCheck): Promise<ToolResultBinding> {
  if (!signerOk(from)) return { ok: false, reason: "wrong_signer" };
  if (verified.type !== "tool_result" || verified.metadata.in_reply_to !== requestId || verified.metadata.mcp_method !== undefined) {
    return { ok: false, reason: "binding_mismatch" };
  }
  if (!isIJsonValue(resultBody(result))) return { ok: false, reason: "binding_mismatch" };
  if (isDigest(verified.content)) {
    // Signed by digest: only NQ, where the plain result carries the body.
    if (format === "BQE") return { ok: false, reason: "invalid_message" };
    const body = resultBody(result);
    return (await contentSigns(verified.content, jcs(body)))
      ? { ok: true, result: body }
      : { ok: false, reason: "binding_mismatch" };
  }
  const signed = parseResultBody(verified.content);
  if (!signed) return { ok: false, reason: "invalid_message" };
  if (format === "BQE") {
    if (jcs(result.content) !== jcs(BQE_PLACEHOLDER_CONTENT) || result.structuredContent !== undefined ||
        (result.isError === true) !== signed.isError) {
      return { ok: false, reason: "binding_mismatch" };
    }
  } else if (jcs(resultBody(result)) !== verified.content) {
    return { ok: false, reason: "binding_mismatch" };
  }
  return { ok: true, result: signed };
}

// ─── resources/read (spec 6.4, "Resource reads") ───────────────────────────

export const RESOURCE_READ_METHOD = "resources/read";

export interface ResourceReadParams {
  uri: string;
  _meta?: Record<string, unknown>;
}

export interface ResourceReadResult {
  contents: unknown[];
  _meta?: Record<string, unknown>;
}

/** The message a client signs for a resources/read. */
export async function resourceReadMessage(uri: string, id: string, timestamp = new Date().toISOString()): Promise<VernotJ> {
  return {
    id, type: "tool_call", content: jcs({ uri }), confidence: null,
    metadata: { mcp_method: RESOURCE_READ_METHOD }, timestamp, signature: "",
  };
}

export type ResourceReadBinding = { ok: true; uri: string } | { ok: false; reason: "binding_mismatch" | "invalid_message" };

/** After the wire verified: checks it is a signed read of exactly this URI. Not for BQE. */
export function bindResourceRead(params: ResourceReadParams, verified: VernotJ, format: EnvelopeFormat): ResourceReadBinding {
  if (format === "BQE") return { ok: false, reason: "invalid_message" };
  if (verified.type !== "tool_call" || verified.metadata.mcp_method !== RESOURCE_READ_METHOD) return { ok: false, reason: "binding_mismatch" };
  if (typeof params.uri !== "string" || !isIJsonValue({ uri: params.uri })) return { ok: false, reason: "binding_mismatch" };
  let signed: { uri?: unknown };
  try { signed = JSON.parse(verified.content); } catch { return { ok: false, reason: "invalid_message" }; }
  if (!signed || typeof signed !== "object" || typeof signed.uri !== "string" || Object.keys(signed).length !== 1 || jcs(signed) !== verified.content) {
    return { ok: false, reason: "invalid_message" };
  }
  return signed.uri === params.uri ? { ok: true, uri: signed.uri } : { ok: false, reason: "binding_mismatch" };
}

const resourceBody = (uri: string, r: ResourceReadResult) => ({ uri, contents: r.contents });

/** The message a server signs for a resources/read result, tied to the request and its URI. */
export async function resourceResultMessage(result: ResourceReadResult, uri: string, inReplyTo: string, id: string, timestamp = new Date().toISOString()): Promise<VernotJ> {
  return {
    id, type: "tool_result", content: await signedContent(jcs(resourceBody(uri, result))), confidence: null,
    metadata: { in_reply_to: inReplyTo, mcp_method: RESOURCE_READ_METHOD }, timestamp, signature: "",
  };
}

export type ResourceResultBinding =
  | { ok: true; result: ResourceReadResult }
  | { ok: false; reason: "binding_mismatch" | "invalid_message" | "wrong_signer" };

/**
 * After the wire verified: checks it answers our read of `uri`, was signed by the server we
 * asked, and matches the plain contents (directly or by digest). Returns the contents to use.
 */
export async function bindResourceResultChecked(
  result: ResourceReadResult, uri: string, verified: VernotJ, requestId: string, format: EnvelopeFormat, from: SignerCheck,
): Promise<ResourceResultBinding> {
  if (!signerOk(from)) return { ok: false, reason: "wrong_signer" };
  if (format === "BQE") return { ok: false, reason: "invalid_message" };
  if (verified.type !== "tool_result" || verified.metadata.in_reply_to !== requestId || verified.metadata.mcp_method !== RESOURCE_READ_METHOD) {
    return { ok: false, reason: "binding_mismatch" };
  }
  if (!Array.isArray(result.contents)) return { ok: false, reason: "binding_mismatch" };
  const body = resourceBody(uri, result);
  if (!isIJsonValue(body)) return { ok: false, reason: "binding_mismatch" };
  return (await contentSigns(verified.content, jcs(body)))
    ? { ok: true, result: { contents: result.contents } }
    : { ok: false, reason: "binding_mismatch" };
}

// ─── tools/list (spec 6.4, "Tool lists") ───────────────────────────────────

export const TOOLS_LIST_METHOD = "tools/list";

export interface ToolsListParams { cursor?: string; _meta?: Record<string, unknown> }
export interface ToolsListResult { tools: unknown[]; nextCursor?: string; _meta?: Record<string, unknown> }

const listRequestBody = (cursor: unknown) => (cursor === undefined ? {} : { cursor });

/** The message a client signs for a tools/list. */
export async function toolsListMessage(cursor: string | undefined, id: string, timestamp = new Date().toISOString()): Promise<VernotJ> {
  return {
    id, type: "tool_call", content: jcs(listRequestBody(cursor)), confidence: null,
    metadata: { mcp_method: TOOLS_LIST_METHOD }, timestamp, signature: "",
  };
}

/** After the wire verified: checks it is a signed tools/list with exactly this cursor. Not for BQE. */
export function bindToolsList(params: ToolsListParams | undefined, verified: VernotJ, format: EnvelopeFormat): { ok: true } | { ok: false; reason: "binding_mismatch" | "invalid_message" } {
  if (format === "BQE") return { ok: false, reason: "invalid_message" };
  if (verified.type !== "tool_call" || verified.metadata.mcp_method !== TOOLS_LIST_METHOD) return { ok: false, reason: "binding_mismatch" };
  const cursor = params?.cursor;
  if (cursor !== undefined && typeof cursor !== "string") return { ok: false, reason: "binding_mismatch" };
  return jcs(listRequestBody(cursor)) === verified.content ? { ok: true } : { ok: false, reason: "binding_mismatch" };
}

const listBody = (r: ToolsListResult) => ({ tools: r.tools, ...(r.nextCursor !== undefined ? { nextCursor: r.nextCursor } : {}) });

/** The message a server signs for a tools/list result, tied to the request. */
export async function toolsListResultMessage(result: ToolsListResult, inReplyTo: string, id: string, timestamp = new Date().toISOString()): Promise<VernotJ> {
  return {
    id, type: "tool_result", content: await signedContent(jcs(listBody(result))), confidence: null,
    metadata: { in_reply_to: inReplyTo, mcp_method: TOOLS_LIST_METHOD }, timestamp, signature: "",
  };
}

/**
 * After the wire verified: checks it answers our tools/list, was signed by the server we
 * asked, and matches the plain list (directly or by digest). Returns the list to use.
 */
export async function bindToolsListResultChecked(
  result: ToolsListResult, verified: VernotJ, requestId: string, format: EnvelopeFormat, from: SignerCheck,
): Promise<{ ok: true; result: ToolsListResult } | { ok: false; reason: "binding_mismatch" | "invalid_message" | "wrong_signer" }> {
  if (!signerOk(from)) return { ok: false, reason: "wrong_signer" };
  if (format === "BQE") return { ok: false, reason: "invalid_message" };
  if (verified.type !== "tool_result" || verified.metadata.in_reply_to !== requestId || verified.metadata.mcp_method !== TOOLS_LIST_METHOD) {
    return { ok: false, reason: "binding_mismatch" };
  }
  if (!Array.isArray(result.tools) || (result.nextCursor !== undefined && typeof result.nextCursor !== "string")) return { ok: false, reason: "binding_mismatch" };
  const body = listBody(result);
  if (!isIJsonValue(body)) return { ok: false, reason: "binding_mismatch" };
  return (await contentSigns(verified.content, jcs(body))) ? { ok: true, result: body } : { ok: false, reason: "binding_mismatch" };
}
