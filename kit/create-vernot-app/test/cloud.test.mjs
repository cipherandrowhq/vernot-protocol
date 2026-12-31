// SPDX-License-Identifier: Apache-2.0
// --cloud: browser sign in with no terminal, and the key saved for the user outside the project.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const pkg = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const KEY = "vn_live_" + "c".repeat(43);

function fakePortal(answers) {
  const seen = [];
  const srv = createServer((req, res) => {
    let body = ""; req.on("data", (c) => { body += c; });
    req.on("end", () => {
      seen.push({ url: req.url, body: JSON.parse(body || "{}") });
      res.setHeader("Content-Type", "application/json");
      if (req.url.endsWith("/cli/device")) return res.end(JSON.stringify({ device_code: "d".repeat(43), user_code: "BCDF-GHJK", verification_uri_complete: "http://127.0.0.1/#cli=BCDF-GHJK", interval: 0.05, expires_in: 5 }));
      if (req.url.endsWith("/sandbox/request")) return res.end(JSON.stringify({ requested: true }));
      const a = answers.shift() ?? { error: "expired_token" };
      res.statusCode = a.error ? 428 : 200;
      res.end(JSON.stringify(a));
    });
  });
  return new Promise((ok) => srv.listen(0, "127.0.0.1", () => ok({ srv, seen, url: `http://127.0.0.1:${srv.address().port}` })));
}
// Spawned with pipes, so there is no terminal: --cloud must sign in anyway (an agent runs it).
const runCli = (cwd, env, ...a) => new Promise((ok) => {
  const p = spawn(process.execPath, [join(pkg, "index.mjs"), "app", "--no-install", ...a], { cwd, env: { ...process.env, VERNOT_API_KEY: "", VERNOT_CONFIG_DIR: "", XDG_CONFIG_HOME: "", PATH: "", ...env } });
  let out = ""; p.stdout.on("data", (c) => { out += c; }); p.stderr.on("data", (c) => { out += c; });
  p.on("close", (code) => ok({ code, out }));
});
const tmp = (p) => mkdtempSync(join(tmpdir(), p));

test("--cloud with no terminal: signs in, saves the key in the user config folder, not in the project", async () => {
  const f = await fakePortal([{ error: "authorization_pending" }, { api_key: KEY, team: "Northwind" }]);
  const cwd = tmp("cva-cloud-"), cfg = tmp("cva-cfg-");
  const r = await runCli(cwd, { VERNOT_API_URL: f.url, XDG_CONFIG_HOME: cfg }, "--cloud");
  f.srv.close();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Your code: BCDF-GHJK/);
  assert.match(r.out, /Signed in to Northwind\. Key saved for this user in .*vernot.api-key, outside the project/);
  assert.doesNotMatch(r.out, /vn_live_/, "the key is never printed");
  const file = join(cfg, "vernot", "api-key");
  assert.equal(readFileSync(file, "utf8").trim(), KEY);
  if (process.platform !== "win32") {
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(dirname(file)).mode & 0o077, 0, "config folder not readable by others");
  }
  assert.ok(!existsSync(join(cwd, "app", ".vernot", "api-key")), "no key in the project folder");
});

test("--cloud reuses a saved key without calling the portal", async () => {
  const f = await fakePortal([]);
  const cfg = tmp("cva-cfg-");
  writeFileSync(join(cfg, "api-key"), KEY + "\n");
  const r = await runCli(tmp("cva-cloud-"), { VERNOT_API_URL: f.url, VERNOT_CONFIG_DIR: cfg }, "--cloud");
  f.srv.close();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Using your VERNOT Cloud key in/);
  assert.doesNotMatch(r.out, /vn_live_|Your code/);
  assert.equal(f.seen.length, 0);
});

test("--cloud does not use a saved key for another address", async () => {
  const cfg = tmp("cva-cfg-");
  writeFileSync(join(cfg, "api-key"), KEY + "\n");
  const r = await runCli(tmp("cva-cloud-"), { VERNOT_API_URL: "https://api.example.invalid", VERNOT_CONFIG_DIR: cfg }, "--cloud");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /your saved key is not used\. Set VERNOT_API_KEY for that address/);
  assert.doesNotMatch(r.out, /vn_live_|Using your VERNOT Cloud key/);
});

test("--cloud falls back to ~/.config/vernot when XDG_CONFIG_HOME is unset", { skip: process.platform === "win32" }, async () => {
  const f = await fakePortal([{ api_key: KEY }]);
  const home = tmp("cva-home-");
  const r = await runCli(tmp("cva-cloud-"), { VERNOT_API_URL: f.url, HOME: home }, "--cloud");
  f.srv.close();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Key saved for this user in ~\/\.config\/vernot\/api-key/);
  assert.equal(readFileSync(join(home, ".config", "vernot", "api-key"), "utf8").trim(), KEY);
});

test("--cloud --python signs in too, and --email still goes first", async () => {
  const f = await fakePortal([{ api_key: KEY }]);
  const cfg = tmp("cva-cfg-");
  const r = await runCli(tmp("cva-cloud-"), { VERNOT_API_URL: f.url, VERNOT_CONFIG_DIR: cfg }, "--python", "--cloud", "--email", "pat@example.com");
  f.srv.close();
  assert.equal(r.code, 0, r.out);
  assert.equal(f.seen[0].url, "/api/vernot/sandbox/request");
  assert.ok(r.out.indexOf("Emailed") < r.out.indexOf("Your code"));
  assert.equal(readFileSync(join(cfg, "api-key"), "utf8").trim(), KEY);
  assert.match(r.out, /python agent\.py/);
});

test("--cloud declined: carries on offline and saves nothing", async () => {
  const f = await fakePortal([{ error: "access_denied" }]);
  const cfg = tmp("cva-cfg-");
  const r = await runCli(tmp("cva-cloud-"), { VERNOT_API_URL: f.url, VERNOT_CONFIG_DIR: cfg }, "--cloud");
  f.srv.close();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /declined/);
  assert.ok(!existsSync(join(cfg, "api-key")));
});

test("--cloud with VERNOT_API_KEY set: no sign in", async () => {
  const f = await fakePortal([]);
  const r = await runCli(tmp("cva-cloud-"), { VERNOT_API_URL: f.url, VERNOT_API_KEY: KEY, VERNOT_CONFIG_DIR: tmp("cva-cfg-") }, "--cloud");
  f.srv.close();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /VERNOT_API_KEY is set, so no sign in/);
  assert.equal(f.seen.length, 0);
});

test("--cloud with --offline stops before writing anything", async () => {
  const cwd = tmp("cva-cloud-");
  const r = await runCli(cwd, {}, "--cloud", "--offline");
  assert.equal(r.code, 1);
  assert.match(r.out, /Pick one/);
  assert.ok(!existsSync(join(cwd, "app")));
});

for (const [a, b] of [["--email", "--offline"], ["--login", "--offline"], ["--cloud", "--no-sign-in"]]) test(`${a} with ${b} stops before anything is sent`, async () => {
  const f = await fakePortal([]), cwd = tmp("cva-cloud-");
  const r = await runCli(cwd, { VERNOT_API_URL: f.url }, ...(a === "--email" ? [a, "pat@example.com"] : [a]), b);
  f.srv.close();
  assert.equal(r.code, 1);
  assert.match(r.out, /Pick one/);
  assert.equal(f.seen.length, 0);
  assert.ok(!existsSync(join(cwd, "app")));
});

test("--offline leaves its mark in the folder, --no-sign-in does not, and signing in there takes it away", async () => {
  const f = await fakePortal([{ api_key: KEY, team: "Northwind" }]), cwd = tmp("cva-cloud-"), mark = join(cwd, "app", ".vernot", "offline");
  assert.equal((await runCli(cwd, { VERNOT_API_URL: f.url }, "--offline")).code, 0);
  assert.ok(existsSync(mark));
  assert.equal(f.seen.length, 0);
  const out = await new Promise((ok) => {
    const p = spawn(process.execPath, [join(pkg, "index.mjs"), "--cloud"], { cwd: join(cwd, "app"), env: { ...process.env, VERNOT_API_KEY: "", XDG_CONFIG_HOME: "", PATH: "", VERNOT_API_URL: f.url, VERNOT_CONFIG_DIR: tmp("cva-cfg-") } });
    let o = ""; p.stdout.on("data", (c) => { o += c; }); p.stderr.on("data", (c) => { o += c; }); p.on("close", () => ok(o));
  });
  f.srv.close();
  assert.match(out, /Signed in to Northwind/);
  assert.ok(!existsSync(mark));
  const plain = tmp("cva-cloud-");
  assert.equal((await runCli(plain, {}, "--no-sign-in")).code, 0);
  assert.ok(!existsSync(join(plain, "app", ".vernot", "offline")));
});

test("without --cloud and no terminal: nothing signs in (unchanged)", async () => {
  const f = await fakePortal([]);
  const r = await runCli(tmp("cva-cloud-"), { VERNOT_API_URL: f.url, VERNOT_CONFIG_DIR: tmp("cva-cfg-") });
  f.srv.close();
  assert.equal(r.code, 0, r.out);
  assert.equal(f.seen.length, 0);
});

test("red team: --cloud refuses a plain http VERNOT_API_URL before asking for a key", async () => {
  const r = await runCli(tmp("cva-cloud-"), { VERNOT_API_URL: "http://api.example.invalid", VERNOT_CONFIG_DIR: tmp("cva-cfg-") }, "--cloud");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /VERNOT_API_URL must be https/);
});

test("--cloud with no name inside a starter signs in there and makes no second project", async () => {
  const f = await fakePortal([{ api_key: KEY, team: "Northwind" }]);
  const cwd = tmp("cva-cloud-"), cfg = tmp("cva-cfg-");
  await runCli(cwd, {}, "--offline");
  const out = await new Promise((ok) => {
    const p = spawn(process.execPath, [join(pkg, "index.mjs"), "--cloud"], { cwd: join(cwd, "app"), env: { ...process.env, VERNOT_API_KEY: "", XDG_CONFIG_HOME: "", PATH: "", VERNOT_API_URL: f.url, VERNOT_CONFIG_DIR: cfg } });
    let o = ""; p.stdout.on("data", (c) => { o += c; }); p.stderr.on("data", (c) => { o += c; }); p.on("close", () => ok(o));
  });
  f.srv.close();
  assert.match(out, /only signs you in/); assert.match(out, /Next: npm start/);
  assert.equal(readFileSync(join(cfg, "api-key"), "utf8").trim(), KEY);
  assert.ok(!existsSync(join(cwd, "app", "vernot-quickstart")), "no nested project");
});

test("a damaged saved key (a UTF-16 file) is named, not used and never printed", async () => {
  const f = await fakePortal([]);
  const cwd = tmp("cva-bad-"), cfg = tmp("cva-cfg-");
  writeFileSync(join(cfg, "api-key"), Buffer.from("\ufeffvn_live_SECRET\r\n", "utf16le"));
  const r = await runCli(cwd, { VERNOT_API_URL: f.url, VERNOT_CONFIG_DIR: cfg }, "--cloud");
  f.srv.close();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /is damaged/);
  assert.ok(!r.out.replaceAll("\0", "").includes("SECRET"), "printed the key");
});
