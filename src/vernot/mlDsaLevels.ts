/**
 * Optional ML-DSA-65 and ML-DSA-87 signing keys (spec 8.8). ML-DSA-44 stays the default.
 * Each level signs its own NQ version and SJ1; nothing else in this draft.
 */
import { ml_dsa65, ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";

export type HigherMlDsa = "ML-DSA-65" | "ML-DSA-87";
export const HIGHER_ML_DSA: readonly HigherMlDsa[] = ["ML-DSA-65", "ML-DSA-87"];

interface Level {
  noble: typeof ml_dsa65;
  pkSize: number;
  sigSize: number;
  /** NQ version byte this level signs (spec 5.5). */
  version: number;
  /** Format name in key records and results. */
  format: "NQ5" | "NQ6";
  ctx: Uint8Array;
}

export const ML_DSA_LEVELS: Record<HigherMlDsa, Level> = {
  "ML-DSA-65": { noble: ml_dsa65, pkSize: 1952, sigSize: 3309, version: 0x16, format: "NQ5", ctx: new TextEncoder().encode("vernot-nq-v5") },
  "ML-DSA-87": { noble: ml_dsa87, pkSize: 2592, sigSize: 4627, version: 0x17, format: "NQ6", ctx: new TextEncoder().encode("vernot-nq-v6") },
};

export const isHigherMlDsa = (a: unknown): a is HigherMlDsa => a === "ML-DSA-65" || a === "ML-DSA-87";

/** The level for an NQ version byte, or undefined. */
export const levelForVersion = (v: number): [HigherMlDsa, Level] | undefined =>
  (Object.entries(ML_DSA_LEVELS) as [HigherMlDsa, Level][]).find(([, l]) => l.version === v);
