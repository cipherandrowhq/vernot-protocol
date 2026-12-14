/**
 * Blind stamping (spec 10.4.1): the stamp service gets the signer's key_id, the ML-DSA
 * message representative mu (64 bytes, FIPS 204) and the signature, never the message.
 *
 * mu = SHAKE256(SHAKE256(pk, 64) || M', 64) is a collision-resistant digest of the signed
 * bytes, and an ML-DSA signature verifies from mu alone. So the attester can check that
 * the key signed this mu, and anyone holding the wire can recompute mu and match it.
 *
 * request = 0xB1 || version (0x11 NQ2 | 0x12 NQ3) || key_id (32) || mu (64) || sig (2420)
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "../../lib/hex";
import { VERSION } from "../codebook";
import { ML_DSA44_SIG_SIZE, KEY_ID_SIZE, NQ2_SIG_CONTEXT, NQ3_SIG_CONTEXT } from "../encoderNQ";
import { externalMu, externalMuPrehashSha256, verifyMu, MU_BYTES } from "../kms/mlDsaSigner";

export const BLIND_REQUEST = 0xb1;
export const BLIND_RULE_SET = "vernot-blind@1";
export const BLIND_REQUEST_SIZE = 2 + KEY_ID_SIZE + MU_BYTES + ML_DSA44_SIG_SIZE;

export interface BlindParts {
  version: number;
  /** NQ2 or NQ3. */
  format: "NQ2" | "NQ3";
  keyId: string;
  mu: Uint8Array;
  signature: Uint8Array;
}

const FORMATS: Record<number, { format: "NQ2" | "NQ3"; mu: (pk: Uint8Array, m: Uint8Array) => Uint8Array }> = {
  [VERSION.NQ2]: { format: "NQ2", mu: (pk, m) => externalMu(pk, m, NQ2_SIG_CONTEXT) },
  [VERSION.NQ3]: { format: "NQ3", mu: (pk, m) => externalMuPrehashSha256(pk, m, NQ3_SIG_CONTEXT) },
};

/** True when `b` is a blind stamp request rather than a wire. */
export const isBlindRequest = (b: Uint8Array): boolean => b[0] === BLIND_REQUEST;

/** Offset of the message id's first byte in an NQ2 / NQ3 wire: version, type, confidence (2). */
const ID_AT = 4;

/**
 * True when the wire's message id uses the 7-byte compact form (prefix byte + 48 bits). mu is
 * guessable when the message is, so a compact id must not be stamped blind (spec 10.4.1).
 */
export const hasCompactId = (wire: Uint8Array): boolean => wire.length > ID_AT && wire[ID_AT] !== 0;

/**
 * Builds the blind request for an NQ2 or NQ3 wire. Needs the signer's public key (mu binds
 * it). Throws unless the wire's key_id is SHA-256 of that key. Refuses a wire whose message id
 * is in the 7-byte compact form (blind_low_entropy_id): spec 10.4.1 requires at least 96 CSPRNG
 * bits in the id of a blind-stamped message (the SDK's default ids carry 128).
 */
export function blindStampRequest(wire: Uint8Array, signerPublicKey: Uint8Array): Uint8Array {
  if (FORMATS[wire[0]] && hasCompactId(wire)) {
    throw new Error("blind_low_entropy_id: a compact (48-bit) message id must not be stamped blind; use a random 128-bit id");
  }
  return blindRequestOf(wire, signerPublicKey);
}

/**
 * The blind request for a wire, with no id check. Verifiers use it to rebuild the request a
 * receipt was made for, so receipts issued before the id rule still check.
 */
export function blindRequestOf(wire: Uint8Array, signerPublicKey: Uint8Array): Uint8Array {
  const mode = FORMATS[wire[0]];
  if (!mode) throw new Error("blind_unsupported_format: blind stamping takes NQ2 or NQ3 wires");
  const sigStart = wire.length - ML_DSA44_SIG_SIZE;
  const kidStart = sigStart - KEY_ID_SIZE;
  if (kidStart - KEY_ID_SIZE < 4) throw new Error("truncated");
  const keyId = wire.slice(kidStart, sigStart);
  if (bytesToHex(sha256(signerPublicKey)) !== bytesToHex(keyId)) throw new Error("key_mismatch");
  const mu = mode.mu(signerPublicKey, wire.slice(0, sigStart));
  const out = new Uint8Array(BLIND_REQUEST_SIZE);
  out[0] = BLIND_REQUEST;
  out[1] = wire[0];
  out.set(keyId, 2);
  out.set(mu, 2 + KEY_ID_SIZE);
  out.set(wire.slice(sigStart), 2 + KEY_ID_SIZE + MU_BYTES);
  return out;
}

export function parseBlindRequest(b: Uint8Array): BlindParts {
  if (b[0] !== BLIND_REQUEST) throw new Error("unknown_version");
  if (b.length !== BLIND_REQUEST_SIZE) throw new Error("truncated");
  const mode = FORMATS[b[1]];
  if (!mode) throw new Error("blind_unsupported_format");
  return {
    version: b[1], format: mode.format, keyId: bytesToHex(b.slice(2, 2 + KEY_ID_SIZE)),
    mu: b.slice(2 + KEY_ID_SIZE, 2 + KEY_ID_SIZE + MU_BYTES), signature: b.slice(2 + KEY_ID_SIZE + MU_BYTES),
  };
}

/** The attestation's message_sha256 in blind mode: SHA-256 of mu. */
export const blindDigestHex = (mu: Uint8Array): string => bytesToHex(sha256(mu));

/** Checks the signature in a blind request against the signer's key. Returns an error code or null. */
export function blindSignatureFault(p: BlindParts, signerPublicKey: Uint8Array): string | null {
  if (bytesToHex(sha256(signerPublicKey)) !== p.keyId) return "key_mismatch";
  return verifyMu(p.signature, p.mu, signerPublicKey) ? null : "bad_signature";
}

/**
 * What the stamp service decides for a blind request under the signer's key: "ok", or the
 * error code (unknown_version, truncated, blind_unsupported_format, key_mismatch, bad_signature).
 * Used by test-vectors/vernot-blind-negative.json.
 */
export function checkBlindRequest(request: Uint8Array, signerPublicKey: Uint8Array): string {
  let p: BlindParts;
  try { p = parseBlindRequest(request); } catch (e) { return (e as Error).message.split(":")[0]; }
  return blindSignatureFault(p, signerPublicKey) ?? "ok";
}

/**
 * Account stamp policy (spec 10.4.1): "blind_only" (default, hashes only: the service never
 * receives message content), or the opt ins "any" and "full_only".
 */
export type StampModePolicy = "any" | "blind_only" | "full_only";

/** The policy an account without a stored choice gets: hashes only. */
export const DEFAULT_STAMP_MODE: StampModePolicy = "blind_only";

/**
 * Accounts created before hashes-only became the default (0.2.0) keep accepting both kinds until
 * an owner chooses, so the published 0.1.0 SDK, which sends full stamps, keeps working for them.
 * The release PR moves this to the 0.2.0 publish time.
 */
export const BLIND_DEFAULT_SINCE = "2026-12-10T12:00:00Z";

/** The policy for an account with no stored choice: "any" if it predates the blind default, else hashes only. */
export function defaultStampModeFor(createdAt: string | undefined): StampModePolicy {
  const t = createdAt === undefined ? NaN : Date.parse(createdAt);
  return Number.isFinite(t) && t < Date.parse(BLIND_DEFAULT_SINCE) ? "any" : DEFAULT_STAMP_MODE;
}

/** The stamp route's refusal for a request under an account's policy, or null when allowed. */
export function stampModeRefusal(policy: StampModePolicy | undefined, blind: boolean): "blind_required" | "full_required" | null {
  policy ??= DEFAULT_STAMP_MODE;
  if (policy === "blind_only" && !blind) return "blind_required";
  if (policy === "full_only" && blind) return "full_required";
  return null;
}
