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

// Outside timestamp services date the log every hour (src/vernot/receipts/anchor.ts), so no English page may say the time
// rests on our clock alone, or that the hosted log is not running.
for (const site of ["vernot", "cipherandrow"]) {
  const dist = new URL(`../../${site}/dist/`, import.meta.url);
  test(`${site}: no page says the time rests only on our clock`, { skip: process.env.ANCHORING === "0" || process.env.CLOUD_OPEN !== "1" || !existsSync(dist) }, () => {
    const claim = /time rests on trust in our clock|Not deployed yet\. The receipt log/i;
    const files = readdirSync(dist, { recursive: true }).filter(f => /\.(html|txt|md|json)$/.test(f));
    assert.deepEqual(files.filter(f => claim.test(readFileSync(new URL(f, dist), "utf8").replace(/<[^>]+>/g, ""))), []);
  });
}
