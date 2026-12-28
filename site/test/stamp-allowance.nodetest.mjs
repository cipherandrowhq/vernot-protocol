// node --test test/stamp-allowance.nodetest.mjs
// The sandbox (SANDBOX_STAMPS a month, SANDBOX_RATE a minute, SANDBOX_DAYS days) and the free plan
// (STAMP_PRICE.free a month) are two different allowances. Every hand written statement of the sandbox
// numbers must match the code and say how long the sandbox lasts, so it cannot be read as the free plan.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const ROOT = new URL("../../../", import.meta.url);
const read = p => readFileSync(new URL(p, ROOT), "utf8");
const num = (text, re) => Number(text.match(re)[1].replace(/[_,]/g, ""));
const codeThere = existsSync(new URL("src/vernot/portal/sandbox.ts", ROOT)) && existsSync(new URL("src/vernot/usage.ts", ROOT));
// The numbers live in one file that the worker and both sites read (src/vernot/portal/cloud-terms.json).
// Read only with the Cloud source: the open repo has the site at another depth and skips both tests.
const TERMS = codeThere ? JSON.parse(read("src/vernot/portal/cloud-terms.json")) : null;

// English sources that state the sandbox numbers by hand. Translations copy them, so fix them here first.
const FILES = [
  "site/vernot/content/byos.mjs",
  "site/vernot/content/aeo.mjs",
  "site/vernot/content/posts-020.mjs",
  "kit/vernot-gateway/PILOT.md",
  "kit/vernot-sdk/QUICKSTART.md",
  "kit/vernot-py/STAMPING.md",
  "docs/vernot/CUSTOMER-PORTAL.md",
  "docs/launch/DESIGN-PARTNER-LOI.md",
];

// A statement: one line of a .mjs file, one paragraph or list item of a .md file.
const chunks = (path, text) => path.endsWith(".md")
  ? text.split(/\n\s*\n|\n(?=\s*[-*] )|\n(?=\d+\. )/).map(s => s.replace(/\s+/g, " "))
  : text.split("\n");
const AMOUNT = /(\d[\d,]*) (?:free )?(?:test )?(?:stamps |receipts )?a month/gi;
const RATE = /(\d[\d,]*) (?:stamps |messages )?a minute/gi;

test("site prices match the billing code", { skip: !codeThere && "no Cloud source" }, () => {
  // Both read the free plan from cloud-terms.json, so they cannot drift.
  assert.match(read("src/vernot/usage.ts"), /free: TERMS\.free_plan\.stamps_a_month/);
  assert.match(read("site/vernot/content/site.mjs"), /free: TERMS\.free_plan\.stamps_a_month/);
  assert.match(read("site/cipherandrow/content/site.mjs"), /free: TERMS\.free_plan\.stamps_a_month/);
});

test("every sandbox allowance matches sandbox.ts and says how long it lasts", { skip: !codeThere && "no Cloud source" }, () => {
  const ts = read("src/vernot/portal/sandbox.ts");
  for (const k of ["stamps_a_month", "per_minute", "days"]) assert.match(ts, new RegExp(`TERMS\\.sandbox\\.${k}`), `sandbox.ts reads ${k} from cloud-terms.json`);
  const [stamps, rate, days] = [TERMS.sandbox.stamps_a_month, TERMS.sandbox.per_minute, TERMS.sandbox.days];
  const free = TERMS.free_plan.stamps_a_month;
  const bad = [];
  let seen = 0;
  for (const f of FILES) {
    for (const c of chunks(f, read(f))) {
      if (!/sandbox/i.test(c)) continue;
      // Built from cloud-terms.json: right by construction, as long as it also says how long it lasts.
      if (/TERMS\.sandbox\.stamps_a_month/.test(c)) { seen++; if (!/TERMS\.sandbox\.days/.test(c)) bad.push(`${f}: sandbox allowance without its days: ${c.trim().slice(0, 160)}`); continue; }
      const amounts = [...c.matchAll(AMOUNT)].map(m => Number(m[1].replace(/,/g, "")));
      // One amount in a statement that names the free plan is the free plan's. The two can be equal, so drop one, not all.
      const plan = /free (plan|tier)/i.test(c) ? amounts.indexOf(free) : -1;
      const sandboxAmounts = amounts.filter((_, i) => i !== plan);
      if (!sandboxAmounts.length) continue;
      seen++;
      for (const a of sandboxAmounts) if (a !== stamps) bad.push(`${f}: ${a} a month, code says ${stamps}: ${c.trim().slice(0, 160)}`);
      for (const m of c.matchAll(RATE)) if (Number(m[1].replace(/,/g, "")) !== rate) bad.push(`${f}: ${m[1]} a minute, code says ${rate}`);
      if (!c.includes(`${days} days`)) bad.push(`${f}: sandbox allowance without "${days} days": ${c.trim().slice(0, 160)}`);
    }
  }
  assert.ok(seen >= FILES.length, `expected a sandbox allowance in each file, found ${seen}`);
  // cipherandrow.com's sandbox guide builds its copy from this object.
  assert.match(read("site/cipherandrow/content/guides-more.mjs"), /SBX = \{ stamps: SANDBOX\.stamps, days: SANDBOX\.days, perMinute: SANDBOX\.rate \}/);
  assert.deepEqual(bad, []);
});
