// X-Wing (draft-connolly-cfrg-xwing-kem) test vectors against the exact
// combiner VERNOT-BQE suite 0x03 imports.
import { describe, it, expect } from "vitest";
import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";
import { loadVectors, hex, toHex } from "../vectors/load";

const vectors: any[] = loadVectors("xwing/test-vectors.json");

describe("X-Wing draft test vectors", () => {
  it("has the vectors", () => expect(vectors.length).toBeGreaterThanOrEqual(3));
  it.each(vectors.map((v, i) => [i, v]))("vector %i", (_i, v: any) => {
    const { publicKey, secretKey } = ml_kem768_x25519.keygen(hex(v.seed));
    expect(toHex(secretKey)).toBe(v.sk);
    expect(toHex(publicKey)).toBe(v.pk);
    const { cipherText, sharedSecret } = ml_kem768_x25519.encapsulate(publicKey, hex(v.eseed));
    expect(toHex(cipherText)).toBe(v.ct);
    expect(toHex(sharedSecret)).toBe(v.ss);
    expect(toHex(ml_kem768_x25519.decapsulate(hex(v.ct), secretKey))).toBe(v.ss);
  });
  it("sizes match suite 0x03 framing (pk 1216, ct 1120, ss 32)", () => {
    const { publicKey } = ml_kem768_x25519.keygen(hex(vectors[0].seed));
    const { cipherText, sharedSecret } = ml_kem768_x25519.encapsulate(publicKey);
    expect([publicKey.length, cipherText.length, sharedSecret.length]).toEqual([1216, 1120, 32]);
  });
});

import { xwingDecapsulate, xwingPublicKey } from "../../src/vernot/xwingKeys";

describe("X-Wing draft test vectors: VERNOT cached decapsulation", () => {
  it.each(vectors.map((v, i) => [i, v]))("vector %i", (_i, v: any) => {
    expect(toHex(xwingPublicKey(hex(v.sk)))).toBe(v.pk);
    expect(toHex(xwingDecapsulate(hex(v.ct), hex(v.sk)))).toBe(v.ss);
  });
});
