// Malformed packages: neither checker may throw, and Python gives the same answers (kit/vernot-py/tests/test_checker_parity.py).
import { describe, expect, it } from "vitest";
import V from "../../../test-vectors/vernot-checker-parity.json";
import { verifyAuditPack } from "../pack/auditCheck";
import { verifyProofPackage } from "../pack/proofPackage";

const blobs = V.blobs as Record<string, string>, trust = V.trust as Record<string, unknown>;
describe("malformed proof packages and audit packs", () => {
  it.each(V.cases.map((c) => [c.id, c] as const))("%s", async (_id, c) => {
    const files = Object.entries(c.files as unknown as Record<string, string>).map(([name, k]) => ({ name, data: Uint8Array.from(atob(blobs[k]), (x) => x.charCodeAt(0)) }));
    const o = c.trust ? { trust: trust[c.trust] as never } : {};
    const v = await (c.kind === "audit" ? verifyAuditPack(files, o) : verifyProofPackage(files, o));
    expect({ ok: v.ok, reason: v.reason ?? null }).toEqual(c.expect);
  });
});
