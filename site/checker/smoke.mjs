// Runs the BUILT bundle (assets/checker.js) the way the page does: every demo sample through
// check(), plus the home page example. Exit 1 if a verdict is not what the sample is meant to show.
//   node site/vernot/checker/smoke.mjs
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const HERE = dirname(fileURLToPath(import.meta.url));
const ctx = { console, crypto: globalThis.crypto, TextEncoder, TextDecoder, atob, btoa, performance, fetch, URL, setTimeout, clearTimeout };
vm.runInNewContext(readFileSync(join(HERE, "../assets/checker.js"), "utf8") + "\n;globalThis.VernotChecker = VernotChecker;", ctx);
const C = ctx.VernotChecker;
const demo = await C.makeDemo();
const samples = await demo.samples();
const opts = () => ({ keys: demo.keys, receiptTrust: demo.receiptTrust, seen: C.newSeenList() });
let bad = 0;
const rows = [];
for (const [name, s] of Object.entries(samples)) {
  const r = await C.check(s.wire, s.receipt, opts());
  rows.push([name, r.verdict]);
}
const ex = await demo.example("Load trailer 14 at door 3");
const exr = await C.check(ex.wire, ex.receipt, opts());
rows.push(["home example", exr.verdict]);
// What each sample is meant to show on the page. A new sample needs a line here.
const WANT = { valid: "valid", tampered: "invalid", revoked: "invalid", old: "review", unknown: "invalid", unsigned: "unsigned", hybrid: "valid", "home example": "valid" };
for (const [name, verdict] of rows) {
  const want = [WANT[name] ?? "(no expectation set)"];
  const ok = want.includes(verdict);
  if (!ok) bad++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${verdict}${ok ? "" : ` (want ${want.join(" or ")})`}`);
}
process.exit(bad ? 1 : 0);
