/**
 * ML-DSA-44 signing where the secret key may live outside this process (a KMS or HSM).
 *
 * Every VERNOT signature carries a FIPS 204 context string, and some (NQ3) are HashML-DSA.
 * A KMS signs a 64-byte message representative mu (FIPS 204 Alg. 7 line 6) that we compute
 * here from the public key, the context and the message, so the KMS never needs to know
 * about contexts or pre-hashing and the signature is identical to a local one.
 */
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { shake256 } from "@noble/hashes/sha3.js";
import { sha256 } from "@noble/hashes/sha2.js";

export const MU_BYTES = 64;
const ML_DSA44_PK_BYTES = 1312;
/** DER OID of SHA-256 (2.16.840.1.101.3.4.2.1), the PH id in HashML-DSA (FIPS 204 Alg. 4). */
const SHA256_OID = new Uint8Array([0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01]);

/** An ML-DSA-44 key whose secret half may be remote. */
export interface MlDsa44KeySigner {
  readonly publicKey: Uint8Array;
  /** Short description for logs and errors, e.g. "aws-kms:alias/vernot-attester". Never a secret. */
  readonly label: string;
  /** Signs a 64-byte mu and returns a 2,420-byte ML-DSA-44 signature. */
  signMu(mu: Uint8Array): Promise<Uint8Array>;
}

function ctxBytes(ctx: Uint8Array | undefined): Uint8Array {
  const c = ctx ?? new Uint8Array(0);
  if (c.length > 255) throw new Error("ml-dsa: context longer than 255 bytes");
  return c;
}

function mu(publicKey: Uint8Array, prefix: Uint8Array, body: Uint8Array): Uint8Array {
  if (publicKey.length !== ML_DSA44_PK_BYTES) throw new Error("ml-dsa: public key must be 1312 bytes");
  const tr = shake256(publicKey, { dkLen: 64 });
  return shake256.create({ dkLen: MU_BYTES }).update(tr).update(prefix).update(body).digest();
}

/** mu for pure ML-DSA (FIPS 204 Alg. 2): M' = 0x00 || len(ctx) || ctx || M. */
export function externalMu(publicKey: Uint8Array, msg: Uint8Array, ctx?: Uint8Array): Uint8Array {
  const c = ctxBytes(ctx);
  return mu(publicKey, Uint8Array.of(0, c.length, ...c), msg);
}

/** mu for HashML-DSA with SHA-256 (FIPS 204 Alg. 4): M' = 0x01 || len(ctx) || ctx || OID || SHA-256(M). */
export function externalMuPrehashSha256(publicKey: Uint8Array, msg: Uint8Array, ctx?: Uint8Array): Uint8Array {
  const c = ctxBytes(ctx);
  return mu(publicKey, Uint8Array.of(1, c.length, ...c, ...SHA256_OID), sha256(msg));
}

/** True when sig is a valid signature over this mu (catches a backend that returns garbage or signs with another key). */
export function verifyMu(sig: Uint8Array, m: Uint8Array, publicKey: Uint8Array): boolean {
  try { return ml_dsa44.internal.verify(sig, m, publicKey, { externalMu: true }); } catch { return false; }
}

/** Signs msg with ctx (pure ML-DSA-44) through any key signer. */
export async function signWith(signer: MlDsa44KeySigner, msg: Uint8Array, ctx?: Uint8Array): Promise<Uint8Array> {
  return signer.signMu(externalMu(signer.publicKey, msg, ctx));
}

/** Signs msg with ctx as HashML-DSA-44 / SHA-256 (NQ3, BQE suite 0x04) through any key signer. */
export async function signPrehashWith(signer: MlDsa44KeySigner, msg: Uint8Array, ctx?: Uint8Array): Promise<Uint8Array> {
  return signer.signMu(externalMuPrehashSha256(signer.publicKey, msg, ctx));
}

/** A key held in this process. Same output as ml_dsa44.sign; useful as the default and in tests. */
export function localKeySigner(secretKey: Uint8Array, publicKey: Uint8Array, label = "local"): MlDsa44KeySigner {
  return {
    publicKey, label,
    async signMu(m) {
      if (m.length !== MU_BYTES) throw new Error("ml-dsa: mu must be 64 bytes");
      return ml_dsa44.internal.sign(m, secretKey, { externalMu: true });
    },
  };
}

/** Thrown when a remote signer fails. `code` is safe to show; the message never holds credentials. */
export class KeySignerError extends Error {
  constructor(readonly code: "kms_unavailable" | "kms_denied" | "kms_bad_response" | "kms_bad_signature" | "kms_misconfigured", detail: string) {
    super(`${code}: ${detail}`);
  }
}
