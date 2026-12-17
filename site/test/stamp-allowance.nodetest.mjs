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
const AMOUNT = /(\d[\d,]*) (?:free )?(?:test )?(?:stamps )?a month/gi;
const RATE = /(\d[\d,]*) (?:stamps |messages )?a minute/gi;

test("site prices match the billing code", { skip: !codeThere && "no Cloud source" }, () => {
  const usage = read("src/vernot/usage.ts");
  assert.equal(num(read("site/vernot/content/site.mjs"), /free: ([\d_]+),/), num(usage, /free: ([\d_]+),/));
});

test("every sandbox allowance matches sandbox.ts and says how long it lasts", { skip: !codeThere && "no Cloud source" }, () => {
  const ts = read("src/vernot/portal/sandbox.ts");
  const k = name => num(ts, new RegExp(`export const ${name} = ([\\d_]+)`));
  const [stamps, rate, days] = [k("SANDBOX_STAMPS"), k("SANDBOX_RATE"), k("SANDBOX_DAYS")];
  const free = num(read("src/vernot/usage.ts"), /free: ([\d_]+),/);
  const bad = [];
  let seen = 0;
  for (const f of FILES) {
    for (const c of chunks(f, read(f))) {
      if (!/sandbox/i.test(c)) continue;
      const amounts = [...c.matchAll(AMOUNT)].map(m => Number(m[1].replace(/,/g, "")));
      const sandboxAmounts = amounts.filter(a => a !== free || !/free (plan|tier)/i.test(c));
      if (!sandboxAmounts.length) continue;
      seen++;
      for (const a of sandboxAmounts) if (a !== stamps) bad.push(`${f}: ${a} a month, code says ${stamps}: ${c.trim().slice(0, 160)}`);
      for (const m of c.matchAll(RATE)) if (Number(m[1].replace(/,/g, "")) !== rate) bad.push(`${f}: ${m[1]} a minute, code says ${rate}`);
      if (!c.includes(`${days} days`)) bad.push(`${f}: sandbox allowance without "${days} days": ${c.trim().slice(0, 160)}`);
    }
  }
  assert.ok(seen >= FILES.length, `expected a sandbox allowance in each file, found ${seen}`);
  // cipherandrow.com's sandbox guide builds its copy from this object.
  const sbx = read("site/cipherandrow/content/guides-more.mjs");
  assert.deepEqual([num(sbx, /SBX = \{ stamps: ([\d_]+)/), num(sbx, /days: ([\d_]+), perMinute/), num(sbx, /perMinute: ([\d_]+) \}/)], [stamps, days, rate]);
  assert.deepEqual(bad, []);
});
