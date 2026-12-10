/**
 * WAG binding (draft-carleton-workload-authz-grant). A WAG access token says which agent
 * (iss + sub) the authorization server granted access to; a VERNOT signature says which key
 * wrote the message. checkWagCaller accepts a message only when both name the same agent, so a
 * leaked bearer token used with another key is refused. The signed message must also carry the
 * token's hash, so a signed message cannot be moved onto another token.
 * Replay of the message itself is refused by the VERNOT verifier before this runs.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import type { VerifyResult } from "./verifier";
import { b64url } from "./mcpEnvelope";

/** Signed metadata key holding base64url(SHA-256(access token)), like DPoP's `ath`. */
export const WAG_ATH_KEY = "wag_ath";

/** Claims from an access token you have ALREADY verified (signature, aud, iss keys) with your JOSE library. */
export interface WagClaims { iss: string; sub: string; exp: number }

/** issuer -> agent id (sub) -> key ids that agent signs with. Keep it in config, next to the issuer's JWKS. */
export type WagBindings = Record<string, Record<string, readonly string[]>>;

export type WagCheck =
  | { ok: true; iss: string; sub: string; keyId: string }
  | { ok: false; reason: "not_verified" | "bad_claims" | "untrusted_issuer" | "token_expired" | "no_binding" | "signer_not_agent" | "token_not_bound"; rejectReason?: string };

/** The value to put in signed metadata under WAG_ATH_KEY when sending with this token. */
export function wagTokenHash(accessToken: string): string {
  return b64url(sha256(new TextEncoder().encode(accessToken)));
}

const own = <T>(o: Record<string, T> | undefined, k: string): T | undefined =>
  o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;

/**
 * One call after verifyVernot (live mode): the message verified, the token's iss/sub are
 * well formed, trusted and unexpired, the signing key is bound to that agent, and the signed
 * metadata names this exact token. That binding is the expected sender check (spec 11.4), so
 * an ok result here is actionable. `nowMs` is epoch milliseconds; `exp` is JWT seconds.
 */
export function checkWagCaller(
  result: VerifyResult, claims: WagClaims, accessToken: string, bindings: WagBindings,
  opts: { trustedIssuers?: readonly string[]; nowMs?: number } = {},
): WagCheck {
  // The binding below is the expected sender check, so a live verify without `from` is enough here.
  if (!result.verified || result.mode !== "live") return { ok: false, reason: "not_verified", rejectReason: result.rejectReason ?? "not_actionable" };
  const { iss, sub, exp } = claims ?? ({} as WagClaims);
  if (typeof iss !== "string" || !iss || typeof sub !== "string" || !sub || sub.length > 1024) return { ok: false, reason: "bad_claims" };
  if (opts.trustedIssuers && !opts.trustedIssuers.includes(iss)) return { ok: false, reason: "untrusted_issuer" };
  if (typeof accessToken !== "string" || !accessToken) return { ok: false, reason: "bad_claims" };
  if (typeof exp !== "number" || !Number.isFinite(exp) || exp * 1000 <= (opts.nowMs ?? Date.now())) return { ok: false, reason: "token_expired" };
  const keys = own(own(bindings, iss), sub);
  if (!keys || keys.length === 0) return { ok: false, reason: "no_binding" };
  if (!keys.includes(result.keyId)) return { ok: false, reason: "signer_not_agent" };
  if (result.msg.metadata?.[WAG_ATH_KEY] !== wagTokenHash(accessToken)) {
    return { ok: false, reason: "token_not_bound" };
  }
  return { ok: true, iss, sub, keyId: result.keyId };
}
