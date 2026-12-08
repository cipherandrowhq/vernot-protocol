// Optional `ext` member on attestations (spec 10.4): accepted, signed, and bounded.
import { describe, expect, it } from "vitest";
import { checkAttestationShape, checkAttestationExt, type Attestation } from "../receipts/attestation";

const H = "a".repeat(64);
const base = (): Attestation => ({
  v: 1, attester_key_id: H, message_sha256: H, message_format: "NQ2", signer_key_id: H, recipient_key_id: null,
  rule_set: "vernot-core@1", results: { signature: "pass", key_status: "pass" },
  attested_at: "2026-12-06T10:00:00.000Z", log_id: H, log_index: 0,
});

describe("attestation ext member", () => {
  it("accepts an attestation without ext, as before", () => {
    expect(checkAttestationShape(base())).toBe(true);
  });

  it("accepts a small ext object", () => {
    expect(checkAttestationShape({ ...base(), ext: { "example.flag": true, n: 1, s: "x", z: null } })).toBe(true);
  });

  it("still refuses any other unknown member", () => {
    expect(checkAttestationShape({ ...base(), extra: 1 } as unknown as Attestation)).toBe(false);
  });

  it("still refuses a missing required member", () => {
    const a = base() as Partial<Attestation>;
    delete a.log_id;
    expect(checkAttestationShape({ ...a, ext: { x: 1 } })).toBe(false);
  });

  it("refuses a malformed ext", () => {
    for (const ext of [null, [], "x", 1, {}, { Upper: 1 }, { "1x": 1 }, { ["k".repeat(65)]: 1 }, { o: { a: 1 } }, { l: [1] }, { n: Infinity }]) {
      expect(checkAttestationExt(ext)).toBe(false);
    }
    const many = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, 1]));
    expect(checkAttestationExt(many)).toBe(false);
    expect(checkAttestationExt({ big: "x".repeat(5000) })).toBe(false);
  });
});
