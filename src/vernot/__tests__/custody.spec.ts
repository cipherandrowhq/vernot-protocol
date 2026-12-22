import { describe, expect, it } from "vitest";
import { checkKeyCustody, custodyExt, type KeyCustody } from "../custody";
import { checkAttestationExt } from "../receipts/attestation";

const sha = "a".repeat(64);
const good: KeyCustody = { class: "resident", kind: "kms", evidence_format: "aws-kms-metadata", evidence_sha256: sha, verified: true, verified_at: "2026-12-21T00:00:00Z" };

describe("key custody record", () => {
  it("accepts resident, bound and software records", () => {
    expect(checkKeyCustody(good)).toBe(true);
    expect(checkKeyCustody({ class: "bound", kind: "tpm2", verified: false })).toBe(true);
    expect(checkKeyCustody({ class: "software", verified: false })).toBe(true);
  });
  it("refuses a verified claim without evidence or a time", () => {
    expect(checkKeyCustody({ ...good, evidence_sha256: undefined })).toBe(false);
    expect(checkKeyCustody({ ...good, verified_at: undefined })).toBe(false);
    expect(checkKeyCustody({ class: "bound", kind: "tpm2", verified: true })).toBe(false);
  });
  it("refuses software with a hardware claim, unknown kinds and extra members", () => {
    expect(checkKeyCustody({ class: "software", kind: "tpm2", verified: false })).toBe(false);
    expect(checkKeyCustody({ class: "software", verified: true })).toBe(false);
    expect(checkKeyCustody({ class: "resident", kind: "toaster", verified: false })).toBe(false);
    expect(checkKeyCustody({ ...good, extra: 1 })).toBe(false);
    expect(checkKeyCustody(null)).toBe(false);
  });
  it("maps to flat receipt members that fit the ext rules", () => {
    const e = custodyExt(good)!;
    expect(e).toEqual({ "vernot.custody_class": "resident", "vernot.custody_kind": "kms", "vernot.custody_verified": true });
    expect(checkAttestationExt(e)).toBe(true);
  });
  it("writes nothing for software, no record, or an owner who hid it", () => {
    expect(custodyExt({ class: "software", verified: false })).toBeUndefined();
    expect(custodyExt(undefined)).toBeUndefined();
    expect(custodyExt({ ...good, hide_in_receipts: true })).toBeUndefined();
  });
});
