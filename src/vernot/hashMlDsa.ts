/**
 * HashML-DSA-44 with SHA-256 (FIPS 204 Algorithms 4 and 5), used by NQ v3 and
 * BQE suite 0x04 (spec 8.4, 9.7). The library has it at runtime; its types omit it.
 */
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { sha256 } from "@noble/hashes/sha2.js";

export type MlDsaSigner = { sign: typeof ml_dsa44.sign; verify: typeof ml_dsa44.verify };

export const hashMlDsa44Sha256: MlDsaSigner =
  (ml_dsa44 as unknown as { prehash(h: typeof sha256): MlDsaSigner }).prehash(sha256);
