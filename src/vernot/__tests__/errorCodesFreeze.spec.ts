// Spec Section 14 error codes are frozen from 0.2.0: the spec, the TypeScript SDK and the Python
// kit must agree with docs/spec/error-codes.json, and no frozen code may disappear.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(__dirname, "..", "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const frozen = JSON.parse(read("docs/spec/error-codes.json")) as { verify: string[]; caller_binding: string[]; receipt: string[] };
const spec = read("docs/spec/VERNOT-SPEC.md");
const rows = (text: string) => [...text.matchAll(/^\| `([a-z_]+)` \|/gm)].map((m) => m[1]);
const specVerify = rows(spec.slice(spec.indexOf("## 14. Error codes"), spec.indexOf("### 14.1")));
const specBinding = rows(spec.slice(spec.indexOf("### 14.1"), spec.indexOf("### 14.2")));
const specReceipt = rows(spec.slice(spec.indexOf("### 14.2"), spec.indexOf("## 15. Security")));
const allowed = new Set([...frozen.verify, ...frozen.caller_binding, ...frozen.receipt]);

// Verifier paths of the open SDK. Codes are found where a result is built: fail("x"),
// reason: "x", rejectReason: "x", and string unions of a reason type.
const TS_FILES = [
  "verifier.ts", "signedJ.ts", "receive.ts", "sdk.ts", "mcpEnvelope.ts", "batchStream.ts", "encoderBQE.ts",
  "spiffe.ts", "wag.ts", "a2aCard.ts", "receipts/attestation.ts", "receipts/blind.ts", "trail.ts", "delegation.ts", "approval.ts", "provenance.ts", "acceptance.ts",
].map((f) => `src/vernot/${f}`);
const PY_DIR = "kit/vernot-py/vernot";
const PY_FILES = ["verify.py", "sdk.py", "bqe.py", "a2a_card.py", "batch_stream.py", "receipts.py", "spiffe.py", "wag.py", "delegation.py", "approval.py", "provenance.py", "mcp.py", "blind.py", "trail.py", "acceptance.py"]
  .filter((f) => readdirSync(join(root, PY_DIR)).includes(f)).map((f) => `${PY_DIR}/${f}`);

function emitted(files: string[], py: boolean): Map<string, string> {
  const out = new Map<string, string>();
  const res = py
    ? [/\b(?:fail|_fail|_reject|VerifyError|Rejected)\(\s*"([a-z_]+)"/g, /\b(?:reason|reject_reason)\s*=\s*"([a-z_]+)"/g]
    : [/\bfail\(\s*"([a-z_]+)"/g, /\b(?:reason|rejectReason):\s*"([a-z_]+)"/g];
  for (const f of files) for (const re of res) for (const m of read(f).matchAll(re)) out.set(m[1], f);
  return out;
}

describe("error codes are frozen (spec 14, from 0.2.0)", () => {
  it("the spec lists exactly the frozen codes, in order", () => {
    expect(specVerify).toEqual(frozen.verify);
    expect(specBinding).toEqual(frozen.caller_binding);
    expect(specReceipt).toEqual(frozen.receipt);
  });

  it("every code the TypeScript verifier paths emit is in spec 14", () => {
    const stray = [...emitted(TS_FILES, false)].filter(([c]) => !allowed.has(c));
    expect(stray).toEqual([]);
  });

  it("every code the Python kit emits is in spec 14", () => {
    expect(PY_FILES.length).toBeGreaterThan(2);
    const stray = [...emitted(PY_FILES, true)].filter(([c]) => !allowed.has(c));
    expect(stray).toEqual([]);
  });

  it("receipt verdicts built from a template are all listed", () => {
    // attestation.ts: fail(`signer_key_${st}`) and fail(`anchor_${chk.reason ?? "invalid"}`).
    for (const st of ["revoked", "expired"]) expect(frozen.receipt).toContain(`signer_key_${st}`);
    const anchor = read("src/vernot/receipts/anchor.ts");
    const body = anchor.slice(anchor.indexOf("export async function verifyAnchor"));
    const reasons = [...body.slice(0, body.indexOf("\n}\n")).matchAll(/reason: "([a-z_]+)"/g)].map((m) => m[1]);
    expect(reasons.length).toBeGreaterThan(3);
    for (const r of [...reasons, "invalid"]) expect(frozen.receipt).toContain(`anchor_${r}`);
  });

  it("the conformance suite lists the frozen verify codes", () => {
    const suite = JSON.parse(read("conformance/suite.json")) as { spec_error_codes?: string[] };
    for (const c of suite.spec_error_codes ?? []) expect(frozen.verify).toContain(c);
  });
});
