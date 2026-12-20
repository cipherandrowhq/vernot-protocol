// Wire formats are frozen from 0.2.0: version bytes, BQE suites, signing contexts and the vector
// files that pin the bytes must match docs/spec/formats-frozen.json (spec 18: never redefine).
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { VERSION } from "../codebook";
import { BQE_SUITE } from "../encoderBQE";

const root = join(__dirname, "..", "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const frozen = JSON.parse(read("docs/spec/formats-frozen.json")) as {
  version_bytes: Record<string, number>; bqe_suites: Record<string, number>; codebook_version: number;
  signing_contexts: string[]; service_contexts: string[]; planned_contexts: string[]; vectors_sha256: Record<string, string>;
};
const tsSource = (dir: string): string => readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && e.name.endsWith(".ts") && !e.name.includes(".spec.") && !e.parentPath.includes("__tests__"))
  .map((e) => readFileSync(join(e.parentPath, e.name), "utf8")).join("\n");

describe("wire formats are frozen (from 0.2.0)", () => {
  it("version bytes and BQE suites match", () => {
    expect({ ...VERSION }).toEqual(frozen.version_bytes);
    expect({ ...BQE_SUITE }).toEqual(frozen.bqe_suites);
  });

  it("the spec names exactly the frozen signing contexts", () => {
    const inSpec = [...new Set(read("docs/spec/VERNOT-SPEC.md").match(/vernot-[a-z0-9-]+-v[0-9]+/g))].sort();
    expect(inSpec).toEqual([...frozen.signing_contexts, ...frozen.service_contexts, ...frozen.planned_contexts].sort());
  });

  it("every frozen signing context is used by the TypeScript implementation", () => {
    const src = tsSource("src/vernot");
    // The proof-of-possession context is used only by the hosted registry (src/vernot/registry.ts), which the open repo does not carry.
    const hostedOnly = existsSync(join(root, "src/vernot/registry.ts")) ? [] : ["vernot-xwing-pop-v1"];
    expect(frozen.signing_contexts.filter((c) => !hostedOnly.includes(c) && !src.includes(`"${c}"`))).toEqual([]);
    // The hosted registry's contexts, checked where its source is present (not in the open repo).
    if (existsSync(join(root, "src/vernot/registryAuthority.ts"))) {
      expect(frozen.service_contexts.filter((c) => !src.includes(`"${c}"`))).toEqual([]);
    }
  });

  it("the Python kit uses the same version bytes", () => {
    const py = read("kit/vernot-py/vernot/verify.py");
    const { NQ, NQ2, NQ3, NQ4, NQ5, NQ6, NQ7, BQE } = frozen.version_bytes;
    const hex = (n: number) => `0x${n.toString(16).toUpperCase().padStart(2, "0")}`;
    expect(py).toContain(`NQ2, NQ3, NQ4, NQ1, BQE = ${[NQ2, NQ3, NQ4, NQ, BQE].map(hex).join(", ")}`);
    expect(py).toContain(`NQ5, NQ6, NQ7 = ${[NQ5, NQ6, NQ7].map(hex).join(", ")}`);
  });

  it("the vector files that pin the bytes are unchanged", () => {
    const now = Object.fromEntries(Object.keys(frozen.vectors_sha256).map((p) => [p, createHash("sha256").update(readFileSync(join(root, p))).digest("hex")]));
    expect(now).toEqual(frozen.vectors_sha256);
  });
});
