import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Both MFA setup screens must say so, and open the typed key, when qr.js did not load.
for (const f of ["../admin/admin.js", "../portal/portal.js"]) {
  test(`${f} explains a missing QR code`, () => {
    const s = readFileSync(new URL(f, import.meta.url), "utf8");
    assert.match(s, /The QR code did not load/);
    assert.match(s, /<details class="mfa-key"\$\{window\.VernotQR \? "" : " open"\}>/);
  });
}
