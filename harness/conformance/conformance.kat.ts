// Runs the public conformance suite (conformance/) in process against the TypeScript reference,
// and checks the suite is consistent: file hashes match suite.json and every expected error code
// is in spec Section 14. The same cases run over stdin for other languages: conformance/README.md.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { handle } from "../../conformance/adapters/ts.mts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const dir = join(root, "conformance");
const suite = JSON.parse(readFileSync(join(dir, "suite.json"), "utf8")) as {
  spec_error_codes: string[]; files: { file: string; op: string; sha256: string; cases: number }[];
};

describe("conformance suite", () => {
  it("suite.json matches the vector files and spec Section 14", () => {
    const spec = readFileSync(join(root, "docs/spec/VERNOT-SPEC.md"), "utf8");
    // The main table only: 14.1 and 14.2 are separate result sets (as in conformance/generate.mts).
    const start = spec.indexOf("\n## 14. Error codes"), sub = spec.indexOf("\n### 14.1", start);
    const s14 = spec.slice(start, sub > 0 ? sub : spec.indexOf("\n## 15.", start));
    expect(suite.spec_error_codes).toEqual([...s14.matchAll(/^\| `([a-z_]+)` \|/gm)].map((m) => m[1]));
    for (const f of suite.files) {
      const text = readFileSync(join(dir, "vectors", f.file), "utf8");
      expect(createHash("sha256").update(text).digest("hex"), f.file).toBe(f.sha256);
      expect(JSON.parse(text).cases.length, f.file).toBe(f.cases);
    }
  });

  for (const f of suite.files) {
    const data = JSON.parse(readFileSync(join(dir, "vectors", f.file), "utf8")) as { cases: { id: string; input: unknown; expect: unknown }[] };
    describe(f.op, () => {
      for (const c of data.cases) {
        it(c.id, async () => {
          expect(await handle(f.op, c.input)).toEqual(c.expect);
          for (const r of Array.isArray(c.expect) ? c.expect : [c.expect]) {
            const e = (r as { error?: string }).error;
            if (e !== undefined) expect(suite.spec_error_codes).toContain(e);
          }
        });
      }
    });
  }
});
