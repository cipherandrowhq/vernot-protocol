// The launch build pins the production registry key on the checker and receipt viewer, and only there.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const build = (env) => {
  const out = mkdtempSync(join(tmpdir(), "pin-"));
  execFileSync("node", [new URL("../build.mjs", import.meta.url).pathname], { env: { ...process.env, ...env, OUT_DIR: out }, stdio: "ignore" });
  return out;
};
const tag = (html, n) => html.match(new RegExp(`<meta name="${n}" content="([^"]*)">`))?.[1];

test("launch build pins the registry URL and a 1,312-byte ML-DSA-44 key on checker and receipts only", () => {
  const out = build({ LAUNCH: "1", LAUNCH_DATE: "2026-12-13" });
  for (const f of ["checker.html", "receipts.html"]) {
    const html = readFileSync(join(out, f), "utf8");
    assert.match(tag(html, "vernot-registry"), /^https:\/\/api\.[^/]+\/api\/vernot$/);
    assert.equal(Buffer.from(tag(html, "vernot-registry-pk"), "base64url").length, 1312);
  }
  assert.equal(tag(readFileSync(join(out, "index.html"), "utf8"), "vernot-registry-pk"), undefined);
});

test("preview build carries no registry pin", () => {
  const out = build({ LAUNCH: "" });
  assert.equal(tag(readFileSync(join(out, "checker.html"), "utf8"), "vernot-registry-pk"), undefined);
});
