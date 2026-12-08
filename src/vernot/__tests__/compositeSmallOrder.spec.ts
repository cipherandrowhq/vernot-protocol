// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from "vitest";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { compositeVerify, compositeMPrime, COMPOSITE_LABEL, MLDSA44_PK, MLDSA44_SIG } from "../composite";
import { hexToBytes } from "../codebook";
import V from "../../../test-vectors/composite-small-order.json";

const msg = new TextEncoder().encode(V.message);

describe("hybrid signature with a small-order Ed25519 key", () => {
  for (const v of V.vectors) {
    it(`${v.name}: refused even though the ML-DSA-44 half is valid`, () => {
      const pk = hexToBytes(v.public_key_hex), sig = hexToBytes(v.signature_hex);
      expect(ml_dsa44.verify(sig.slice(0, MLDSA44_SIG), compositeMPrime(msg), pk.slice(0, MLDSA44_PK), { context: COMPOSITE_LABEL })).toBe(true);
      expect(compositeVerify(sig, msg, pk)).toBe(v.expect);
    });
  }
});
