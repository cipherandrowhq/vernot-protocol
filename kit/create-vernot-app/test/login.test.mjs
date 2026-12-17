// SPDX-License-Identifier: Apache-2.0
// Browser sign in against a stand in for the VERNOT Cloud portal: the key lands in .vernot/api-key, mode 600.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const pkg = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function fakePortal(answers) {
  const seen = [];
  const srv = createServer((req, res) => {
    let body = ""; req.on("data", (c) => { body += c; });
    req.on("end", () => {
      seen.push({ url: req.url, header: req.headers["x-vernot-portal"], body: JSON.parse(body || "{}") });
      res.setHeader("Content-Type", "application/json");
      if (req.url.endsWith("/cli/device")) return res.end(JSON.stringify({ device_code: "d".repeat(43), user_code: "BCDF-GHJK", verification_uri_complete: "http://127.0.0.1/#cli=BCDF-GHJK", interval: 0.05, expires_in: 5 }));
      const a = answers.shift() ?? { error: "expired_token" };
      res.statusCode = a.error ? 428 : 200;
      res.end(JSON.stringify(a));
    });
  });
  return new Promise((ok) => srv.listen(0, "127.0.0.1", () => ok({ srv, seen, url: `http://127.0.0.1:${srv.address().port}` })));
}
const runCli = (cwd, env, ...a) => new Promise((ok) => {
  const p = spawn(process.execPath, [join(pkg, "index.mjs"), "app", "--no-install", "--login", ...a], { cwd, env: { ...process.env, VERNOT_API_KEY: "", PATH: "", ...env } });
  let out = ""; p.stdout.on("data", (c) => { out += c; }); p.stderr.on("data", (c) => { out += c; });
  p.on("close", (code) => ok({ code, out }));
});

test("approved: the key is saved once, private to the user, and never printed", async () => {
  const f = await fakePortal([{ error: "authorization_pending" }, { api_key: "vn_live_" + "k".repeat(43), team: "Northwind" }]);
  const cwd = mkdtempSync(join(tmpdir(), "cva-login-"));
  const r = await runCli(cwd, { VERNOT_API_URL: f.url });
  f.srv.close();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Your code: BCDF-GHJK/);
  assert.match(r.out, /Signed in to Northwind/);
  assert.doesNotMatch(r.out, /vn_live_/);
  const file = join(cwd, "app/.vernot/api-key");
  assert.equal(readFileSync(file, "utf8").trim(), "vn_live_" + "k".repeat(43));
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.ok(f.seen.every((s) => s.header === "1"), "every call sends X-Vernot-Portal");
  assert.match(f.seen[0].body.client, /^create-vernot-app \d+\.\d+\.\d+$/);
});

test("declined or unreachable: carries on offline with no key", async () => {
  const f = await fakePortal([{ error: "access_denied" }]);
  const cwd = mkdtempSync(join(tmpdir(), "cva-login-"));
  const r = await runCli(cwd, { VERNOT_API_URL: f.url });
  f.srv.close();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /declined/);
  const down = await runCli(mkdtempSync(join(tmpdir(), "cva-login-")), { VERNOT_API_URL: "http://127.0.0.1:9" });
  assert.match(down.out, /Could not reach VERNOT Cloud/);
});

test("--email: the person is emailed a sign up link first, then the sign in code is shown", async () => {
  const f = await fakePortal([{ requested: true, signup: "open" }, { api_key: "vn_live_" + "k".repeat(43), team: "Northwind" }]);
  const cwd = mkdtempSync(join(tmpdir(), "cva-login-"));
  const r = await runCli(cwd, { VERNOT_API_URL: f.url }, "--email", "pat@example.com");
  f.srv.close();
  assert.equal(r.code, 0, r.out);
  assert.equal(f.seen[0].url, "/api/vernot/sandbox/request");
  assert.equal(f.seen[0].body.email, "pat@example.com");
  assert.match(f.seen[0].body.agent_name, /^create-vernot-app /);
  assert.match(r.out, /Emailed pat@example.com a VERNOT Cloud sign up link/);
  assert.ok(r.out.indexOf("Emailed") < r.out.indexOf("Your code"), "sign up link before the sign in code");
  assert.equal(readFileSync(join(cwd, "app/.vernot/api-key"), "utf8").trim(), "vn_live_" + "k".repeat(43));
});

test("--email without an address stops before writing anything", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cva-login-"));
  const r = await runCli(cwd, {}, "--email");
  assert.equal(r.code, 1);
  assert.match(r.out, /--email needs an address/);
});
