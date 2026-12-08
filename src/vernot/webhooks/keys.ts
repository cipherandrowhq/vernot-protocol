/**
 * Keys for VERNOT signed webhooks and HTTP API signatures.
 *
 * ml-dsa-44 is the quantum-safe signature. ed25519 is the classical half of a hybrid:
 * a sender may sign with both, and a receiver may require both.
 * key id = hex SHA-256 of the raw public key, as in the VERNOT registry.
 */
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "../../lib/hex";
import { b64, unb64 } from "./encoding";

export type SigAlg = "ml-dsa-44" | "ed25519";
export const PQ_ALG: SigAlg = "ml-dsa-44";

/** A sender's private signing key. Never leaves the sender. */
export interface SigningKey { alg: SigAlg; keyId: string; secretKey: Uint8Array; publicKey: Uint8Array }

/** One public key as a sender publishes it (key set document, spec draft section "Key discovery"). */
export interface PublicKeyEntry {
  kid: string;
  alg: SigAlg;
  /** Standard base64 of the raw public key. */
  public_key: string;
  /** ISO times. A signature timestamped outside [not_before, not_after) is refused. */
  not_before?: string;
  not_after?: string;
  /** "retiring": still valid, a replacement is live. "revoked": never accepted. */
  status?: "active" | "retiring" | "revoked";
}

export interface KeySet { keys: PublicKeyEntry[] }

/** A public key ready to verify with. */
export interface TrustedKey { alg: SigAlg; keyId: string; publicKey: Uint8Array; notBeforeMs?: number; notAfterMs?: number }

export const ML_DSA44_PK_BYTES = 1312;
export const ML_DSA44_SIG_BYTES = 2420;
export const ED25519_PK_BYTES = 32;
export const ED25519_SIG_BYTES = 64;

export const keyIdOf = (publicKey: Uint8Array): string => bytesToHex(sha256(publicKey));

export function generateSigningKey(alg: SigAlg = PQ_ALG, seed?: Uint8Array): SigningKey {
  if (alg === "ml-dsa-44") {
    const k = ml_dsa44.keygen(seed);
    return { alg, keyId: keyIdOf(k.publicKey), secretKey: k.secretKey, publicKey: k.publicKey };
  }
  if (alg === "ed25519") {
    const secretKey = seed ?? ed25519.utils.randomSecretKey();
    const publicKey = ed25519.getPublicKey(secretKey);
    return { alg, keyId: keyIdOf(publicKey), secretKey, publicKey };
  }
  throw new Error(`unknown_alg: ${String(alg)}`);
}

export function publicEntry(k: SigningKey | TrustedKey, extra: Omit<PublicKeyEntry, "kid" | "alg" | "public_key"> = {}): PublicKeyEntry {
  return { kid: k.keyId, alg: k.alg, public_key: b64(k.publicKey), ...extra };
}

const KID_RE = /^[0-9a-f]{64}$/;

/**
 * Turns a fetched or pinned key set into keys to verify with. Drops revoked keys and refuses
 * malformed ones outright (a bad entry means the document is wrong, not that one key is).
 */
export function trustKeySet(set: KeySet): TrustedKey[] {
  if (!set || !Array.isArray(set.keys)) throw new Error("invalid_key_set");
  const out: TrustedKey[] = [];
  for (const e of set.keys) {
    if (!e || (e.alg !== "ml-dsa-44" && e.alg !== "ed25519")) throw new Error("invalid_key_set: alg");
    if (typeof e.kid !== "string" || !KID_RE.test(e.kid)) throw new Error("invalid_key_set: kid");
    const pk = unb64(e.public_key);
    const want = e.alg === "ml-dsa-44" ? ML_DSA44_PK_BYTES : ED25519_PK_BYTES;
    if (!pk || pk.length !== want) throw new Error("invalid_key_set: public_key");
    if (keyIdOf(pk) !== e.kid) throw new Error("invalid_key_set: kid does not match public_key");
    if (e.status === "revoked") continue;
    const nb = e.not_before === undefined ? undefined : Date.parse(e.not_before);
    const na = e.not_after === undefined ? undefined : Date.parse(e.not_after);
    if ((nb !== undefined && !Number.isFinite(nb)) || (na !== undefined && !Number.isFinite(na))) throw new Error("invalid_key_set: dates");
    out.push({ alg: e.alg, keyId: e.kid, publicKey: pk, notBeforeMs: nb, notAfterMs: na });
  }
  return out;
}

/** True when the key may verify a signature made at atMs. */
export const keyValidAt = (k: TrustedKey, atMs: number): boolean =>
  (k.notBeforeMs === undefined || atMs >= k.notBeforeMs) && (k.notAfterMs === undefined || atMs < k.notAfterMs);

export function signRaw(k: SigningKey, msg: Uint8Array, context?: Uint8Array): Uint8Array {
  if (k.alg === "ml-dsa-44") return ml_dsa44.sign(msg, k.secretKey, context ? { context } : undefined);
  return ed25519.sign(msg, k.secretKey);
}

export function verifyRaw(k: TrustedKey, sig: Uint8Array, msg: Uint8Array, context?: Uint8Array): boolean {
  try {
    if (k.alg === "ml-dsa-44") {
      return sig.length === ML_DSA44_SIG_BYTES && ml_dsa44.verify(sig, msg, k.publicKey, context ? { context } : undefined);
    }
    return sig.length === ED25519_SIG_BYTES && ed25519.verify(sig, msg, k.publicKey);
  } catch {
    return false;
  }
}
