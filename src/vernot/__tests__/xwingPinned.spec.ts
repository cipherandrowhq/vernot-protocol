/**
 * The X-Wing implementation matches the pinned draft (VERNOT-SPEC Section 15.1):
 * test-vectors/xwing-kem-11.json, copied from draft-connolly-cfrg-xwing-kem-11 Appendix C.
 */
import { describe, expect, it } from "vitest";
import fx from "../../../test-vectors/xwing-kem-11.json";
import { ml_kem768_x25519 as XWing } from "@noble/post-quantum/hybrid.js";

const h = (s: string) => Uint8Array.from(s.match(/../g)!, (b) => parseInt(b, 16));
const x = (b: Uint8Array) => Array.from(b, (n) => n.toString(16).padStart(2, "0")).join("");

describe("X-Wing matches draft-connolly-cfrg-xwing-kem-11", () => {
  fx.vectors.forEach((v, i) => {
    it(`vector ${i + 1}: keygen, derandomised encaps, decaps`, () => {
      const kp = XWing.keygen(h(v.seed));
      expect(x(kp.secretKey)).toBe(v.sk);
      expect(x(kp.publicKey)).toBe(v.pk);
      const e = XWing.encapsulate(h(v.pk), h(v.eseed));
      expect(x(e.cipherText)).toBe(v.ct);
      expect(x(e.sharedSecret)).toBe(v.ss);
      expect(x(XWing.decapsulate(h(v.ct), h(v.sk)))).toBe(v.ss);
    });
  });
});
