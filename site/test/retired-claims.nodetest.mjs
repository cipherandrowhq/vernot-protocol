// Claims retired on 16 Dec 2026 (cold start adoption review): none may appear on an English page or in the crawler files.
// The gateway is built from source, not "free in 2 minutes"; no compliance certification is claimed; receivers ignore
// headers they do not check; other products already ship ML-DSA, so never "first post quantum".
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";

const dist = new URL("../dist/", import.meta.url).pathname;
const LANG = /^([a-z]{2}|zh-Han[st])$/;
const files = d => readdirSync(d).flatMap(f => { const p = join(d, f); return statSync(p).isDirectory() ? (d === dist && LANG.test(f) ? [] : files(p)) : /\.(html|md|txt)$/.test(f) ? [p] : []; });
const RETIRED = [
  /gateway[^.]{0,60}\b(in (2|two) minutes|2 minute)/i,
  /\b(EU AI Act|SOC ?2|DORA|HIPAA)[ -](compliant|certified)\b/i,
  /every (outbound )?request is (a )?distribution/i,
  /\bfirst post[ -]?quantum (verified|signed|signature|agent)/i,
];

test("no retired claim on an English page or crawler file", () => {
  assert.ok(existsSync(dist), "build first");
  const hits = [];
  for (const f of files(dist)) {
    const t = readFileSync(f, "utf8").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    for (const re of RETIRED) for (const m of t.matchAll(new RegExp(re.source, "gi"))) {
      // A denial is fine ("does not make a system HIPAA compliant", "we are not SOC 2 certified").
      if (/\b(not|no|never|nor|without)\b[^.]{0,60}$/i.test(t.slice(Math.max(0, m.index - 80), m.index))) continue;
      // So is a question ("Is VERNOT SOC 2 certified? No.").
      if (t[m.index + m[0].length] === "?") continue;
      hits.push(`${f.slice(dist.length)}: ${m[0]}`);
    }
  }
  assert.deepEqual(hits, []);
});
