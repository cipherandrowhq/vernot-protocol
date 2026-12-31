// SPDX-License-Identifier: Apache-2.0
/**
 * Link VERNOT receipts with OpenTelemetry traces. Optional: nothing here needs @opentelemetry/api.
 *
 *   const trace = await readTraceContext();                       // active span, else TRACEPARENT
 *   const msg = newMessage("tool_call", body, { metadata: traceMetadata(trace) });
 *   const env = await v.sign(msg, peer);
 *   await stampTraced(stamper, env, { trace, signerPublicKey: me.publicKey, decision: "allowed" });
 *
 * The trace and span ids go inside the signed metadata, so an auditor can map a receipt to engineering
 * logs. Blind stamps (the default) send VERNOT Cloud only mu and the signature, so the ids stay local.
 * stampTraced refuses a full (blind: false) stamp of a message that carries them unless
 * allowTraceIdsToCloud is set. After stamping it sets vernot.* attributes on the active span.
 *
 * Sources, in order: the active OTel span (when @opentelemetry/api is installed and a span is
 * recording), an explicit traceparent (an incoming header), then the TRACEPARENT environment variable.
 * Claude Code sets TRACEPARENT for Bash and PowerShell commands when its tracing is on, and the Agent
 * SDK passes it to the CLI it starts (code.claude.com/docs/en/agent-sdk/observability).
 */
import { wireBytes, type StampOutcome, type Stamper } from "./stampQueue";
import type { AnyEnvelope } from "./sdk";
import { VERSION } from "./codebook";
import { decodeVernotN } from "./encoderN";
import { nqSigSize } from "./encoderNQ";
import { batchMessageBody } from "./batchStream";

export const TRACE_ID_META_KEY = "vernot.trace_id";
export const SPAN_ID_META_KEY = "vernot.span_id";

export interface TraceContext {
  /** 32 lowercase hex. */
  traceId: string;
  /** 16 lowercase hex: the span that was active when the message was made. */
  spanId: string;
  sampled: boolean;
  source: "otel" | "traceparent" | "env";
}

/** What VERNOT reads from @opentelemetry/api. Pass the module namespace itself (the result of importing @opentelemetry/api). */
export interface OtelApiLike {
  trace: {
    getActiveSpan(): OtelSpanLike | undefined;
    getTracer(name: string, version?: string): { startSpan(name: string, options?: unknown, context?: unknown): OtelSpanLike };
    setSpanContext(context: unknown, spanContext: { traceId: string; spanId: string; traceFlags: number; isRemote?: boolean }): unknown;
  };
  context: { active(): unknown };
  ROOT_CONTEXT?: unknown;
}

export interface OtelSpanLike {
  spanContext(): { traceId: string; spanId: string; traceFlags: number };
  setAttribute(key: string, value: string | number | boolean): unknown;
  isRecording?(): boolean;
  end(endTime?: number): void;
}

const TP = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})(-.*)?$/;
const ZERO32 = "0".repeat(32), ZERO16 = "0".repeat(16);

/** Parses a W3C traceparent (www.w3.org/TR/trace-context). Null when it is missing or malformed. */
export function parseTraceparent(value: unknown): { traceId: string; spanId: string; traceFlags: number; sampled: boolean } | null {
  if (typeof value !== "string" || value.length > 512) return null;
  const m = TP.exec(value.trim());
  if (!m) return null;
  const [, version, traceId, spanId, flags, rest] = m;
  if (version === "ff" || (version === "00" && rest !== undefined)) return null;
  if (traceId === ZERO32 || spanId === ZERO16) return null;
  const traceFlags = parseInt(flags, 16);
  return { traceId, spanId, traceFlags, sampled: (traceFlags & 1) === 1 };
}

let apiOverride: OtelApiLike | null | undefined;
let apiLoad: Promise<OtelApiLike | null> | null = null;
let apiLoaded: OtelApiLike | null | undefined;

/** Sets the OTel API to use (for bundles that cannot load it at run time); null turns OTel off; undefined restores loading. */
export function setOtelApi(api: OtelApiLike | null | undefined): void {
  apiOverride = api;
  apiLoad = null;
  apiLoaded = undefined;
}

/** @opentelemetry/api when it is installed, else null. Never throws. */
export function loadOtelApi(): Promise<OtelApiLike | null> {
  if (apiOverride !== undefined) return Promise.resolve(apiOverride);
  // A variable specifier keeps bundlers from requiring the package.
  const name = "@opentelemetry/api";
  apiLoad ??= import(/* @vite-ignore */ name).then((m) => (m?.trace ? (m as OtelApiLike) : null), () => null).then((a) => (apiLoaded = a));
  return apiLoad;
}

function envTraceparent(env?: Record<string, string | undefined>): string | undefined {
  if (env) return env.TRACEPARENT;
  const p = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return p?.env?.TRACEPARENT;
}

/**
 * The trace to link a message to, or null. `traceparent` is an incoming header value;
 * `env` replaces process.env; `api: null` skips OTel.
 */
export async function readTraceContext(opts: { traceparent?: string | null; env?: Record<string, string | undefined>; api?: OtelApiLike | null } = {}): Promise<TraceContext | null> {
  // Once loaded, the API is used without an await, so the span is read in the caller's context.
  const api = opts.api !== undefined ? opts.api : apiOverride !== undefined ? apiOverride : apiLoaded !== undefined ? apiLoaded : await loadOtelApi();
  try {
    const sc = api?.trace.getActiveSpan()?.spanContext();
    const ok = sc && /^[0-9a-f]{32}$/.test(sc.traceId) && /^[0-9a-f]{16}$/.test(sc.spanId) && sc.traceId !== ZERO32 && sc.spanId !== ZERO16;
    if (ok) return { traceId: sc.traceId, spanId: sc.spanId, sampled: (sc.traceFlags & 1) === 1, source: "otel" };
  } catch { /* a broken API never breaks signing */ }
  const h = parseTraceparent(opts.traceparent);
  if (h) return { traceId: h.traceId, spanId: h.spanId, sampled: h.sampled, source: "traceparent" };
  const e = parseTraceparent(envTraceparent(opts.env));
  if (e) return { traceId: e.traceId, spanId: e.spanId, sampled: e.sampled, source: "env" };
  return null;
}

/** Signed metadata entries for a trace: { "vernot.trace_id", "vernot.span_id" }, or {} for null. */
export function traceMetadata(t: TraceContext | null): Record<string, string> {
  return t ? { [TRACE_ID_META_KEY]: t.traceId, [SPAN_ID_META_KEY]: t.spanId } : {};
}

export type PolicyDecision = "allowed" | "held" | "blocked";

/** Receipt id ("<log_id>/<log_index>") and stamp hash (the attestation's message_sha256) of a receipt. */
export function receiptFacts(receipt: unknown): { receiptId?: string; stampHash?: string } {
  const a = (receipt as { attestation?: { log_id?: unknown; log_index?: unknown; message_sha256?: unknown } } | null)?.attestation;
  if (!a || typeof a !== "object") return {};
  return {
    ...(typeof a.log_id === "string" && typeof a.log_index === "number" ? { receiptId: `${a.log_id}/${a.log_index}` } : {}),
    ...(typeof a.message_sha256 === "string" ? { stampHash: a.message_sha256 } : {}),
  };
}

/**
 * Sets vernot.* attributes for a stamp on the active span (or `span`) and returns them.
 * vernot.receipt_id and vernot.stamp_hash only when a receipt came back; vernot.policy_decision
 * and vernot.verify_url only when given. Without OTel it only returns the attributes.
 */
export async function recordStampOnSpan(outcome: StampOutcome, opts: { span?: OtelSpanLike; api?: OtelApiLike | null; decision?: PolicyDecision; verifyUrl?: string } = {}): Promise<Record<string, string>> {
  const attrs: Record<string, string> = { "vernot.stamp_status": outcome.status };
  if (outcome.status === "stamped") {
    const f = receiptFacts(outcome.receipt);
    if (f.receiptId) attrs["vernot.receipt_id"] = f.receiptId;
    if (f.stampHash) attrs["vernot.stamp_hash"] = f.stampHash;
  }
  if (opts.decision) attrs["vernot.policy_decision"] = opts.decision;
  if (opts.verifyUrl) attrs["vernot.verify_url"] = opts.verifyUrl;
  let span = opts.span;
  if (!span) {
    const api = opts.api !== undefined ? opts.api : apiOverride !== undefined ? apiOverride : apiLoaded !== undefined ? apiLoaded : await loadOtelApi();
    try { span = api?.trace.getActiveSpan(); } catch { span = undefined; }
  }
  if (span) {
    try { for (const [k, v] of Object.entries(attrs)) span.setAttribute(k, v); } catch { /* never break the caller */ }
  }
  return attrs;
}

export interface StampTracedOptions {
  /** The trace whose ids went into the message (readTraceContext). A full stamp also reads the ids from the signed message. */
  trace?: TraceContext | null;
  /** Default: the Stamper's own default (blind unless configured otherwise). */
  blind?: boolean;
  signerPublicKey?: Uint8Array;
  /** A full stamp sends the message, ids included, to VERNOT Cloud. Off by default. */
  allowTraceIdsToCloud?: boolean;
  decision?: PolicyDecision;
  verifyUrl?: string;
  span?: OtelSpanLike;
  api?: OtelApiLike | null;
}

const NQ_RECIPIENT_BOUND = new Set<number>([VERSION.NQ2, VERSION.NQ3, VERSION.NQ4, VERSION.NQ5, VERSION.NQ6, VERSION.NQ7]);

/** The signed metadata of an SJ1 envelope or an NQ/NB wire (bytes, base64url or envelope), else null. */
function signedMetadata(signed: unknown): Record<string, unknown> | null {
  const sj = signed as { format?: unknown; message?: { metadata?: unknown } } | null;
  if (sj && typeof sj === "object" && !(signed instanceof Uint8Array) && sj.format === "SJ1") {
    const m = sj.message?.metadata;
    return m && typeof m === "object" ? (m as Record<string, unknown>) : null;
  }
  try {
    const w = wireBytes(signed as Uint8Array);
    let body: Uint8Array | null = null;
    if (w[0] === VERSION.NQ) body = w.slice(0, w.length - nqSigSize(VERSION.NQ) - 32);
    else if (NQ_RECIPIENT_BOUND.has(w[0])) body = w.slice(0, w.length - nqSigSize(w[0]) - 64);
    else body = batchMessageBody(w);
    if (!body || body.length < 4) return null;
    const n = new Uint8Array(body.length + 32);
    n.set(body);
    n[0] = VERSION.N;
    return decodeVernotN(n).metadata as Record<string, unknown>;
  } catch { return null; }
}

function carriesTraceIds(signed: unknown): boolean {
  const m = signedMetadata(signed);
  return !!m && (TRACE_ID_META_KEY in m || SPAN_ID_META_KEY in m);
}

/** Stamps a signed message, then records the receipt on the span. See the module comment. */
export async function stampTraced(stamper: Stamper, signed: Uint8Array | string | AnyEnvelope | { wire: string }, opts: StampTracedOptions = {}): Promise<StampOutcome> {
  const blind = opts.blind ?? stamper.blindDefault;
  if (!blind && !opts.allowTraceIdsToCloud && (opts.trace || carriesTraceIds(signed))) {
    throw new Error("trace_ids_need_blind: a full stamp would send the trace and span ids to VERNOT Cloud; stamp blind or set allowTraceIdsToCloud");
  }
  const out = await stamper.stamp(signed, { blind, evenIfDown: true, ...(opts.signerPublicKey ? { signerPublicKey: opts.signerPublicKey } : {}) });
  await recordStampOnSpan(out, opts);
  return out;
}

/**
 * Emits a finished child span `vernot.approval_hold` under `traceparent` (else the active context) when a
 * gateway holds a call for approval. Does nothing without OTel or a registered tracer provider. Never throws.
 */
export async function emitApprovalHoldSpan(traceparent: string | null | undefined, attrs: Record<string, string | number>, api?: OtelApiLike | null): Promise<void> {
  try {
    const o = api !== undefined ? api : await loadOtelApi();
    if (!o) return;
    const p = parseTraceparent(traceparent);
    const parent = p ? o.trace.setSpanContext(o.ROOT_CONTEXT ?? o.context.active(), { traceId: p.traceId, spanId: p.spanId, traceFlags: p.traceFlags, isRemote: true }) : o.context.active();
    const span = o.trace.getTracer("vernot-gateway").startSpan("vernot.approval_hold", { attributes: { "vernot.policy_decision": "held", ...attrs } }, parent);
    span.end();
  } catch { /* a hold never fails because tracing did */ }
}
