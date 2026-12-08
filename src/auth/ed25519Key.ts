/**
 * Ed25519 public key acceptance. Web Crypto only checks the length, and
 * accepts small-order keys (identity and the other 7 torsion points), for
 * which one signature verifies for many or all messages. A signer with such
 * a key can later deny its messages, so VERNOT refuses them.
 */
import { ed25519 } from "@noble/curves/ed25519.js";

export type Ed25519KeyCheck = { ok: true } | { ok: false; reason: string };

const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/**
 * Checks a 32-byte public key. `strict` (registration) also requires the
 * point to be torsion-free, which every honestly generated key is. The cheap
 * form (verify path) rejects non-canonical and small-order encodings only.
 */
export function checkEd25519PublicKey(pk: Uint8Array, strict = true): Ed25519KeyCheck {
  if (pk.length !== 32) return { ok: false, reason: `Ed25519 public key must be 32 bytes, got ${pk.length}` };
  let p;
  try {
    // zip215=false: reject non-canonical encodings (y >= p, or x = 0 with sign bit set).
    p = ed25519.Point.fromHex(toHex(pk), false);
  } catch {
    return { ok: false, reason: "Ed25519 public key is not a valid canonical point" };
  }
  if (p.isSmallOrder()) return { ok: false, reason: "Ed25519 public key has small order" };
  if (strict && !p.isTorsionFree()) return { ok: false, reason: "Ed25519 public key is not in the prime-order subgroup" };
  return { ok: true };
}
