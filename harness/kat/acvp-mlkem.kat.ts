// NIST ACVP known-answer tests for ML-KEM-768 (FIPS 203), the KEM inside X-Wing.
import { describe, it, expect } from "vitest";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { loadVectors, hex, toHex } from "../vectors/load";

const keyGen = loadVectors("acvp/ML-KEM-keyGen-FIPS203.json");
const encDec = loadVectors("acvp/ML-KEM-encapDecap-FIPS203.json");

const tryOk = (f: () => unknown): boolean => { try { f(); return true; } catch { return false; } };

describe("ACVP ML-KEM-768 keyGen", () => {
  for (const g of keyGen.testGroups) {
    it.each(g.tests.map((t: any) => [t.tcId, t]))(`tg${g.tgId} tc%i`, (_id, t: any) => {
      const { publicKey, secretKey } = ml_kem768.keygen(hex(t.d + t.z));
      expect(toHex(publicKey)).toBe(t.ek.toLowerCase());
      expect(toHex(secretKey)).toBe(t.dk.toLowerCase());
    });
  }
});

describe("ACVP ML-KEM-768 encapDecap", () => {
  for (const g of encDec.testGroups) {
    const cases = g.tests.map((t: any) => [t.tcId, t]);
    if (g.function === "encapsulation") {
      it.each(cases)(`tg${g.tgId} encapsulation tc%i`, (_id, t: any) => {
        const { cipherText, sharedSecret } = ml_kem768.encapsulate(hex(t.ek), hex(t.m));
        expect(toHex(cipherText)).toBe(t.c.toLowerCase());
        expect(toHex(sharedSecret)).toBe(t.k.toLowerCase());
      });
    } else if (g.function === "decapsulation") {
      it.each(cases)(`tg${g.tgId} decapsulation tc%i`, (_id, t: any) => {
        // Implicit rejection: a modified ciphertext still yields the expected (pseudo-random) k.
        expect(toHex(ml_kem768.decapsulate(hex(t.c), hex(t.dk)))).toBe(t.k.toLowerCase());
      });
    } else if (g.function === "encapsulationKeyCheck") {
      it.each(cases)(`tg${g.tgId} encapsulationKeyCheck tc%i`, (_id, t: any) => {
        expect(tryOk(() => ml_kem768.encapsulate(hex(t.ek)))).toBe(t.testPassed);
      });
    } else if (g.function === "decapsulationKeyCheck") {
      it.each(cases)(`tg${g.tgId} decapsulationKeyCheck tc%i`, (_id, t: any) => {
        const c = new Uint8Array(ml_kem768.lengths.cipherText!);
        expect(tryOk(() => ml_kem768.decapsulate(c, hex(t.dk)))).toBe(t.testPassed);
      });
    } else {
      it.skip(`tg${g.tgId} ${g.function} (not handled)`, () => {});
    }
  }
});
