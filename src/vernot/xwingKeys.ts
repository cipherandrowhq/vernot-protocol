/**
 * X-Wing decapsulation with the recipient's expanded key cached per secret-key
 * buffer. @noble's X-Wing re-expands the 32-byte seed (an ML-KEM keygen plus an
 * X25519 base multiply) on every call, which was about half of a BQE open.
 * Same algorithm as draft-connolly-cfrg-xwing-kem; checked against its vectors
 * and against @noble's decapsulate (harness/kat/xwing.kat.ts, xwingKeys.spec.ts).
 * The WeakMap entry, holding derived secrets, goes when the caller drops the seed.
 */
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { shake256, sha3_256 } from "@noble/hashes/sha3.js";

const LABEL = new TextEncoder().encode("\\.//^\\");
const CT_M = 1088;
const CT = 1120;

interface Expanded { skM: Uint8Array; skX: Uint8Array; pk: Uint8Array; pkX: Uint8Array; kid?: Uint8Array }
const cache = new WeakMap<Uint8Array, Expanded>();

function expand(seed: Uint8Array): Expanded {
  let e = cache.get(seed);
  if (!e) {
    if (seed.length !== 32) throw new Error("X-Wing secret key must be 32 bytes");
    const x = shake256(seed, { dkLen: 96 });
    const m = ml_kem768.keygen(x.subarray(0, 64));
    const skX = x.slice(64, 96);
    x.fill(0);
    const pkX = x25519.getPublicKey(skX);
    const pk = new Uint8Array(m.publicKey.length + 32);
    pk.set(m.publicKey);
    pk.set(pkX, m.publicKey.length);
    e = { skM: m.secretKey, skX, pk, pkX };
    cache.set(seed, e);
  }
  return e;
}

/** The recipient's X-Wing public key (1216 bytes) for a 32-byte secret seed. */
export function xwingPublicKey(seed: Uint8Array): Uint8Array {
  return expand(seed).pk;
}

/** SHA-256 of the recipient's X-Wing public key: its BQE key ID. */
export async function xwingKeyId(seed: Uint8Array): Promise<Uint8Array> {
  const e = expand(seed);
  if (!e.kid) e.kid = new Uint8Array(await crypto.subtle.digest("SHA-256", e.pk));
  return e.kid;
}

/** X-Wing.Decaps(seed, ct). Throws on a wrong-length ciphertext. */
export function xwingDecapsulate(ct: Uint8Array, seed: Uint8Array): Uint8Array {
  if (ct.length !== CT) throw new Error("X-Wing ciphertext must be 1120 bytes");
  const e = expand(seed);
  const ssM = ml_kem768.decapsulate(ct.subarray(0, CT_M), e.skM);
  const ctX = ct.subarray(CT_M, CT);
  const ssX = x25519.getSharedSecret(e.skX, ctX);
  const input = new Uint8Array(32 + 32 + 32 + 32 + LABEL.length);
  input.set(ssM, 0);
  input.set(ssX, 32);
  input.set(ctX, 64);
  input.set(e.pkX, 96);
  input.set(LABEL, 128);
  const ss = sha3_256(input);
  ssM.fill(0); ssX.fill(0); input.fill(0);
  return ss;
}
