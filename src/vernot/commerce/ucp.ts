/**
 * UCP (Universal Commerce Protocol) binding, as a vendor capability under UCP's
 * reverse-domain namespace rules: `dev.vernot.commerce.evidence` (from VERNOT_DOMAIN), extending
 * `dev.ucp.shopping.checkout`. A vendor namespace needs no approval from the UCP body.
 *
 * What it adds to a checkout response, beside AP2's `ap2.merchant_authorization` (ES256 detached
 * JWS over JCS of the checkout without `ap2`):
 *   vernot.cosignature  a VERNOT SJ1 signature (ML-DSA-44, or ML-DSA-44 + Ed25519 per RFC 10073)
 *                       over the same checkout without `ap2` and `vernot`.
 *   vernot.receipt      optional: where the evidence record for this checkout is logged.
 *
 * Order matters: the merchant cosigns first, then signs merchant_authorization, so the ES256
 * signature also covers the cosignature. A verifier that only knows ES256 ignores `vernot`.
 */
import type { VernotJ } from "../core";
import { jcs } from "../jcs";
import { NQ2_BROADCAST } from "../encoderNQ";
import { signJ, verifySignedJ, type SignedJ, type SjSigner } from "../signedJ";
import type { KeyResolver } from "../verifier";
import { b64url, hashAscii, parseCompactJws, sha256b64, signCompactJws, verifyJws, type JoseSigner, type Jwk, type JwsVerdict } from "./jose";
import { EVIDENCE_TYPE, idRef, reverseDomain, VERNOT_DOMAIN, type Evidence, type SignatureCheck } from "./evidence";

export const UCP_CAPABILITY = `${reverseDomain()}.commerce.evidence`;
export const UCP_EXTENDS = "dev.ucp.shopping.checkout";
export const UCP_COSIGN_CTX = "vernot-ucp-checkout/1";
/** UCP requires verifiers to accept ES256; AP2 v0.2 limits merchant_authorization to ECDSA. */
export const UCP_AP2_ALGS = ["ES256", "ES384", "ES512"] as const;

const te = new TextEncoder();

/** Capability entry for `/.well-known/ucp`. The spec and schema URLs must sit on VERNOT_DOMAIN (namespace authority). */
export function ucpCapability(version: string, config: { log?: string; algs?: string[] } = {}) {
  return {
    [UCP_CAPABILITY]: [{
      version,
      spec: `https://${VERNOT_DOMAIN}/ucp/commerce-evidence`,
      schema: `https://${VERNOT_DOMAIN}/ucp/schemas/commerce_evidence.json`,
      extends: UCP_EXTENDS,
      config: { cosign_algs: config.algs ?? ["ML-DSA-44", "MLDSA44-Ed25519"], ...(config.log ? { log: config.log } : {}) },
    }],
  };
}

type Checkout = Record<string, unknown> & { id?: unknown; ap2?: Record<string, unknown>; vernot?: Record<string, unknown> };

const without = (o: Checkout, ...keys: string[]): Record<string, unknown> => {
  const c: Record<string, unknown> = { ...o };
  for (const k of keys) delete c[k];
  return c;
};

/** Exactly what ap2.merchant_authorization signs (UCP AP2 Mandates extension, "Signature Computation"). */
export const merchantPayload = (checkout: Checkout): Uint8Array => te.encode(jcs(without(checkout, "ap2")));
/** What the VERNOT cosignature covers: the checkout without `ap2` and without `vernot` itself. */
export const cosignPayload = (checkout: Checkout): string => jcs(without(checkout, "ap2", "vernot"));

/**
 * The Checkout JWT for AP2's `checkout_jwt`, read as the detached merchant_authorization with
 * its payload put back. UCP does not spell this out; this is our reading, and it is what links
 * a UCP checkout record to the AP2 mandates that hash it.
 */
export function ucpCheckoutJwt(checkout: Checkout): string {
  const ma = checkout.ap2?.merchant_authorization;
  if (typeof ma !== "string") throw new Error("invalid_message: no merchant_authorization");
  const [h, empty, s] = ma.split(".");
  if (empty !== "" || !h || !s) throw new Error("invalid_message: merchant_authorization is not detached");
  return `${h}.${b64url(merchantPayload(checkout))}.${s}`;
}

/** Verifies ap2.merchant_authorization against the business profile's `keys[]`. */
export async function verifyMerchantAuthorization(checkout: Checkout, keys: Jwk[], allowed: readonly string[] = UCP_AP2_ALGS): Promise<JwsVerdict> {
  const ma = checkout.ap2?.merchant_authorization;
  if (typeof ma !== "string") return { ok: false, reason: "invalid_message" };
  let jws;
  try { jws = parseCompactJws(ma, merchantPayload(checkout)); } catch { return { ok: false, reason: "invalid_message" }; }
  if (!ma.includes("..")) return { ok: false, reason: "invalid_message" };
  return verifyJws(jws, allowed, (h) => keys.find((k) => typeof h.kid === "string" && k.kid === h.kid) ?? null);
}

function cosignMessage(checkout: Checkout, timestamp: string): VernotJ {
  const id = typeof checkout.id === "string" ? checkout.id : "";
  return {
    id: `ucp_${sha256b64(`${id}|${timestamp}`).slice(0, 32)}`, type: EVIDENCE_TYPE,
    content: jcs({ ctx: UCP_COSIGN_CTX, checkout_sha256: sha256b64(cosignPayload(checkout)) }),
    confidence: null, metadata: { vernot_ext: UCP_CAPABILITY }, timestamp, signature: "",
  };
}

/**
 * Business side: cosign with VERNOT, then sign merchant_authorization with the existing
 * ES256 key. Returns a new checkout object; the input is not changed.
 */
export async function signCheckout(checkout: Checkout, o: { merchant: JoseSigner; vernot: SjSigner; receipt?: string; timestamp?: string }): Promise<Checkout> {
  const base = without(checkout, "ap2", "vernot") as Checkout;
  const cosignature = await signJ(cosignMessage(base, o.timestamp ?? new Date().toISOString()), o.vernot, NQ2_BROADCAST);
  const withV: Checkout = { ...base, vernot: { version: 1, cosignature, ...(o.receipt ? { receipt: o.receipt } : {}) } };
  const merchant_authorization = await signCompactJws(o.merchant, {}, merchantPayload(withV), true);
  return { ...withV, ap2: { ...(checkout.ap2 ?? {}), merchant_authorization } };
}

export type CosignVerdict = { ok: true; alg: string; keyId: string } | { ok: false; reason: string };

/** Platform side: checks vernot.cosignature over this checkout. Archive mode: a checkout may be fetched again. */
export async function verifyCosignature(checkout: Checkout, resolver: KeyResolver): Promise<CosignVerdict> {
  const env = checkout.vernot?.cosignature as SignedJ | undefined;
  if (!env) return { ok: false, reason: "cosignature_missing" };
  const v = await verifySignedJ(env, { mode: "archive", resolver, acceptBroadcast: true });
  if (!v.verified) return { ok: false, reason: v.rejectReason ?? "bad_signature" };
  let c: { ctx?: unknown; checkout_sha256?: unknown };
  try { c = JSON.parse(v.msg.content); } catch { return { ok: false, reason: "invalid_message" }; }
  if (c.ctx !== UCP_COSIGN_CTX || v.msg.metadata.vernot_ext !== UCP_CAPABILITY) return { ok: false, reason: "wrong_context" };
  if (c.checkout_sha256 !== sha256b64(cosignPayload(checkout))) return { ok: false, reason: "checkout_mismatch" };
  return { ok: true, alg: env.alg, keyId: v.keyId };
}

/**
 * Both checks, under the session rule this capability sets: once negotiated, a checkout
 * without a valid cosignature is refused, so stripping it cannot downgrade the session to
 * ES256 alone (UCP accepts a request when any one signature verifies; this does not).
 */
export async function verifyCheckout(checkout: Checkout, o: { keys: Jwk[]; resolver: KeyResolver; negotiated: boolean; allowed?: readonly string[] }) {
  const merchant = await verifyMerchantAuthorization(checkout, o.keys, o.allowed);
  const cosign = checkout.vernot ? await verifyCosignature(checkout, o.resolver) : ({ ok: false, reason: "cosignature_missing" } as CosignVerdict);
  const ok = merchant.ok && (cosign.ok || (!o.negotiated && !checkout.vernot));
  return { ok, merchant, cosign };
}

/** Evidence record for a checkout the platform verified. Links to AP2 by checkout_hash. */
export function checkoutEvidence(checkout: Checkout, merchantOrigin: string, ucpVersion: string, merchant: Extract<JwsVerdict, { ok: true }>, cosign: CosignVerdict): Evidence {
  const signatures: SignatureCheck[] = [{ role: "merchant", alg: merchant.alg, jkt: merchant.thumbprint, kid: merchant.kid, result: "pass", quantum_safe: merchant.quantumSafe }];
  if (cosign.ok) signatures.push({ role: "merchant", alg: cosign.alg, jkt: `vernot:${cosign.keyId}`, kid: cosign.keyId, result: "pass", quantum_safe: true });
  const id = typeof checkout.id === "string" ? checkout.id : null;
  return {
    v: 1, protocol: "ucp", protocol_version: ucpVersion, artifact: "checkout",
    digest: sha256b64(jcs(checkout)), signatures,
    links: { checkout_hash: hashAscii(ucpCheckoutJwt(checkout)), ...(id ? { checkout_ref: idRef(`ucp:${merchantOrigin}:checkout`, id) } : {}) },
    outcome: typeof checkout.status === "string" ? checkout.status : null,
  };
}
