/**
 * SPIFFE binding. mTLS says which workload is on the connection; a VERNOT signature says which
 * key wrote the message. checkSpiffeCaller accepts a message only when both name the same
 * workload, so a stolen key used from another workload, or a real workload relaying text it
 * did not sign, is refused.
 */
import type { VerifyResult } from "./verifier";

export interface SpiffeId { trustDomain: string; path: string }

/** Parses spiffe://<trust domain>/<path>. Null for anything else (ports, userinfo, query, empty segments). */
export function parseSpiffeId(s: unknown): SpiffeId | null {
  if (typeof s !== "string" || s.length > 2048) return null;
  const m = /^spiffe:\/\/([a-z0-9._-]+)(\/[A-Za-z0-9._~!$&'()*+,;=:@%-]+(?:\/[A-Za-z0-9._~!$&'()*+,;=:@%-]+)*)?$/.exec(s);
  if (!m) return null;
  const path = m[2] ?? "";
  if (path.split("/").some((seg) => seg === "." || seg === "..")) return null;
  return { trustDomain: m[1], path };
}

/** SPIFFE ID -> key ids that workload signs with. Keep it in config, next to the SPIFFE trust bundle. */
export type SpiffeBindings = Record<string, readonly string[]> | Map<string, readonly string[]>;

export type SpiffeCheck =
  | { ok: true; spiffeId: string; keyId: string }
  | { ok: false; reason: "not_verified" | "bad_spiffe_id" | "untrusted_domain" | "no_binding" | "signer_not_caller"; rejectReason?: string };

/**
 * One call after verifyVernot: the message verified, the caller's SPIFFE ID (from the mTLS peer
 * certificate, never from the message) is well formed and in a trusted domain, and the signing
 * key is one of that workload's bound keys.
 */
export function checkSpiffeCaller(
  result: VerifyResult, peerSpiffeId: string, bindings: SpiffeBindings, opts: { trustDomains?: readonly string[] } = {},
): SpiffeCheck {
  if (!result.verified) return { ok: false, reason: "not_verified", rejectReason: result.rejectReason };
  const id = parseSpiffeId(peerSpiffeId);
  if (!id) return { ok: false, reason: "bad_spiffe_id" };
  if (opts.trustDomains && !opts.trustDomains.includes(id.trustDomain)) return { ok: false, reason: "untrusted_domain" };
  const keys = bindings instanceof Map ? bindings.get(peerSpiffeId) : Object.prototype.hasOwnProperty.call(bindings, peerSpiffeId) ? bindings[peerSpiffeId] : undefined;
  if (!keys || keys.length === 0) return { ok: false, reason: "no_binding" };
  if (!keys.includes(result.keyId)) return { ok: false, reason: "signer_not_caller" };
  return { ok: true, spiffeId: peerSpiffeId, keyId: result.keyId };
}
