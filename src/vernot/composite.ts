/**
 * Composite ML-DSA-44 + Ed25519 signatures, id-MLDSA44-Ed25519-SHA512 (RFC 10073).
 * A signature is valid only when both components verify, so it holds while either
 * ML-DSA-44 or Ed25519 is unbroken. Used by signed VERNOT-J (spec 6.6).
 */
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha512 } from "@noble/hashes/sha2.js";

const te = new TextEncoder();

/** RFC 10073 Section 2.2 Prefix: ASCII "CompositeAlgorithmSignatures2025". */
export const COMPOSITE_PREFIX = te.encode("CompositeAlgorithmSignatures2025");
/** RFC 10073 Section 6 Label for id-MLDSA44-Ed25519-SHA512. */
export const COMPOSITE_LABEL = te.encode("COMPSIG-MLDSA44-Ed25519-SHA512");
export const COMPOSITE_OID = "1.3.6.1.5.5.7.6.39";

export const MLDSA44_PK = 1312;
export const MLDSA44_SIG = 2420;
export const COMPOSITE_PK_SIZE = MLDSA44_PK + 32; // 1344
export const COMPOSITE_SK_SIZE = 32 + 32; // ML-DSA seed || Ed25519 private key
export const COMPOSITE_SIG_SIZE = MLDSA44_SIG + 64; // 2484

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** M' = Prefix || Label || len(ctx) || ctx || SHA512(M). */
export function compositeMPrime(msg: Uint8Array, ctx: Uint8Array = new Uint8Array(0)): Uint8Array {
  if (ctx.length > 255) throw new RangeError("composite: ctx longer than 255 bytes");
  return concat(COMPOSITE_PREFIX, COMPOSITE_LABEL, Uint8Array.of(ctx.length), ctx, sha512(msg));
}

export interface CompositeKeyPair { publicKey: Uint8Array; secretKey: Uint8Array }

/** Key pair from an optional 64-byte seed (ML-DSA seed || Ed25519 seed). */
export function compositeKeygen(seed?: Uint8Array): CompositeKeyPair {
  const s = seed ?? crypto.getRandomValues(new Uint8Array(64));
  if (s.length !== 64) throw new RangeError("composite: seed must be 64 bytes");
  const mldsaSeed = s.slice(0, 32);
  const edSk = s.slice(32, 64);
  const { publicKey: mPk } = ml_dsa44.keygen(mldsaSeed);
  return { publicKey: concat(mPk, ed25519.getPublicKey(edSk)), secretKey: concat(mldsaSeed, edSk) };
}

/** The composite public key for a composite secret key. */
export function compositePublicKey(secretKey: Uint8Array): Uint8Array {
  if (secretKey.length !== COMPOSITE_SK_SIZE) throw new RangeError("composite: secret key must be 64 bytes");
  return compositeKeygen(secretKey).publicKey;
}

/** RFC 10073 Section 3.2. ML-DSA is hedged (randomised); Ed25519 is deterministic. */
export function compositeSign(msg: Uint8Array, secretKey: Uint8Array, ctx?: Uint8Array): Uint8Array {
  if (secretKey.length !== COMPOSITE_SK_SIZE) throw new RangeError("composite: secret key must be 64 bytes");
  const mp = compositeMPrime(msg, ctx);
  const { secretKey: mSk } = ml_dsa44.keygen(secretKey.slice(0, 32));
  const mSig = ml_dsa44.sign(mp, mSk, { context: COMPOSITE_LABEL });
  const eSig = ed25519.sign(mp, secretKey.slice(32, 64));
  return concat(mSig, eSig);
}

/** RFC 10073 Section 3.3: true only when both components verify. Wrong lengths are false. */
export function compositeVerify(sig: Uint8Array, msg: Uint8Array, publicKey: Uint8Array, ctx?: Uint8Array): boolean {
  if (sig.length !== COMPOSITE_SIG_SIZE || publicKey.length !== COMPOSITE_PK_SIZE) return false;
  let mp: Uint8Array;
  try { mp = compositeMPrime(msg, ctx); } catch { return false; }
  // Run both checks; no early exit that leaks which component failed.
  let ok = true;
  try { ok = ml_dsa44.verify(sig.slice(0, MLDSA44_SIG), mp, publicKey.slice(0, MLDSA44_PK), { context: COMPOSITE_LABEL }) && ok; } catch { ok = false; }
  try { ok = ed25519.verify(sig.slice(MLDSA44_SIG), mp, publicKey.slice(MLDSA44_PK), { zip215: false }) && ok; } catch { ok = false; }
  return ok;
}
