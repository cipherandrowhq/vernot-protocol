import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { loadKeys, signingKey } from "../src/vernot";

describe("a damaged keys.json", () => {
  it("is named in the error, and its secret keys are not printed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vn-keys-"));
    for (const text of ["SECRET", `{"sign_secret":"SECRET`, "null"]) {
      writeFileSync(join(dir, "keys.json"), text);
      for (const f of [() => signingKey(dir), () => loadKeys(dir)]) {
        const said = await f().then(() => "no error", (e) => inspect(e));
        expect(said).toContain("not a VERNOT key file");
        expect(said).not.toContain("SECRET");
      }
    }
  });
});
