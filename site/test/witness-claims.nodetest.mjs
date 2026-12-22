// node --test site/vernot/test/witness-claims.nodetest.mjs (after node build.mjs)
// No outside witness cosigns the receipt log until WITNESSES=1 (docs/launch/WITNESSES.md), so no page may say one does.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";

for (const site of ["vernot", "cipherandrow"]) {
  const dist = new URL(`../../${site}/dist/`, import.meta.url);
  test(`${site}: no page says outside witnesses already cosign the log`, { skip: process.env.WITNESSES === "1" || !existsSync(dist) }, () => {
    const claim = /(is|are|and) cosigned by (outside|independent|public) witness|outside witnesses now cosign/i;
    const files = readdirSync(dist, { recursive: true }).filter(f => /\.(html|txt|md|json)$/.test(f));
    assert.deepEqual(files.filter(f => claim.test(readFileSync(new URL(f, dist), "utf8").replace(/<[^>]+>/g, ""))), []);
  });
}
