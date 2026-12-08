// NIST ACVP known-answer tests for ML-DSA-44 (FIPS 204), the VERNOT signature.
// Pure (external) and internal interfaces, deterministic and hedged, with and
// without external mu. Pre-hash groups are left out: VERNOT never pre-hashes.
import { describe, it, expect } from "vitest";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { loadVectors, hex, toHex } from "../vectors/load";

const keyGen = loadVectors("acvp/ML-DSA-keyGen-FIPS204.json");
const sigGen = loadVectors("acvp/ML-DSA-sigGen-FIPS204.json");
const sigVer = loadVectors("acvp/ML-DSA-sigVer-FIPS204.json");

describe("ACVP ML-DSA-44 keyGen", () => {
  for (const g of keyGen.testGroups) {
    it.each(g.tests.map((t: any) => [t.tcId, t]))(`tg${g.tgId} tc%i`, (_id, t: any) => {
      const { publicKey, secretKey } = ml_dsa44.keygen(hex(t.seed));
      expect(toHex(publicKey)).toBe(t.pk.toLowerCase());
      expect(toHex(secretKey)).toBe(t.sk.toLowerCase());
    });
  }
});

describe("ACVP ML-DSA-44 sigGen", () => {
  for (const g of sigGen.testGroups) {
    const label = `tg${g.tgId} ${g.signatureInterface}${g.externalMu ? "+mu" : ""} ${g.deterministic ? "det" : "hedged"}`;
    it.each(g.tests.map((t: any) => [t.tcId, t]))(`${label} tc%i`, (_id, t: any) => {
      const extraEntropy = g.deterministic ? false : hex(t.rnd);
      const sk = hex(t.sk);
      const sig = g.signatureInterface === "external"
        ? ml_dsa44.sign(hex(t.message), sk, { context: hex(t.context ?? ""), extraEntropy })
        : g.externalMu
          ? ml_dsa44.internal.sign(hex(t.mu), sk, { extraEntropy, externalMu: true })
          : ml_dsa44.internal.sign(hex(t.message), sk, { extraEntropy });
      expect(toHex(sig)).toBe(t.signature.toLowerCase());
    });
  }
});

describe("ACVP ML-DSA-44 sigVer", () => {
  for (const g of sigVer.testGroups) {
    const label = `tg${g.tgId} ${g.signatureInterface}${g.externalMu ? "+mu" : ""}`;
    it.each(g.tests.map((t: any) => [t.tcId, t]))(`${label} tc%i`, (_id, t: any) => {
      const pk = hex(t.pk), sig = hex(t.signature);
      let ok: boolean;
      try {
        ok = g.signatureInterface === "external"
          ? ml_dsa44.verify(sig, hex(t.message), pk, { context: hex(t.context ?? "") })
          : g.externalMu
            ? ml_dsa44.internal.verify(sig, hex(t.mu), pk, { externalMu: true })
            : ml_dsa44.internal.verify(sig, hex(t.message), pk);
      } catch { ok = false; }
      expect(ok, t.reason).toBe(t.testPassed);
    });
  }
});
