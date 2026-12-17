/**
 * Optional ML-DSA-65 and ML-DSA-87 signing keys (spec 8.8). ML-DSA-44 stays the default.
 * Each level signs its own NQ version and SJ1; nothing else in this draft.
 *
 * Also here: the optional SLH-DSA-SHAKE-128f key (FIPS 205, NQ version 7). It is the hash-based
 * backup if lattice signatures were ever broken, not a stronger level: category 1, 17,088-byte
 * signatures, about 0.45 s to sign in pure JavaScript. ML-DSA-only code (the hosted registry,
 * receipts) keeps using isHigherMlDsa and so does not accept it; the SDK uses isHigherSig.
 */
import { ml_dsa65, ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import { slh_dsa_shake_128f } from "@noble/post-quantum/slh-dsa.js";

export type HigherMlDsa = "ML-DSA-65" | "ML-DSA-87";
export const HIGHER_ML_DSA: readonly HigherMlDsa[] = ["ML-DSA-65", "ML-DSA-87"];

interface Level {
  noble: typeof ml_dsa65 | typeof slh_dsa_shake_128f;
  pkSize: number;
  sigSize: number;
  /** NQ version byte this level signs (spec 5.5). */
  version: number;
  /** Format name in key records and results. */
  format: "NQ5" | "NQ6" | "NQ7";
  ctx: Uint8Array;
}

export const ML_DSA_LEVELS: Record<HigherMlDsa, Level> = {
  "ML-DSA-65": { noble: ml_dsa65, pkSize: 1952, sigSize: 3309, version: 0x16, format: "NQ5", ctx: new TextEncoder().encode("vernot-nq-v5") },
  "ML-DSA-87": { noble: ml_dsa87, pkSize: 2592, sigSize: 4627, version: 0x17, format: "NQ6", ctx: new TextEncoder().encode("vernot-nq-v6") },
};

export type SlhDsa = "SLH-DSA-SHAKE-128f";
export type HigherSig = HigherMlDsa | SlhDsa;
export const SLH_DSA: SlhDsa = "SLH-DSA-SHAKE-128f";

/** Every optional signing key of the SDK: the higher ML-DSA levels and SLH-DSA (spec 8.8, 8.9). */
export const SIG_LEVELS: Record<HigherSig, Level> = {
  ...ML_DSA_LEVELS,
  [SLH_DSA]: { noble: slh_dsa_shake_128f, pkSize: 32, sigSize: 17088, version: 0x18, format: "NQ7", ctx: new TextEncoder().encode("vernot-nq-v7") },
};

export const isSlhDsa = (a: unknown): a is SlhDsa => a === SLH_DSA;
/** ML-DSA-65, ML-DSA-87 or SLH-DSA-SHAKE-128f. */
export const isHigherSig = (a: unknown): a is HigherSig => isHigherMlDsa(a) || isSlhDsa(a);

export const isHigherMlDsa = (a: unknown): a is HigherMlDsa => a === "ML-DSA-65" || a === "ML-DSA-87";

/** The level for an NQ version byte, or undefined. */
export const levelForVersion = (v: number): [HigherSig, Level] | undefined =>
  (Object.entries(SIG_LEVELS) as [HigherSig, Level][]).find(([, l]) => l.version === v);
