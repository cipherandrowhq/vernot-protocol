import { describe, expect, it } from "vitest";
import { receiptReadAllowed, readGrantTokenHash, newReadGrantToken, type ReadGrant } from "../receipts/readAccess";

const SK = "a".repeat(64), RK = "b".repeat(64);
const owners: Record<string, string> = { [SK]: "co-s", [RK]: "co-r" };
const ownerOf = async (k: string) => owners[k] ?? null;
const NOW = Date.parse("2026-12-06T12:00:00Z");
const grant = (p: Partial<ReadGrant> = {}): ReadGrant => ({ id: "rg_1", owner_company: "co-s", token_sha256: "", key_ids: [SK], label: "", created_at: "2026-12-01T00:00:00Z", expires_at: "2026-12-07T00:00:00Z", revoked_at: null, ...p });
const parties = { signer_key_id: SK, recipient_key_id: RK };

describe("receiptReadAllowed", () => {
  it("allows the stamper and either key owner, not another company", async () => {
    expect(await receiptReadAllowed(parties, { companyId: "co-x", stamped: true }, ownerOf, NOW)).toBe(true);
    expect(await receiptReadAllowed(parties, { companyId: "co-s", stamped: false }, ownerOf, NOW)).toBe(true);
    expect(await receiptReadAllowed(parties, { companyId: "co-r", stamped: false }, ownerOf, NOW)).toBe(true);
    expect(await receiptReadAllowed(parties, { companyId: "co-x", stamped: false }, ownerOf, NOW)).toBe(false);
    expect(await receiptReadAllowed(parties, { companyId: null, stamped: true }, ownerOf, NOW)).toBe(false);
  });

  it("a grant works while live, for its keys, and only while its issuer still owns the key", async () => {
    const c = (g: ReadGrant) => receiptReadAllowed(parties, { companyId: null, stamped: false, grant: g }, ownerOf, NOW);
    expect(await c(grant())).toBe(true);
    expect(await c(grant({ expires_at: "2026-12-06T11:59:59Z" }))).toBe(false);
    expect(await c(grant({ revoked_at: "2026-12-05T00:00:00Z" }))).toBe(false);
    expect(await c(grant({ key_ids: ["c".repeat(64)] }))).toBe(false);
    expect(await c(grant({ owner_company: "co-old" }))).toBe(false);
    // A grant from the recipient's owner for the recipient key also works.
    expect(await c(grant({ owner_company: "co-r", key_ids: [RK] }))).toBe(true);
  });

  it("tokens are random and stored by hash", () => {
    const a = newReadGrantToken(), b = newReadGrantToken();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^vrg_[A-Za-z0-9_-]{43}$/);
    expect(readGrantTokenHash(a)).toMatch(/^[0-9a-f]{64}$/);
  });
});
