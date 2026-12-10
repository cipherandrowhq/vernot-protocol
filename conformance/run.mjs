#!/usr/bin/env node
// Runs the VERNOT conformance suite against any implementation through an adapter command.
//   node conformance/run.mjs -- npx tsx conformance/adapters/ts.mts
//   node conformance/run.mjs -- python3 conformance/adapters/python.py
//   node conformance/run.mjs --json report.json -- <your adapter command>
// The adapter reads one JSON request per line on stdin and answers each with one line on stdout
// (conformance/README.md). Exit code 0 means every required case passed.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const sep = argv.indexOf("--");
if (sep < 0 || sep === argv.length - 1) {
  console.error("usage: node conformance/run.mjs [--json <report file>] -- <adapter command> [args...]");
  process.exit(2);
}
const own = argv.slice(0, sep);
const jsonOut = own.includes("--json") ? own[own.indexOf("--json") + 1] : null;
const [cmd, ...cmdArgs] = argv.slice(sep + 1);

const suite = JSON.parse(readFileSync(join(here, "suite.json"), "utf8"));
const files = suite.files.map((f) => ({ ...f, data: JSON.parse(readFileSync(join(here, "vectors", f.file), "utf8")) }));
const pending = new Map();
const child = spawn(cmd, cmdArgs, { stdio: ["pipe", "pipe", "inherit"] });
child.on("error", (e) => { console.error(`adapter failed to start: ${e.message}`); process.exit(2); });
let exited = false;
child.on("exit", (code) => {
  exited = true;
  for (const [id, done] of pending) { pending.delete(id); done({ error: `adapter exited (code ${code})` }); }
});
createInterface({ input: child.stdout }).on("line", (line) => {
  if (!line.trim()) return;
  let res;
  try { res = JSON.parse(line); } catch { console.error(`adapter wrote a line that is not JSON: ${line.slice(0, 200)}`); return; }
  pending.get(res.id)?.(res);
  pending.delete(res.id);
});
const ask = (id, op, input) => new Promise((resolve, reject) => {
  if (exited) return resolve({ error: "adapter exited" });
  const t = setTimeout(() => { pending.delete(id); reject(new Error("timeout")); }, 60_000);
  pending.set(id, (r) => { clearTimeout(t); resolve(r); });
  child.stdin.write(JSON.stringify({ id, op, input }) + "\n");
});

/** Deep equality on JSON values; key order does not matter. */
const same = (a, b) => {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]));
};

const report = { suite: suite.suite, protocol_version: suite.protocol_version, adapter: [cmd, ...cmdArgs].join(" "), files: [] };
let requiredFailed = 0;
for (const f of files) {
  const row = { file: f.file, op: f.op, level: f.level, pass: 0, fail: 0, unsupported: 0, failures: [] };
  for (const c of f.data.cases) {
    let r;
    try { r = await ask(`${f.op}/${c.id}`, f.op, c.input); } catch (e) { r = { error: e.message }; }
    if (r.unsupported) { row.unsupported++; continue; }
    if (r.error === undefined && same(r.result, c.expect)) { row.pass++; continue; }
    row.fail++;
    row.failures.push({ id: c.id, spec: c.spec, expected: c.expect, got: r.error !== undefined ? { adapter_error: r.error } : r.result });
  }
  // A required area counts as failed if anything in it failed or was not answered.
  if (f.level === "required" && (row.fail || row.unsupported)) requiredFailed++;
  report.files.push(row);
}
child.stdin.end();

console.log(`VERNOT conformance ${suite.protocol_version}: ${report.adapter}`);
for (const r of report.files) {
  const total = r.pass + r.fail + r.unsupported;
  const status = r.fail ? "FAIL" : r.unsupported === total ? "not offered" : r.unsupported ? "partial" : "pass";
  console.log(`  ${r.op.padEnd(22)} ${r.level.padEnd(11)} ${String(r.pass).padStart(3)}/${total}  ${status}`);
  for (const x of r.failures) console.log(`    ${x.id} (spec ${x.spec}): expected ${JSON.stringify(x.expected)}, got ${JSON.stringify(x.got)}`);
}
console.log(requiredFailed ? `\n${requiredFailed} required area(s) did not pass.` : "\nEvery required area passed.");
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 2) + "\n");
process.exit(requiredFailed || report.files.some((r) => r.fail) ? 1 : 0);
