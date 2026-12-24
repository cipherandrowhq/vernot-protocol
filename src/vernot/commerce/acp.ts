/**
 * ACP (Agentic Commerce Protocol, OpenAI and Stripe) binding.
 *
 * ACP signs requests with a detached `Signature` header "over canonical JSON" plus a
 * `Timestamp` (rfc.agentic_checkout.md, rfc.delegate_payment.md), algorithm advertised out
 * of band (Ed25519, ES256). It names no canonical form and has no durable consent artifact
 * like an AP2 mandate. This binding verifies the header under a stated reading (JCS, RFC 8785,
 * of the request body) and records the request as commerce evidence, so a checkout complete
 * and the delegated payment token that paid for it end up in one checkable trail.
 *
 * Extension per rfc.extensions.md: the merchant may return the witnessed record for the
 * request in `CheckoutSession.vernot`.
 */
import { jcs } from "../jcs";
import { fromB64url, sha256b64, verifyJose, jwkThumbprint, QUANTUM_VULNERABLE, type Jwk } from "./jose";
import { idRef, reverseDomain, VERNOT_DOMAIN, type Evidence } from "./evidence";

export const ACP_EXTENSION = {
  /** Third party extensions carry a reverse domain name (rfc.extensions.md). Same name as the UCP capability. */
  name: `${reverseDomain()}.commerce.evidence`,
  extends: ["$.CheckoutSession.vernot"],
  schema: `https://${VERNOT_DOMAIN}/acp/schemas/commerce_evidence.json`,
  spec: `https://${VERNOT_DOMAIN}/acp/commerce-evidence`,
} as const;

const te = new TextEncoder();

/**
 * Bytes the Signature header covers. ACP leaves this open; default "jcs" is JCS of the body.
 * Pass your own when your counterparty documents something else.
 */
export type SigningInput = "jcs" | ((body: unknown, timestamp: string | null) => Uint8Array);

export interface AcpRequest { headers: Record<string, string | undefined>; body: unknown }

export type AcpVerdict =
  | { ok: true; alg: string; jkt: string; quantumSafe: boolean; timestamp: string | null }
  | { ok: false; reason: "signature_missing" | "timestamp_missing" | "stale" | "alg_not_allowed" | "bad_signature" | "invalid_message" };

const header = (h: AcpRequest["headers"], name: string): string | undefined => {
  const k = Object.keys(h).find((x) => x.toLowerCase() === name.toLowerCase());
  return k ? h[k] : undefined;
};

/** Verifies ACP's Signature header with the client's key under the merchant's algorithm policy. */
export async function verifyAcpRequest(req: AcpRequest, o: {
  key: Jwk; alg: string; allowed: readonly string[]; input?: SigningInput;
  /** Freshness window for Timestamp, seconds. Default 300. Set requireTimestamp false to skip. */
  maxSkew?: number; requireTimestamp?: boolean; now?: number;
}): Promise<AcpVerdict> {
  const sig = header(req.headers, "Signature");
  if (!sig) return { ok: false, reason: "signature_missing" };
  const ts = header(req.headers, "Timestamp") ?? null;
  if (o.requireTimestamp !== false) {
    if (!ts) return { ok: false, reason: "timestamp_missing" };
    const t = Date.parse(ts);
    if (!Number.isFinite(t)) return { ok: false, reason: "invalid_message" };
    if (Math.abs((o.now ?? Date.now()) - t) > (o.maxSkew ?? 300) * 1000) return { ok: false, reason: "stale" };
  }
  if (!o.allowed.includes(o.alg)) return { ok: false, reason: "alg_not_allowed" };
  let bytes: Uint8Array, s: Uint8Array;
  try {
    bytes = !o.input || o.input === "jcs" ? te.encode(jcs(req.body)) : o.input(req.body, ts);
    s = fromB64url(sig);
  } catch { return { ok: false, reason: "invalid_message" }; }
  if (!(await verifyJose(o.alg, o.key, bytes, s))) return { ok: false, reason: "bad_signature" };
  return { ok: true, alg: o.alg, jkt: jwkThumbprint(o.key), quantumSafe: !QUANTUM_VULNERABLE.has(o.alg), timestamp: ts };
}

export type AcpArtifact = "checkout_create" | "checkout_update" | "checkout_complete" | "delegate_payment" | "delegate_payment_response";

/**
 * Evidence for a verified ACP request or response. Links: the checkout session (hashed with the
 * merchant), and for delegate_payment the allowance's checkout_session_id, so the payment token
 * joins the checkout it was scoped to.
 */
export function acpEvidence(artifact: AcpArtifact, o: {
  merchant: string; apiVersion: string; body: unknown; verdict?: Extract<AcpVerdict, { ok: true }>;
  sessionId?: string; tokenId?: string; outcome?: string | null; role?: string;
}): Evidence {
  const b = (o.body ?? {}) as { allowance?: { checkout_session_id?: unknown }; id?: unknown; payment_data?: { token?: unknown; instrument?: { credential?: { token?: unknown } } } };
  // 2026-04-17 carries the token in instrument.credential; older releases had it directly on payment_data.
  const paid = b.payment_data?.instrument?.credential?.token ?? b.payment_data?.token;
  const session = o.sessionId ?? (typeof b.allowance?.checkout_session_id === "string" ? b.allowance.checkout_session_id : undefined);
  const token = o.tokenId
    ?? (artifact === "delegate_payment_response" && typeof b.id === "string" ? b.id : undefined)
    ?? (artifact === "checkout_complete" && typeof paid === "string" ? paid : undefined);
  return {
    v: 1, protocol: "acp", protocol_version: o.apiVersion, artifact,
    digest: sha256b64(jcs(o.body)),
    signatures: o.verdict ? [{ role: o.role ?? "agent", alg: o.verdict.alg, jkt: o.verdict.jkt, kid: null, result: "pass", quantum_safe: o.verdict.quantumSafe }] : [],
    links: {
      ...(session ? { session_ref: idRef(`acp:${o.merchant}:checkout_session`, session) } : {}),
      ...(token ? { payment_ref: idRef(`acp:${o.merchant}:payment_token`, token) } : {}),
    },
    outcome: o.outcome ?? null,
  };
}
