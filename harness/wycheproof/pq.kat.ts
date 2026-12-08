// C2SP Wycheproof vectors for the pure-JS primitives VERNOT ships:
// ML-KEM-768, ML-DSA-44 (via @noble/post-quantum) and X25519 (the classical
// half of X-Wing, via @noble/curves).
import { describe, it, expect } from "vitest";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { loadVectors, hex, toHex } from "../vectors/load";

const cases = (file: string) =>
  loadVectors(`wycheproof/${file}.json`).testGroups.flatMap((g: any) =>
    g.tests.map((t: any) => [`tc${t.tcId} ${t.result} ${t.comment ?? ""} ${(t.flags ?? []).join(",")}`.trim(), g, t]));

describe("Wycheproof ML-KEM-768 keygen from seed", () => {
  it.each(cases("mlkem_768_keygen_seed_test"))("%s", (_n, _g, t: any) => {
    const { publicKey, secretKey } = ml_kem768.keygen(hex(t.seed));
    expect(toHex(publicKey)).toBe(t.ek);
    expect(toHex(secretKey)).toBe(t.dk);
  });
});

describe("Wycheproof ML-KEM-768 decaps (seed, ek, c, K)", () => {
  it.each(cases("mlkem_768_test"))("%s", (_n, _g, t: any) => {
    let K: string | null = null;
    try {
      const { publicKey, secretKey } = ml_kem768.keygen(hex(t.seed));
      if (t.ek && toHex(publicKey) !== t.ek) throw new Error("ek mismatch");
      K = toHex(ml_kem768.decapsulate(hex(t.c), secretKey));
    } catch { K = null; }
    if (t.result === "invalid") expect(K === null || K !== t.K).toBe(true);
    else expect(K).toBe(t.K);
  });
});

describe("Wycheproof ML-KEM-768 encaps", () => {
  it.each(cases("mlkem_768_encaps_test"))("%s", (_n, _g, t: any) => {
    let r: { c: string; K: string } | null = null;
    try {
      const { cipherText, sharedSecret } = ml_kem768.encapsulate(hex(t.ek), hex(t.m));
      r = { c: toHex(cipherText), K: toHex(sharedSecret) };
    } catch { r = null; }
    if (t.result === "invalid") expect(r).toBeNull();
    else expect(r).toEqual({ c: t.c, K: t.K });
  });
});

describe("Wycheproof ML-DSA-44 verify", () => {
  it.each(cases("mldsa_44_verify_test"))("%s", (_n, g: any, t: any) => {
    let ok = false;
    try { ok = ml_dsa44.verify(hex(t.sig), hex(t.msg), hex(g.publicKey), { context: hex(t.ctx ?? "") }); } catch { ok = false; }
    expect(ok).toBe(t.result === "valid");
  });
});

for (const file of ["mldsa_44_sign_seed_test", "mldsa_44_sign_noseed_test"]) {
  describe(`Wycheproof ${file}`, () => {
    it.each(cases(file))("%s", (_n, g: any, t: any) => {
      const flags: string[] = t.flags ?? [];
      let sig: Uint8Array | null = null;
      try {
        const sk = g.privateSeed ? ml_dsa44.keygen(hex(g.privateSeed)).secretKey : hex(g.privateKey);
        if (g.privateSeed && g.publicKey && toHex(ml_dsa44.keygen(hex(g.privateSeed)).publicKey) !== g.publicKey) throw new Error("pk mismatch");
        const extraEntropy = flags.includes("Randomized") ? undefined : false;
        sig = flags.includes("Internal")
          ? ml_dsa44.internal.sign(hex(t.mu), sk, { externalMu: true, extraEntropy })
          : ml_dsa44.sign(hex(t.msg), sk, { context: hex(t.ctx ?? ""), extraEntropy });
      } catch { sig = null; }
      if (t.result === "invalid") { expect(sig).toBeNull(); return; }
      expect(sig).not.toBeNull();
      if (flags.includes("Randomized") || !t.sig) {
        expect(ml_dsa44.verify(sig!, hex(t.msg), hex(g.publicKey), { context: hex(t.ctx ?? "") })).toBe(true);
      } else {
        expect(toHex(sig!)).toBe(t.sig);
      }
    });
  });
}

describe("Wycheproof X25519", () => {
  it.each(cases("x25519_test"))("%s", (_n, _g, t: any) => {
    let shared: string | null = null;
    try { shared = toHex(x25519.getSharedSecret(hex(t.private), hex(t.public))); } catch { shared = null; }
    if (t.result === "valid") expect(shared).toBe(t.shared);
    else if (t.result === "invalid") expect(shared === null || shared !== t.shared).toBe(true);
    // "acceptable" cases (e.g. low-order points) may go either way; X-Wing hashes the result.
    else if (shared !== null) expect(shared).toBe(t.shared);
  });
});
