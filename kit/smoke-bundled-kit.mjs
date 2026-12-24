#!/usr/bin/env node
// Packs a kit that a host app loads (n8n, Flowise, Activepieces) and checks what npm would ship: the built files the
// host looks for, the license, nothing to install at run time, and no source or tests.
//   node kit/smoke-bundled-kit.mjs kit/vernot-n8n
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const dir = resolve(process.argv[2] ?? "");
const out = mkdtempSync(join(tmpdir(), "kit-bundled-"));
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
// The Activepieces piece bundles its host's framework, which this repo does not install at the root.
const dev = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).devDependencies ?? {};
if (dev["@activepieces/pieces-framework"] && !existsSync(join(dir, "node_modules/@activepieces/pieces-framework"))) {
  run("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", "--package-lock=false"], dir);
}
run("node", ["build.mjs"], dir);
const [packed] = JSON.parse(run("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", out], dir));
run("tar", ["-xzf", join(out, packed.filename), "-C", out], out);
const root = join(out, "package"), files = packed.files.map((f) => f.path);
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

if (pkg.private) throw new Error(`${pkg.name} is still private`);
if (Object.keys(pkg.dependencies ?? {}).length) throw new Error(`${pkg.name} has run-time dependencies`);
const entries = pkg.n8n ? [...pkg.n8n.nodes, ...pkg.n8n.credentials] : pkg.main ? [pkg.main.replace(/^\.\//, "")] : files.filter((f) => /^dist\/.*\.js$/.test(f));
if (!entries.length) throw new Error("no built files");
for (const need of ["README.md", "LICENSE", ...entries]) if (!files.includes(need)) throw new Error(`tarball is missing ${need}`);
if (files.some((f) => /^(src|test|nodes|credentials|node_modules)\//.test(f))) throw new Error("tarball ships source or test files");
const license = readFileSync(join(root, "LICENSE"), "utf8");
if (!(pkg.license === "MIT" ? /^MIT License/ : /Apache License/).test(license)) throw new Error(`LICENSE does not match "${pkg.license}"`);
// n8n's scanner refuses a node that writes to the console.
if (pkg.n8n) for (const f of entries) if (/\bconsole\b/.test(readFileSync(join(root, f), "utf8"))) throw new Error(`${f} uses the console, which n8n refuses`);
// A package that needs nothing from its host must load on its own.
if (pkg.main) createRequire(import.meta.url)(join(root, pkg.main));
console.log(`ok: ${pkg.name}@${pkg.version}, ${pkg.license}, ${files.length} files, nothing to install`);
