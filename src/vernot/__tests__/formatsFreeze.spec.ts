// Wire formats are frozen from 0.2.0: version bytes, BQE suites, signing contexts and the vector
// files that pin the bytes must match docs/spec/formats-frozen.json (spec 18: never redefine).
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { VERSION } from "../codebook";
import { BQE_SUITE } from "../encoderBQE";
import { NB, NS } from "../batchStream";
import { ReplayGuard } from "../replayGuard";
import { StaticKeyResolver, verifyVernot } from "../verifier";

const root = join(__dirname, "..", "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const frozen = JSON.parse(read("docs/spec/formats-frozen.json")) as {
  version_bytes: Record<string, number>; batch_stream_version_bytes: Record<string, number>; bqe_suites: Record<string, number>; reserved_bqe_suites: Record<string, number>; codebook_version: number;
  signing_contexts: string[]; service_contexts: string[]; planned_contexts: string[]; vectors_sha256: Record<string, string>;
  stability: { version_bytes: Record<string, string>; bqe_suites: Record<string, string>; contexts: Record<string, string> };
};
const tsSource = (dir: string): string => readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && e.name.endsWith(".ts") && !e.name.includes(".spec.") && !e.parentPath.includes("__tests__"))
  .map((e) => readFileSync(join(e.parentPath, e.name), "utf8")).join("\n");

describe("wire formats are frozen (from 0.2.0)", () => {
  it("version bytes and BQE suites match", () => {
    expect({ ...VERSION }).toEqual(frozen.version_bytes);
    expect({ NB, NS }).toEqual(frozen.batch_stream_version_bytes);
    expect({ ...BQE_SUITE }).toEqual(frozen.bqe_suites);
  });

  it("every version byte, suite and signing context has a stability label, the bytes the one the spec gives", () => {
    expect(Object.keys(frozen.stability.contexts).sort()).toEqual([...frozen.signing_contexts, ...frozen.service_contexts, ...frozen.planned_contexts].sort());
    const bytes = { ...frozen.version_bytes, ...frozen.batch_stream_version_bytes };
    const labels = { ...frozen.stability.version_bytes, ...frozen.stability.bqe_suites };
    expect(Object.keys(labels).sort()).toEqual([...Object.keys(bytes), ...Object.keys(frozen.bqe_suites)].sort());
    const spec = read("docs/spec/VERNOT-SPEC.md");
    // Every byte the spec's own table (5.5) defines must be here, so a format cannot be left out of both lists.
    const listed = [...spec.slice(spec.indexOf("### 5.5 "), spec.indexOf("### 5.6 ")).matchAll(/^\| `0x([0-9A-F]{2})` \|/gm)].map((m) => parseInt(m[1], 16));
    expect(listed.length).toBeGreaterThan(8);
    expect(listed.filter((b) => !Object.values(bytes).includes(b))).toEqual([]);
    const table = spec.slice(spec.indexOf("### 18.4 "), spec.indexOf("## 19. Test vectors"));
    const row = (label: string) => table.split("\n").find((l) => l.startsWith(`| ${label} |`)) ?? "";
    const code = (n: number) => `\`0x${n.toString(16).toUpperCase().padStart(2, "0")}\``;
    for (const [group, prefix, codes] of [["version_bytes", "byte ", bytes], ["bqe_suites", "suite ", frozen.bqe_suites]] as const) {
      for (const [name, label] of Object.entries(frozen.stability[group])) {
        const at = ["Stable", "Experimental", "Archive"].filter((l) => row(l).includes(prefix + code(codes[name])));
        expect([name, at]).toEqual([name, label === "outside" ? [] : [{ stable: "Stable", experimental: "Experimental", archive: "Archive" }[label]]]);
      }
    }
  });

  it("a reserved suite is not built: the spec says so and a verifier refuses it", async () => {
    const spec = read("docs/spec/VERNOT-SPEC.md");
    expect(Object.values(frozen.reserved_bqe_suites)).toEqual([6]);
    expect(spec).toMatch(/^\| `0x06` \| Reserved/m);
    expect(Object.values(frozen.bqe_suites)).not.toContain(6);
    const wire = Uint8Array.from(Buffer.from(JSON.parse(read("test-vectors/vernot-v1.json")).bqe3[0].wire_b64, "base64"));
    wire[4] = 6;
    const r = await verifyVernot(wire, { mode: "live", resolver: new StaticKeyResolver([]), replayGuard: new ReplayGuard() });
    expect(r).toMatchObject({ verified: false, rejectReason: "unknown_suite" });
  });

  it("the spec names exactly the frozen signing contexts", () => {
    const inSpec = [...new Set(read("docs/spec/VERNOT-SPEC.md").match(/vernot-[a-z0-9-]+-v[0-9]+/g))].sort();
    expect(inSpec).toEqual([...frozen.signing_contexts, ...frozen.service_contexts, ...frozen.planned_contexts].sort());
  });

  it("every frozen signing context is used by the TypeScript implementation", () => {
    const src = tsSource("src/vernot");
    expect(frozen.signing_contexts.filter((c) => !src.includes(`"${c}"`))).toEqual([]);
    // vernot-xwing-pop-v1 is used only by the hosted registry (registry.ts), which the open repo does not carry; the other service contexts are in the open registry files.
    const hostedOnly = existsSync(join(root, "src/vernot/registry.ts")) ? [] : ["vernot-xwing-pop-v1"];
    expect(frozen.service_contexts.filter((c) => !hostedOnly.includes(c) && !src.includes(`"${c}"`))).toEqual([]);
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
