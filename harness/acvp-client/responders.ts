// Answers ACVP vector sets (prompt.json shape) with the library VERNOT ships.
// Used by the live client (client.ts) and by the offline check against NIST's
// published prompt/expectedResults pairs (harness/kat/acvp-offline.kat.ts).
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";

const hex = (s: string): Uint8Array => Uint8Array.from(Buffer.from(s ?? "", "hex"));
const HEX = (b: Uint8Array): string => Buffer.from(b).toString("hex").toUpperCase();

export interface VectorSet {
  vsId: number; algorithm: string; mode: string; revision: string; isSample?: boolean;
  testGroups: Array<Record<string, any> & { tgId: number; tests: Array<Record<string, any> & { tcId: number }> }>;
}

type Answer = (g: any, t: any) => Record<string, unknown>;

const dsa = (ps: string) => {
  if (ps !== "ML-DSA-44") throw new Error(`unsupported parameter set ${ps}`);
  return ml_dsa44;
};
const kem = (ps: string) => {
  if (ps !== "ML-KEM-768") throw new Error(`unsupported parameter set ${ps}`);
  return ml_kem768;
};

const answers: Record<string, Answer> = {
  "ML-DSA/keyGen": (g, t) => {
    const { publicKey, secretKey } = dsa(g.parameterSet).keygen(hex(t.seed));
    return { pk: HEX(publicKey), sk: HEX(secretKey) };
  },
  "ML-DSA/sigGen": (g, t) => {
    const d = dsa(g.parameterSet);
    if (g.preHash === "preHash") throw new Error("preHash not supported by VERNOT");
    const extraEntropy = g.deterministic ? false : t.rnd ? hex(t.rnd) : undefined;
    const sig = g.signatureInterface === "external"
      ? d.sign(hex(t.message), hex(t.sk), { context: hex(t.context ?? ""), extraEntropy })
      : g.externalMu
        ? d.internal.sign(hex(t.mu), hex(t.sk), { extraEntropy, externalMu: true })
        : d.internal.sign(hex(t.message), hex(t.sk), { extraEntropy });
    return { signature: HEX(sig) };
  },
  "ML-DSA/sigVer": (g, t) => {
    const d = dsa(g.parameterSet);
    let ok = false;
    try {
      ok = g.signatureInterface === "external"
        ? d.verify(hex(t.signature), hex(t.message), hex(t.pk), { context: hex(t.context ?? "") })
        : g.externalMu
          ? d.internal.verify(hex(t.signature), hex(t.mu), hex(t.pk), { externalMu: true })
          : d.internal.verify(hex(t.signature), hex(t.message), hex(t.pk));
    } catch { ok = false; }
    return { testPassed: ok };
  },
  "ML-KEM/keyGen": (g, t) => {
    const { publicKey, secretKey } = kem(g.parameterSet).keygen(hex(t.d + t.z));
    return { ek: HEX(publicKey), dk: HEX(secretKey) };
  },
  "ML-KEM/encapDecap": (g, t) => {
    const k = kem(g.parameterSet);
    const ok = (f: () => unknown) => { try { f(); return true; } catch { return false; } };
    switch (g.function) {
      case "encapsulation": {
        const { cipherText, sharedSecret } = k.encapsulate(hex(t.ek), hex(t.m));
        return { c: HEX(cipherText), k: HEX(sharedSecret) };
      }
      case "decapsulation":
        return { k: HEX(k.decapsulate(hex(t.c), hex(t.dk))) };
      case "encapsulationKeyCheck":
        return { testPassed: ok(() => k.encapsulate(hex(t.ek))) };
      case "decapsulationKeyCheck":
        return { testPassed: ok(() => k.decapsulate(new Uint8Array(k.lengths.cipherText!), hex(t.dk))) };
      default:
        throw new Error(`unsupported function ${g.function}`);
    }
  },
};

export function supported(vs: Pick<VectorSet, "algorithm" | "mode">): boolean {
  return `${vs.algorithm}/${vs.mode}` in answers;
}

/** Builds the ACVP response body for one vector set. */
export function respond(vs: VectorSet): VectorSet {
  const answer = answers[`${vs.algorithm}/${vs.mode}`];
  if (!answer) throw new Error(`unsupported ${vs.algorithm}/${vs.mode}`);
  return {
    vsId: vs.vsId, algorithm: vs.algorithm, mode: vs.mode, revision: vs.revision, isSample: vs.isSample,
    testGroups: vs.testGroups.map((g) => ({
      tgId: g.tgId,
      tests: g.tests.map((t) => ({ tcId: t.tcId, ...answer(g, t) })),
    })),
  };
}
