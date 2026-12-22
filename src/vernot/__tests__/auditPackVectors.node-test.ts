// The auditor's check over test-vectors/vernot-audit-pack.json: the verdict every checker must give.
// kit/vernot-py/tests/test_audit_check.py runs the same cases. The packs are written by VERNOT Cloud's own code.
//   npx vitest run -c vitest.state-node.config.mts src/vernot/__tests__/auditPackVectors.node-test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AUDIT_REASONS } from "../pack/auditCheck";
import { runCase, type AuditVectors } from "../../../test-vectors/audit-pack-cases";

const DOC = JSON.parse(readFileSync(join(__dirname, "../../../test-vectors/vernot-audit-pack.json"), "utf8")) as AuditVectors;

describe("audit pack vectors", () => {
  it.each(DOC.cases.map((c) => [c.id, c] as const))("%s", async (_id, c) => {
    const v = await runCase(DOC, c);
    expect(v).toEqual(c.expect);
    expect(v.ok || (v.reason as string) in AUDIT_REASONS).toBe(true);
  });
  it("has a case for every code", () => {
    const seen = new Set(DOC.cases.map((c) => (c.expect as { reason?: string }).reason));
    expect(Object.keys(AUDIT_REASONS).filter((r) => !seen.has(r)).sort()).toEqual([]);
  });
});
