/**
 * AP2 (Agent Payments Protocol v0.2) binding.
 *
 * Takes the artifacts AP2 already defines (Checkout Mandate and Payment Mandate presentations,
 * the merchant-signed Checkout JWT, Checkout and Payment Receipts), verifies their signatures
 * with whatever algorithm they use, and turns each into a commerce evidence record. AP2 leaves
 * dispute evidence retention and retrieval out of scope (specification.md, "Dispute
 * Evidence") and asks verifiers to catch an open mandate used twice; the receipt log and
 * EvidenceIndex cover both without changing a byte of AP2.
 */
import { hashAscii, parseCompactJws, sha256b64, verifyJws, type Jwk } from "./jose";
import { hopObjects, verifyChain, splitChain, sdHash, type ChainOptions, type VerifiedHop } from "./sdjwt";
import { idRef, type Evidence, type SignatureCheck } from "./evidence";

export const AP2_VERSION = "0.2";
export const VCT = {
  checkout: "mandate.checkout.1",
  checkoutOpen: "mandate.checkout.open.1",
  payment: "mandate.payment.1",
  paymentOpen: "mandate.payment.open.1",
} as const;

/** AP2 v0.2 examples and SDK sign with ES256; keep the list open for what AP2 adds later. */
export const AP2_DEFAULT_ALGS = ["ES256", "ES384", "ES512"] as const;

const findVct = (hops: VerifiedHop[], vct: string): { hop: number; item: Record<string, unknown> } | null => {
  for (let i = hops.length - 1; i >= 0; i--) {
    for (const o of hopObjects(hops[i].claims)) if (o.vct === vct) return { hop: i, item: o };
  }
  return null;
};

/**
 * The two ways AP2 v0.2 names a closed mandate in a receipt `reference`. The SDK uses SHA-256
 * of the closed mandate's issuer JWT (mandate.py get_closed_mandate_jwt); the spec text says a
 * hash over the final SD-JWT computed like sd_hash (agent_authorization.md). They differ, so a
 * verifier accepts either and the record keeps the SDK form, which survives re-disclosure.
 */
export function closedMandateRefs(presentation: string): { sdk: string; spec: string } {
  const hops = splitChain(presentation);
  const leaf = hops[hops.length - 1];
  return { sdk: hashAscii(leaf.issuerJwt), spec: sdHash(leaf) };
}

const sigCheck = (role: string, v: VerifiedHop["sig"]): SignatureCheck =>
  ({ role, alg: v.alg, jkt: v.thumbprint, kid: v.kid, result: "pass", quantum_safe: v.quantumSafe });

export interface MandateOptions extends ChainOptions {
  kind: "checkout" | "payment";
  /** Key for the merchant's Checkout JWT. If given, its signature is checked and recorded. */
  merchantKey?: (header: Record<string, unknown>) => Promise<Jwk | null> | Jwk | null;
}

export type MandateEvidence =
  | { ok: true; evidence: Evidence; closed: Record<string, unknown>; open: Record<string, unknown> | null }
  | { ok: false; reason: string; hop?: number };

/** Verifies a Checkout or Payment Mandate presentation and describes it as evidence. */
export async function mandateEvidence(presentation: string, o: MandateOptions): Promise<MandateEvidence> {
  const chain = await verifyChain(presentation, o);
  if (!chain.ok) return { ok: false, reason: chain.reason, hop: chain.hop };
  const hops = chain.hops;
  const closedVct = o.kind === "checkout" ? VCT.checkout : VCT.payment;
  const openVct = o.kind === "checkout" ? VCT.checkoutOpen : VCT.paymentOpen;
  const closed = findVct(hops, closedVct);
  if (!closed || closed.hop !== hops.length - 1) return { ok: false, reason: "closed_mandate_missing" };
  const open = findVct(hops, openVct);
  if (hops.length > 1 && !open) return { ok: false, reason: "open_mandate_missing" };

  const sdAlg = hops[closed.hop].token.payload._sd_alg;
  const signatures = hops.map((h, i) => sigCheck(i === 0 ? "user" : "agent", h.sig));
  let checkoutHash: string;
  if (o.kind === "checkout") {
    const jwt = closed.item.checkout_jwt, h = closed.item.checkout_hash;
    if (typeof jwt !== "string" || typeof h !== "string") return { ok: false, reason: "checkout_jwt_missing" };
    if (hashAscii(jwt, sdAlg) !== h) return { ok: false, reason: "checkout_hash_mismatch" };
    if (o.merchantKey) {
      const v = await verifyJws(parseCompactJws(jwt), o.allowedAlgs, o.merchantKey);
      if (!v.ok) return { ok: false, reason: `merchant_${v.reason}` };
      signatures.push(sigCheck("merchant", v));
    }
    checkoutHash = h;
  } else {
    const t = closed.item.transaction_id;
    if (typeof t !== "string") return { ok: false, reason: "transaction_id_missing" };
    checkoutHash = t;
  }
  const refs = closedMandateRefs(presentation);
  const evidence: Evidence = {
    v: 1, protocol: "ap2", protocol_version: AP2_VERSION,
    artifact: `${o.kind}_mandate`, digest: sha256b64(presentation), signatures,
    links: {
      checkout_hash: checkoutHash,
      ...(o.kind === "payment" ? { transaction_id: checkoutHash } : {}),
      closed_mandate: refs.sdk,
      ...(open ? { open_mandate: hops[0].issuerJwtHash } : {}),
    },
    outcome: null,
  };
  return { ok: true, evidence, closed: closed.item, open: open?.item ?? null };
}

export interface ReceiptOptions {
  kind: "checkout" | "payment";
  allowedAlgs: readonly string[];
  issuerKey: (header: Record<string, unknown>) => Promise<Jwk | null> | Jwk | null;
  /** The closed mandate presentation this receipt answers, when the caller holds it. */
  presentation?: string;
}

export type ReceiptEvidence =
  | { ok: true; evidence: Evidence; claims: Record<string, unknown>; referenceForm: "sdk" | "spec" | "unchecked" }
  | { ok: false; reason: string };

/** Verifies a Checkout or Payment Receipt JWT (signed by the merchant or processor) and describes it. */
export async function receiptEvidence(receiptJwt: string, o: ReceiptOptions): Promise<ReceiptEvidence> {
  let jws;
  try { jws = parseCompactJws(receiptJwt); } catch { return { ok: false, reason: "invalid_message" }; }
  const v = await verifyJws(jws, o.allowedAlgs, o.issuerKey);
  if (!v.ok) return { ok: false, reason: v.reason };
  const c = jws.payload!;
  const status = typeof c.status === "string" ? c.status : typeof c.result === "string" ? c.result : null;
  if (!status || typeof c.reference !== "string" || typeof c.iss !== "string") return { ok: false, reason: "invalid_message" };
  const outcome = status.toLowerCase();
  if (outcome !== "success" && outcome !== "error") return { ok: false, reason: "invalid_message" };
  let reference = c.reference;
  let referenceForm: "sdk" | "spec" | "unchecked" = "unchecked";
  if (o.presentation) {
    const refs = closedMandateRefs(o.presentation);
    if (reference === refs.sdk) referenceForm = "sdk";
    else if (reference === refs.spec) { referenceForm = "spec"; reference = refs.sdk; }
    else return { ok: false, reason: "reference_mismatch" };
  }
  const iss = c.iss;
  const evidence: Evidence = {
    v: 1, protocol: "ap2", protocol_version: AP2_VERSION,
    artifact: `${o.kind}_receipt`, digest: sha256b64(receiptJwt),
    signatures: [{ role: o.kind === "checkout" ? "merchant" : "processor", alg: v.alg, jkt: v.thumbprint, kid: v.kid, result: "pass", quantum_safe: v.quantumSafe }],
    links: {
      receipt_reference: reference,
      ...(o.presentation && referenceForm !== "unchecked" ? { closed_mandate: reference } : {}),
      ...(typeof c.order_id === "string" ? { order_ref: idRef(`ap2:${iss}:order`, c.order_id) } : {}),
      ...(typeof c.payment_id === "string" ? { payment_ref: idRef(`ap2:${iss}:payment`, c.payment_id) } : {}),
    },
    outcome,
  };
  return { ok: true, evidence, claims: c, referenceForm };
}
