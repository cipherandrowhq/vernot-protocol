import { describe, it, expect } from "vitest";
import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadOrCreateIdentity } from "../identityFile";

// The workers test pool's file system ignores permission bits; under Node the 0600 mode is
// checked by kit/vernot-py/tests/test_identity_file.py through scripts/trail-interop.ts.
const realFs = typeof navigator === "undefined" || navigator.userAgent !== "Cloudflare-Workers";

describe("loadOrCreateIdentity", () => {
  for (const hybrid of [false, true]) {
    it(`makes the key once, then loads it (hybrid ${hybrid})`, async () => {
      const p = join(mkdtempSync(join(tmpdir(), "vernot-id-")), "keys", "identity.json");
      const a = await loadOrCreateIdentity(p, { hybrid });
      const b = await loadOrCreateIdentity(p);
      expect(b.keyId).toBe(a.keyId);
      expect(b.alg).toBe(hybrid ? "MLDSA44-Ed25519" : "ML-DSA-44");
      if (realFs) expect(statSync(p).mode & 0o777).toBe(0o600);
    });
  }
  for (const alg of ["ML-DSA-65", "ML-DSA-87"] as const) {
    it(`keeps a higher-level key (${alg}) in the same file format`, async () => {
      const p = join(mkdtempSync(join(tmpdir(), "vernot-id-")), "identity.json");
      const a = await loadOrCreateIdentity(p, { alg });
      const b = await loadOrCreateIdentity(p);
      expect(b.alg).toBe(alg);
      expect(b.keyId).toBe(a.keyId);
    });
  }
  it("refuses a file whose key_id does not match", async () => {
    const p = join(mkdtempSync(join(tmpdir(), "vernot-id-")), "identity.json");
    writeFileSync(p, JSON.stringify({ vernot_identity: 1, alg: "ML-DSA-44", key_id: "00".repeat(32), seed: "11".repeat(32) }));
    await expect(loadOrCreateIdentity(p)).rejects.toThrow(/key_id/);
  });
});
