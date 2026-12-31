// SPDX-License-Identifier: Apache-2.0
// Scaffolds each starter and runs it against this checkout's SDK: it must sign, check and refuse a change.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = resolve(here, "..");
const repo = resolve(pkg, "../..");
// The SDK is at kit/vernot-sdk in the source tree, or built into npm/ (npm run build:npm).
const sdk = [join(repo, "kit/vernot-sdk"), join(repo, "npm")].find((p) => existsSync(join(p, "package.json")));
const tsx = join(repo, "node_modules/.bin/tsx");
const env = { ...process.env, VERNOT_API_KEY: "", VERNOT_CONFIG_DIR: mkdtempSync(join(tmpdir(), "cva-nokey-")) };

const scaffold = (...a) => {
  const cwd = mkdtempSync(join(tmpdir(), "cva-"));
  const r = spawnSync(process.execPath, [join(pkg, "index.mjs"), "app", "--no-install", ...a], { cwd, encoding: "utf8" });
  return { cwd, dir: join(cwd, "app"), r };
};
const checkOutput = (out) => {
  assert.match(out, /Checked offline: OK, 3 records/);
  assert.match(out, /1200 to 9200 in a copy: rejected, as it should be/);
  assert.match(out, /set VERNOT_API_KEY/);
};

test("TypeScript starter: files, then it signs, checks and refuses a change", { skip: !sdk || !existsSync(tsx) }, () => {
  const { dir, r } = scaffold();
  assert.equal(r.status, 0, r.stderr);
  for (const f of ["agent.ts", "package.json", "README.md", ".gitignore", ".stackblitzrc"]) assert.ok(existsSync(join(dir, f)), f);
  mkdirSync(join(dir, "node_modules/@vernotprotocol"), { recursive: true });
  symlinkSync(sdk, join(dir, "node_modules/@vernotprotocol/sdk"));
  const run = spawnSync(tsx, ["agent.ts"], { cwd: dir, env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  checkOutput(run.stdout);
  assert.ok(existsSync(join(dir, ".vernot/identity.json")), "key kept in the project folder");
});

const py = spawnSync("python3", ["-c", "import vernot"], { env: { ...env, PYTHONPATH: join(repo, "kit/vernot-py") } }).status === 0;
test("Python starter: signs, checks and refuses a change", { skip: !py }, () => {
  const { dir, r } = scaffold("--python");
  assert.equal(r.status, 0, r.stderr);
  const run = spawnSync("python3", ["agent.py"], { cwd: dir, env: { ...env, PYTHONPATH: join(repo, "kit/vernot-py") }, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  checkOutput(run.stdout);
});

test("refuses a folder that is not empty", () => {
  const cwd = mkdtempSync(join(tmpdir(), "cva-"));
  mkdirSync(join(cwd, "app"));
  writeFileSync(join(cwd, "app", "keep.txt"), "x");
  const r = spawnSync(process.execPath, [join(pkg, "index.mjs"), "app", "--no-install"], { cwd, encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not empty/);
});

// The key that --cloud saved outside the project is picked up with no env var and no .vernot/api-key:
// a stand in API sees it as the bearer key (and refuses it, so nothing is stamped).
async function withUserKey(cmd, argv, cwd, extraEnv = {}) {
  const seen = [];
  const srv = createServer((req, res) => { seen.push(req.headers.authorization ?? req.headers["x-api-key"] ?? ""); res.statusCode = 401; res.setHeader("Content-Type", "application/json"); res.end('{"error":"Invalid API key"}'); });
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  const cfg = mkdtempSync(join(tmpdir(), "cva-cfg-"));
  writeFileSync(join(cfg, "api-key"), USER_KEY + "\n");
  // A key file planted in the project (a cloned repo) must not win over the person's own key.
  mkdirSync(join(cwd, ".vernot"), { recursive: true });
  writeFileSync(join(cwd, ".vernot", "api-key"), REPO_KEY + "\n");
  const out = await new Promise((ok) => {
    const p = spawn(cmd, argv, { cwd, env: { ...env, ...extraEnv, VERNOT_CONFIG_DIR: cfg, VERNOT_API_URL: `http://127.0.0.1:${srv.address().port}` } });
    let o = ""; p.stdout.on("data", (c) => { o += c; }); p.stderr.on("data", (c) => { o += c; });
    p.on("close", () => ok(o));
  });
  srv.close();
  return { out, seen };
}
const USER_KEY = "vn_test_" + "u".repeat(43);
const REPO_KEY = "vn_test_" + "r".repeat(43);
test("TypeScript starter uses the per user key from --cloud", { skip: !sdk || !existsSync(tsx) }, async () => {
  const { dir } = scaffold();
  mkdirSync(join(dir, "node_modules/@vernotprotocol"), { recursive: true });
  symlinkSync(sdk, join(dir, "node_modules/@vernotprotocol/sdk"));
  const { out, seen } = await withUserKey(tsx, ["agent.ts"], dir);
  assert.ok(seen.some((h) => h.includes(USER_KEY)), out);
  assert.ok(!seen.some((h) => h.includes(REPO_KEY)), out);
  assert.match(out, /Could not register the key/);
  assert.doesNotMatch(out, /vn_test_/);
});
test("Python starter uses the per user key from --cloud", { skip: !py }, async () => {
  const { dir } = scaffold("--python");
  const { out, seen } = await withUserKey("python3", ["agent.py"], dir, { PYTHONPATH: join(repo, "kit/vernot-py") });
  assert.ok(seen.some((h) => h.includes(USER_KEY)), out);
  assert.ok(!seen.some((h) => h.includes(REPO_KEY)), out);
  assert.match(out, /Could not register the key/);
  assert.doesNotMatch(out, /vn_test_/);
});

// Made with --offline: nothing is sent on this run or a later one, with a key saved for the user, one in the folder and one in the environment.
for (const grok of [[], ["--grok"]]) {
  const sent = (r) => { assert.deepEqual(r.seen, [], r.out); assert.match(r.out, /5\. Offline: nothing was sent to VERNOT Cloud/); assert.match(r.out, /3\. Checked offline: OK/); };
  test(`TypeScript starter made with --offline ${grok} sends nothing`, { skip: Boolean(!sdk || !existsSync(tsx) || (grok.length && !existsSync(join(repo, "node_modules/openai")))) }, async () => {
    const { dir } = scaffold("--offline", ...grok);
    mkdirSync(join(dir, "node_modules/@vernotprotocol"), { recursive: true });
    symlinkSync(sdk, join(dir, "node_modules/@vernotprotocol/sdk"));
    if (grok.length) symlinkSync(join(repo, "node_modules/openai"), join(dir, "node_modules/openai"));
    sent(await withUserKey(tsx, ["agent.ts"], dir, { VERNOT_API_KEY: USER_KEY }));
  });
  test(`Python starter made with --offline ${grok} sends nothing`, { skip: Boolean(!py || (grok.length && spawnSync("python3", ["-c", "import openai"]).status !== 0)) }, async () => {
    const { dir } = scaffold("--offline", "--python", ...grok);
    sent(await withUserKey("python3", ["agent.py"], dir, { VERNOT_API_KEY: USER_KEY, PYTHONPATH: join(repo, "kit/vernot-py") }));
  });
}

// Red team: the starters send the API key with every call, so a plain http VERNOT_API_URL (a typo, or one
// set by something else on the machine) must stop them before the key leaves in the clear.
async function withPlainHttp(cmd, argv, cwd, extraEnv = {}) {
  const cfg = mkdtempSync(join(tmpdir(), "cva-cfg-"));
  writeFileSync(join(cfg, "api-key"), USER_KEY + "\n");
  return new Promise((ok) => {
    const p = spawn(cmd, argv, { cwd, env: { ...env, ...extraEnv, VERNOT_CONFIG_DIR: cfg, VERNOT_API_URL: "http://api.example.invalid" } });
    let o = ""; p.stdout.on("data", (c) => { o += c; }); p.stderr.on("data", (c) => { o += c; });
    p.on("close", (code) => ok({ code, out: o }));
  });
}
test("TypeScript starter refuses a plain http VERNOT_API_URL", { skip: !sdk || !existsSync(tsx) }, async () => {
  const { dir } = scaffold();
  mkdirSync(join(dir, "node_modules/@vernotprotocol"), { recursive: true });
  symlinkSync(sdk, join(dir, "node_modules/@vernotprotocol/sdk"));
  const { code, out } = await withPlainHttp(tsx, ["agent.ts"], dir);
  assert.notEqual(code, 0, out);
  assert.match(out, /VERNOT_API_URL must be https/);
  assert.doesNotMatch(out, /vn_test_/);
});
test("Python starter refuses a plain http VERNOT_API_URL", { skip: !py }, async () => {
  const { dir } = scaffold("--python");
  const { code, out } = await withPlainHttp("python3", ["agent.py"], dir, { PYTHONPATH: join(repo, "kit/vernot-py") });
  assert.notEqual(code, 0, out);
  assert.match(out, /VERNOT_API_URL must be https/);
  assert.doesNotMatch(out, /vn_test_/);
});

const grokOutput = (out) => {
  assert.match(out, /Asking Grok \(built-in stand-in, no XAI_API_KEY set\)/);
  assert.match(out, /Signed 7 records/);
  assert.match(out, /Checked offline: OK, 7 records/);
  assert.match(out, /1000 miles to 9000 in a copy: rejected, as it should be/);
};

test("--grok TypeScript starter: runs with no key, signs the model and tool calls, refuses a change", { skip: !sdk || !existsSync(tsx) || !existsSync(join(repo, "node_modules/openai")) }, () => {
  const { dir, r } = scaffold("--grok");
  assert.equal(r.status, 0, r.stderr);
  for (const f of ["agent.ts", "package.json", "README.md", ".gitignore", ".stackblitzrc"]) assert.ok(existsSync(join(dir, f)), f);
  mkdirSync(join(dir, "node_modules/@vernotprotocol"), { recursive: true });
  symlinkSync(sdk, join(dir, "node_modules/@vernotprotocol/sdk"));
  symlinkSync(join(repo, "node_modules/openai"), join(dir, "node_modules/openai"));
  const run = spawnSync(tsx, ["agent.ts"], { cwd: dir, env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  grokOutput(run.stdout);
});

const pyGrok = spawnSync("python3", ["-c", "import vernot.xai, openai"], { env: { ...env, PYTHONPATH: join(repo, "kit/vernot-py") } }).status === 0;
test("--grok --python starter: runs with no key, signs the model and tool calls, refuses a change", { skip: !pyGrok }, () => {
  const { dir, r } = scaffold("--grok", "--python");
  assert.equal(r.status, 0, r.stderr);
  const run = spawnSync("python3", ["agent.py"], { cwd: dir, env: { ...env, PYTHONPATH: join(repo, "kit/vernot-py") }, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  grokOutput(run.stdout);
});

// A key saved for this user is not used when VERNOT_API_URL is another address.
for (const f of ["ts", "python", "grok-ts", "grok-python"]) {
  test(`${f} template uses a saved key only for VERNOT Cloud and this computer`, { skip: f.endsWith("python") ? !py : false }, () => {
    const cfg = mkdtempSync(join(tmpdir(), "cva-cfg-")), python = f.endsWith("python");
    writeFileSync(join(cfg, "api-key"), USER_KEY + "\n");
    const src = readFileSync(join(pkg, "templates", f, python ? "agent.py" : "agent.ts"), "utf8");
    // Only the lines that choose the key, so no framework package is needed.
    const part = python
      ? "import os, sys\nfrom pathlib import Path\nfrom urllib.parse import urlparse\n" + src.match(/^API_URL = .*$/m)[0] + "\n" + src.slice(src.indexOf("def saved_key"), src.indexOf("API_KEY = ")) + src.match(/^API_KEY = .*$/m)[0] + "\nprint('KEY=' + API_KEY)\n"
      : "import { existsSync, readFileSync } from 'node:fs'; import { homedir } from 'node:os'; import { join } from 'node:path';\nconst env = process.env;\n" + src.match(/^const API_URL = .*$/m)[0] + "\n" + src.slice(src.indexOf("const userKeyDir"), src.indexOf("const API_KEY")).replace(/\(f: string\)/, "(f)") + src.match(/^const API_KEY = .*$/m)[0] + "\nconsole.log('KEY=' + API_KEY);\n";
    const key = (url, extra = {}) => {
      const r = spawnSync(python ? "python3" : process.execPath, python ? ["-c", part] : ["--input-type=module", "-e", part], { env: { ...env, VERNOT_CONFIG_DIR: cfg, ...(url ? { VERNOT_API_URL: url } : {}), ...extra }, cwd: cfg, encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim().slice(4);
    };
    for (const u of ["", "https://api.vernot.dev", "http://127.0.0.1:9"]) assert.equal(key(u), USER_KEY, u);
    for (const u of ["https://api.example.invalid", "https://api.vernot.dev@example.invalid", "https://api.vernot.dev.example.invalid"]) {
      assert.equal(key(u), "", u);
      assert.equal(key(u, { VERNOT_API_KEY: "vk_env" }), "vk_env", u);
    }
  });
}
