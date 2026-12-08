import { describe, it, expect } from "vitest";
import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";
import { xwingDecapsulate, xwingPublicKey, xwingKeyId } from "../xwingKeys";

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

describe("cached X-Wing decapsulation", () => {
  it("matches @noble's X-Wing on fresh keys, honest and corrupted ciphertexts", async () => {
    for (let i = 0; i < 8; i++) {
      const { publicKey, secretKey } = ml_kem768_x25519.keygen();
      expect(hex(xwingPublicKey(secretKey))).toBe(hex(publicKey));
      expect(hex(await xwingKeyId(secretKey))).toBe(hex(new Uint8Array(await crypto.subtle.digest("SHA-256", publicKey))));
      const { cipherText, sharedSecret } = ml_kem768_x25519.encapsulate(publicKey);
      expect(hex(xwingDecapsulate(cipherText, secretKey))).toBe(hex(sharedSecret));
      const bad = cipherText.slice();
      bad[i * 137 % bad.length] ^= 1;
      expect(hex(xwingDecapsulate(bad, secretKey))).toBe(hex(ml_kem768_x25519.decapsulate(bad, secretKey)));
    }
  });
  it("refuses wrong lengths", () => {
    const { secretKey } = ml_kem768_x25519.keygen();
    expect(() => xwingDecapsulate(new Uint8Array(1119), secretKey)).toThrow();
    expect(() => xwingDecapsulate(new Uint8Array(1120), new Uint8Array(31))).toThrow();
  });
});
