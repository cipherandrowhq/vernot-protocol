// Feeds NIST's published ACVP prompt.json through the same responder the live
// client uses, and checks the answers against NIST's expectedResults.json.
// Hedged signatures are random, so those are checked by verification instead.
import { describe, it, expect } from "vitest";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { respond } from "../acvp-client/responders";
import { loadVectors, hex } from "../vectors/load";

const DIRS = ["ML-KEM-keyGen-FIPS203", "ML-KEM-encapDecap-FIPS203", "ML-DSA-keyGen-FIPS204", "ML-DSA-sigGen-FIPS204", "ML-DSA-sigVer-FIPS204"];

describe.each(DIRS)("ACVP responder vs NIST expectedResults: %s", (dir) => {
  const prompt = loadVectors(`acvp/${dir}.prompt.json`);
  const expected = loadVectors(`acvp/${dir}.expected.json`);
  const full = loadVectors(`acvp/${dir}.json`);
  const response = respond(prompt);

  it("answers every test case", () => {
    const n = (vs: any) => vs.testGroups.reduce((a: number, g: any) => a + g.tests.length, 0);
    expect(n(prompt)).toBeGreaterThan(0);
    expect(n(response)).toBe(n(expected));
  });

  for (const eg of expected.testGroups) {
    const pg = prompt.testGroups.find((g: any) => g.tgId === eg.tgId);
    const rg = response.testGroups.find((g: any) => g.tgId === eg.tgId)!;
    const fg = full.testGroups.find((g: any) => g.tgId === eg.tgId);
    it(`tg${eg.tgId}`, () => {
      for (const et of eg.tests) {
        const rt: any = rg.tests.find((t: any) => t.tcId === et.tcId);
        if (dir.startsWith("ML-DSA-sigGen") && !pg.deterministic) {
          const ft = fg.tests.find((t: any) => t.tcId === et.tcId);
          const sig = hex(rt.signature), pk = hex(ft.pk);
          const ok = pg.signatureInterface === "external"
            ? ml_dsa44.verify(sig, hex(ft.message), pk, { context: hex(ft.context ?? "") })
            : pg.externalMu
              ? ml_dsa44.internal.verify(sig, hex(ft.mu), pk, { externalMu: true })
              : ml_dsa44.internal.verify(sig, hex(ft.message), pk);
          expect(ok, `tc${et.tcId}`).toBe(true);
          continue;
        }
        const norm = (o: any) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "string" ? v.toUpperCase() : v]));
        expect(norm(rt), `tc${et.tcId}`).toEqual(norm(et));
      }
    });
  }
});
