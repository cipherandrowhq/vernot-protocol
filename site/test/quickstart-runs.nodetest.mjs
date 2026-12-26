// The quickstart says its code runs as written, so this runs it: the one file version, and the five steps joined in order,
// in both languages, against this repo's own SDKs. Run after `node build.mjs`. Python needs vernot's dependencies
// (pip install ./kit/vernot-py); set PYTHON to use a virtual environment.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const at = p => fileURLToPath(new URL(p, import.meta.url)), ROOT = at("../../"), dir = mkdtempSync(join(tmpdir(), "vernot-qs-"));
const html = readFileSync(at("../dist/quickstart.html"), "utf8");
const stripTags = s => { for (let p; p !== s;) { p = s; s = s.replace(/<[^>]+>/g, ""); } return s; };
const code = s => stripTags(s).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const blocks = [...html.matchAll(/<pre[^>]*><code[^>]*>([\s\S]*?)<\/code><\/pre>/g)].map(m => code(m[1]));
const steps = blocks.slice(blocks.findIndex(b => b.includes("steps.mjs")), blocks.findIndex(b => b.includes("withVernot")));
const run = (cmd, args, home) => new Promise((ok, no) => execFile(cmd, args, { env: { PATH: process.env.PATH, HOME: dir, VERNOT_HOME: join(dir, home), PYTHONPATH: join(ROOT, "kit/vernot-py") } }, (e, out, err) => e ? no(new Error(`${out}\n${err}`)) : ok(out)));
const ts = async (name, src) => {
  const file = join(dir, `${name}.mjs`), out = join(dir, `${name}.out.mjs`);
  writeFileSync(file, src);
  await build({ entryPoints: [file], outfile: out, bundle: true, platform: "node", format: "esm", target: "node20", logLevel: "error", loader: { ".json": "json" },
    alias: { "@vernotprotocol/sdk": join(ROOT, "src/vernot/index.ts") }, banner: { js: "import { createRequire as _cr } from 'node:module'; const require = _cr(import.meta.url);" } });
  return run(process.execPath, [out], name);
};
const py = (name, src) => { const file = join(dir, `${name}.py`); writeFileSync(file, src); return run(process.env.PYTHON ?? "python3", [file], name); };
const TEXT = "Move shipment ACME-42 to Dock 7 at 14:00.";

test("every step has a TypeScript and a Python block", () => {
  assert.equal(steps.length, 10);
  steps.forEach((b, i) => assert.match(b, i % 2 ? /^# Python/ : /^\/\/ TypeScript/));
});
test("the TypeScript file runs and prints what the page says", async () => assert.equal((await ts("one", blocks.find(b => b.includes("try-vernot.mjs")))).trim(), `true true ${TEXT}`));
test("the Python file runs and prints what the page says", async () => assert.equal((await py("one_py", blocks.find(b => b.includes("try_vernot.py")))).trim(), `True True ${TEXT}`));
test("the five TypeScript steps run as one file", async () => assert.equal((await ts("steps", steps.filter((_, i) => i % 2 === 0).join("\n\n"))).trim(), `act on: ${TEXT}\nopened: true ${TEXT}`));
test("the five Python steps run as one file", async () => assert.equal((await py("steps_py", steps.filter((_, i) => i % 2).join("\n\n"))).trim(), `act on: ${TEXT}\nopened: True ${TEXT}`));
