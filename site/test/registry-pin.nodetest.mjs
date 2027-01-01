// The launch build pins the production registry, receipt log and attester keys on the pages that check
// messages and receipts, and only there.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";

const build = (env) => {
  const out = mkdtempSync(join(tmpdir(), "pin-"));
  execFileSync("node", [new URL("../build.mjs", import.meta.url).pathname], { env: { ...process.env, ...env, OUT_DIR: out }, stdio: "ignore" });
  return out;
};
const tag = (html, n) => html.match(new RegExp(`<meta name="${n}" content="([^"]*)">`))?.[1];

test("launch build pins the registry URL and a 1,312-byte ML-DSA-44 key on checker and receipts only", () => {
  const out = build({ LAUNCH: "1", LAUNCH_DATE: "2026-12-13" });
  for (const f of ["verify.html", "receipts.html"]) {
    const html = readFileSync(join(out, f), "utf8");
    assert.match(tag(html, "vernot-registry"), /^https:\/\/api\.[^/]+\/api\/vernot$/);
    assert.equal(Buffer.from(tag(html, "vernot-registry-pk"), "base64url").length, 1312);
  }
  assert.equal(tag(readFileSync(join(out, "index.html"), "utf8"), "vernot-registry-pk"), undefined);
});

test("launch build pins the receipt log and attester on every page that checks a stamp", async () => {
  const out = build({ LAUNCH: "1", LAUNCH_DATE: "2026-12-13" });
  const ctx = vm.createContext({ console, crypto: globalThis.crypto, TextEncoder, TextDecoder, atob, btoa, performance, fetch, URL, setTimeout, clearTimeout });
  vm.runInContext(readFileSync(join(out, "assets/checker.js"), "utf8") + ";globalThis.VernotChecker = VernotChecker;", ctx);
  const checks = readdirSync(out, { recursive: true }).filter((f) => f.endsWith(".html"))
    .map((f) => [f, readFileSync(join(out, f), "utf8")])
    .filter(([, html]) => /assets\/(checker|viewer|link)-ui\.js/.test(html));
  for (const f of ["verify.html", "receipts.html", "r/index.html"]) assert.ok(checks.some(([n]) => n === f), f);
  for (const [f, html] of checks) {
    // The page builds its receipt trust from these three tags and refuses every stamp when one is missing.
    const trust = await ctx.VernotChecker.liveReceiptTrust(tag(html, "vernot-log-pk"), tag(html, "vernot-receipt-origin"), tag(html, "vernot-attester-pk"), tag(html, "vernot-shard-pks"));
    assert.equal(trust.logPk.length, 1312, f);
    assert.equal(trust.origin, "vernot.dev/receipts", f);
    assert.deepEqual(Array.from(trust.shards, (s) => s.origin), Array.from({ length: 9 }, (_, i) => `vernot.dev/receipts/s${i + 1}`), f);
  }
  assert.equal(tag(readFileSync(join(out, "index.html"), "utf8"), "vernot-log-pk"), undefined);
});

test("preview build carries no registry or receipt log pin", () => {
  const out = build({ LAUNCH: "" });
  const html = readFileSync(join(out, "verify.html"), "utf8");
  for (const n of ["vernot-registry-pk", "vernot-log-pk", "vernot-receipt-origin", "vernot-attester-pk", "vernot-shard-pks"]) assert.equal(tag(html, n), undefined);
});
