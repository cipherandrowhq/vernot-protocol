// node --test site/vernot/test/witness-claims.nodetest.mjs (after node build.mjs)
// Seven outside witnesses cosign the receipt log every hour, on a staging network (docs/launch/WITNESSES.md).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";

const pages = (dist, claim) => readdirSync(dist, { recursive: true }).filter(f => /\.(html|txt|md|json)$/.test(f))
  .filter(f => claim(readFileSync(new URL(f, dist), "utf8").replace(/<[^>]+>/g, "")));

for (const site of ["vernot", "cipherandrow"]) {
  const dist = new URL(`../../${site}/dist/`, import.meta.url);
  test(`${site}: no page says the log has no outside witness`, { skip: !existsSync(dist) }, () => {
    const old = /no (outside|public|independent) witness(es)? (co)?signs? |no outside witnesses cosign|outside witnesses are (on the roadmap|not live)|Planned, not live yet/i;
    assert.deepEqual(pages(dist, t => old.test(t)), []);
  });
  test(`${site}: no page gives the old count, and a page that says witnesses cosign also says their network is in staging`, { skip: !existsSync(dist) }, () => {
    assert.deepEqual(pages(dist, t => /\btwo (outside )?witnesses (now )?cosign|Two (now do this|sign) every hour|Both sign with Ed25519/i.test(t)), []);
    assert.ok(pages(dist, t => /seven outside witnesses cosign/i.test(t)).length);
    assert.deepEqual(pages(dist, t => /seven outside witnesses cosign/i.test(t) && !/still in staging/i.test(t)), []);
    assert.deepEqual(pages(dist, t => /production witness/i.test(t)), []);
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
