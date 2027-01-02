/**
 * Prototype of the proposed x402 `request-receipt` extension
 * (docs/spec/x402/extension-request-receipt.md), HTTP transport.
 *
 * The client signs what it asks for, bound to one payment authorization. The
 * server signs what it delivered, bound to that request and the settlement.
 * Both ride in the x402 `extensions` map as the spec 6.3 JSON envelope.
 */
import { bytesToHex } from "../lib/hex";
import { jcs, toEnvelope, fromEnvelope, type EnvelopeFormat, type VernotEnvelope } from "./mcpEnvelope";
import { signerOk, type SignerCheck } from "./signer";
import type { VernotJ } from "./core";

export const EXT_KEY = "request-receipt";
export const EXT_VERSION = 1;

const te = new TextEncoder();
const sha256Hex = async (b: Uint8Array | string): Promise<string> =>
  bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", typeof b === "string" ? te.encode(b) : b)));

// ─── Declaration (PaymentRequired.extensions) ───────────────────────────────

export interface DeclarationInfo {
  version: 1;
  /** The server's ML-DSA-44 signing key ID: NQ requests are addressed to it; it signs the response. */
  keyId: string;
  /** The server's X-Wing encryption key ID. Present exactly when `formats` includes BQE: BQE requests are encrypted to it. */
  encKeyId?: string;
  /** Envelope formats the server accepts for the request. */
  formats: EnvelopeFormat[];
  /** When true, the server refuses a payment that carries no signed request. */
  required: boolean;
  /** Optional: origin of the receipt log the server attests both messages to. Receipts are fetched from it, not carried. */
  log?: string;
}

const HEX64 = "^[0-9a-f]{64}$";
const ENVELOPE_SCHEMA = {
  type: "object",
  properties: {
    vernot: { const: 1 },
    format: { enum: ["NQ2", "NQ3", "BQE"] },
    key_id: { type: "string", pattern: HEX64 },
    wire: { type: "string", pattern: "^[A-Za-z0-9_-]+$" },
  },
  required: ["vernot", "format", "key_id", "wire"],
};

export const DECLARATION_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  properties: {
    version: { const: 1 },
    keyId: { type: "string", pattern: HEX64 },
    encKeyId: { type: "string", pattern: HEX64 },
    formats: { type: "array", items: { enum: ["NQ2", "NQ3", "BQE"] }, minItems: 1 },
    required: { type: "boolean" },
    log: { type: "string", pattern: "^[^\\s]+$" },
    request: ENVELOPE_SCHEMA,
  },
  required: ["version", "keyId", "formats", "required"],
  if: { properties: { formats: { contains: { const: "BQE" } } } },
  then: { required: ["encKeyId"] },
  else: { not: { required: ["encKeyId"] } },
};

export interface ExtensionEntry<I> { info: I; schema: Record<string, unknown> }

export function declareRequestReceipt(info: Omit<DeclarationInfo, "version">): Record<string, ExtensionEntry<DeclarationInfo>> {
  if (info.formats.includes("BQE") !== (info.encKeyId !== undefined)) {
    throw new Error("invalid_message: encKeyId must be present exactly when BQE is declared");
  }
  if (info.encKeyId === info.keyId) throw new Error("invalid_message: encKeyId must be an X-Wing key, not the signing key");
  return { [EXT_KEY]: { info: { version: EXT_VERSION, ...info }, schema: DECLARATION_SCHEMA } };
}

// ─── Request (PaymentPayload.extensions) ────────────────────────────────────

/** The HTTP request the payment is for, as the server will see it. */
export interface HttpRequestFacts { method: string; url: string; body: Uint8Array | null }

/** Only the parts of a PaymentPayload this extension binds or carries. */
export interface PaymentPayloadLike {
  x402Version: number;
  accepted: Record<string, unknown>;
  payload: Record<string, unknown>;
  extensions?: Record<string, unknown>;
  [k: string]: unknown;
}

async function bodyFacts(body: Uint8Array | null): Promise<{ sha256: string; size: number } | null> {
  return body && body.length > 0 ? { sha256: await sha256Hex(body), size: body.length } : null;
}

export async function requestContent(req: HttpRequestFacts): Promise<string> {
  return jcs({ method: req.method.toUpperCase(), url: req.url, body: await bodyFacts(req.body) });
}

/** Signed metadata that ties the request to one payment authorization. */
export async function paymentBinding(p: Pick<PaymentPayloadLike, "accepted" | "payload">): Promise<Record<string, string>> {
  return { x402_accepted: await sha256Hex(jcs(p.accepted)), x402_payload: await sha256Hex(jcs(p.payload)) };
}

/** The message a client signs: NQ2 to the declared keyId, or BQE to the X-Wing key resolved for encKeyId. Then attachRequest. */
export async function requestMessage(req: HttpRequestFacts, payment: PaymentPayloadLike, id: string, timestamp = new Date().toISOString()): Promise<VernotJ> {
  return {
    id, type: "task_request", content: await requestContent(req), confidence: null,
    metadata: await paymentBinding(payment), timestamp, signature: "",
  };
}

/** Echoes the server's declaration (unchanged) and appends the signed request. */
export function attachRequest(payment: PaymentPayloadLike, declared: ExtensionEntry<DeclarationInfo>, wire: Uint8Array): PaymentPayloadLike {
  const env = toEnvelope(wire);
  if (!declared.info.formats.includes(env.format)) throw new Error("format_not_allowed");
  if (env.format === "BQE" && !declared.info.encKeyId) throw new Error("invalid_message: BQE needs a declared encKeyId");
  return {
    ...payment,
    extensions: { ...(payment.extensions ?? {}), [EXT_KEY]: { info: { ...declared.info, request: env }, schema: declared.schema } },
  };
}

export function requestWire(payment: PaymentPayloadLike): Uint8Array | null {
  const e = payment.extensions?.[EXT_KEY] as { info?: { request?: VernotEnvelope } } | undefined;
  return e?.info?.request ? fromEnvelope(e.info.request) : null;
}

/** Server side: the client echoed the declaration unchanged and only appended `request`. */
export function echoMatches(payment: PaymentPayloadLike, declared: ExtensionEntry<DeclarationInfo>): boolean {
  const e = payment.extensions?.[EXT_KEY] as { info?: Record<string, unknown> } | undefined;
  if (!e?.info) return false;
  const { request: _r, ...rest } = e.info;
  try { return jcs(rest) === jcs(declared.info); } catch { return false; } // not a value canonical JSON can hold
}

export type BindResult = { ok: true; requestId: string } | { ok: false; reason: "binding_mismatch" | "invalid_message" };

/**
 * After the wire verified (live mode, addressed to this server): checks it signs
 * this HTTP request and this payment authorization.
 */
export async function bindRequest(payment: PaymentPayloadLike, req: HttpRequestFacts, verified: VernotJ, format: EnvelopeFormat): Promise<BindResult> {
  const e = payment.extensions?.[EXT_KEY] as { info?: DeclarationInfo } | undefined;
  if (!e?.info || !Array.isArray(e.info.formats) || !e.info.formats.includes(format)) return { ok: false, reason: "invalid_message" };
  if (verified.type !== "task_request") return { ok: false, reason: "binding_mismatch" };
  if (verified.content !== (await requestContent(req))) return { ok: false, reason: "binding_mismatch" };
  const want = await paymentBinding(payment).catch(() => null); // missing, or something canonical JSON can't hold
  if (!want) return { ok: false, reason: "binding_mismatch" };
  if (verified.metadata.x402_accepted !== want.x402_accepted || verified.metadata.x402_payload !== want.x402_payload) {
    return { ok: false, reason: "binding_mismatch" };
  }
  return { ok: true, requestId: verified.id };
}

// ─── Response (SettlementResponse.extensions) ───────────────────────────────

export interface SettlementLike {
  success: boolean;
  transaction: string;
  network: string;
  payer?: string;
  extensions?: Record<string, unknown>;
  [k: string]: unknown;
}

export interface HttpResponseFacts { status: number; body: Uint8Array | null }

export interface ResponseInfo {
  response: VernotEnvelope;
}

export async function responseContent(res: HttpResponseFacts, s: SettlementLike): Promise<string> {
  return jcs({
    status: res.status, body: await bodyFacts(res.body), success: s.success,
    network: s.network, transaction: s.transaction, payer: s.payer ?? null,
  });
}

/** The message a server signs after the handler ran and the payment settled. Sign it NQ2 to the client's key. */
export async function responseMessage(res: HttpResponseFacts, s: SettlementLike, requestId: string, id: string, timestamp = new Date().toISOString()): Promise<VernotJ> {
  return {
    id, type: "task_result", content: await responseContent(res, s), confidence: null,
    metadata: { in_reply_to: requestId }, timestamp, signature: "",
  };
}

export function attachResponse(s: SettlementLike, wire: Uint8Array): SettlementLike {
  const info: ResponseInfo = { response: toEnvelope(wire) };
  return { ...s, extensions: { ...(s.extensions ?? {}), [EXT_KEY]: { info } } };
}

export function responseInfo(s: SettlementLike): ResponseInfo | null {
  const e = s.extensions?.[EXT_KEY] as { info?: ResponseInfo } | undefined;
  return e?.info?.response ? e.info : null;
}

/**
 * After the wire verified: checks it answers our request with these bytes and this settlement,
 * signed by the server (`from.expected` is normally `{ keyIds: [declared keyId] }`).
 */
export async function bindResponse(s: SettlementLike, res: HttpResponseFacts, verified: VernotJ, requestId: string, from: SignerCheck): Promise<boolean> {
  return signerOk(from)
    && verified.type === "task_result"
    && verified.metadata.in_reply_to === requestId
    && verified.content === (await responseContent(res, s));
}

/** x402 HTTP carries these objects base64-encoded in a header. */
export const toHeader = (o: unknown): string => {
  let bin = "";
  for (const b of te.encode(JSON.stringify(o))) bin += String.fromCharCode(b);
  return btoa(bin);
};
export const fromHeader = <T>(h: string): T => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(h), (c) => c.charCodeAt(0))));
