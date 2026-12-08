import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { supported } from "./responders";
import { webCryptoSupported } from "./webcrypto";

// The NIST demo server only accepts these revisions for the modes below, and
// requires keyFormats on them. Older names fail when the test session is created.
const reg: Array<Record<string, unknown>> = JSON.parse(
  readFileSync(new URL("./registration.json", import.meta.url), "utf8"),
);
const find = (algorithm: string, mode: string) => reg.find((r) => r.algorithm === algorithm && r.mode === mode);

describe("ACVP registration matches the demo server", () => {
  it.each([
    ["ML-DSA", "sigGen", "FIPS204-tr1"],
    ["ML-KEM", "encapDecap", "FIPS203-tr1"],
  ])("%s %s uses %s with keyFormats", (algorithm, mode, revision) => {
    const entry = find(algorithm, mode);
    expect(entry?.revision).toBe(revision);
    // Responders only handle the expanded secret key, not the seed form.
    expect(entry?.keyFormats).toEqual(["expanded"]);
  });
});

describe("every registered algorithm has a responder", () => {
  it.each(reg.map((r) => [`${r.algorithm}/${r.mode ?? ""}`, r]))("%s", (_name, r: any) => {
    expect(supported(r) || webCryptoSupported(r)).toBe(true);
  });
});

describe("registration stays inside the demo server's limits", () => {
  it("HMAC msgLen max is at most 4096 bits", () => {
    const max = Math.max(...((find("HMAC-SHA2-256", "") ?? reg.find((r) => r.algorithm === "HMAC-SHA2-256"))?.msgLen as any[]).map((d) => d.max));
    expect(max).toBeLessThanOrEqual(4096);
  });
});
