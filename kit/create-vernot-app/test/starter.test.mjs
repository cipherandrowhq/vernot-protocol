// SPDX-License-Identifier: Apache-2.0
// Scaffolds each starter and runs it against this checkout's SDK: it must sign, check and refuse a change.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = resolve(here, "..");
const repo = resolve(pkg, "../..");
// The SDK is at kit/vernot-sdk in the source tree, or built into npm/ (npm run build:npm).
const sdk = [join(repo, "kit/vernot-sdk"), join(repo, "npm")].find((p) => existsSync(join(p, "package.json")));
const tsx = join(repo, "node_modules/.bin/tsx");
const env = { ...process.env, VERNOT_API_KEY: "" };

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
