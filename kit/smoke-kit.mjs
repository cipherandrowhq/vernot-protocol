#!/usr/bin/env node
// Packs a kit, installs the tarball into an empty project (with the SDK built in npm/, or the published one when
// npm/ is not built, and the Twilio kit for the voice kit), runs the README's "Try it" snippet and type-checks an import of it. A missing file, a wrong
// export or an undeclared dependency fails here, not on a user's machine.
//   node kit/smoke-kit.mjs kit/vernot-email
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dir = resolve(process.argv[2] ?? "");
const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
const pack = (d) => {
  const [p] = JSON.parse(run("npm", ["pack", "--json", "--pack-destination", tmpdir()], d));
  return { path: join(tmpdir(), p.filename), files: p.files.map((f) => f.path) };
};

if (pkg.private) throw new Error(`${pkg.name} is still private`);
const packed = pack(dir);
console.log(`packed ${pkg.name}: ${packed.files.length} files`);
for (const need of ["package.json", "README.md", "LICENSE", "NOTICE", "dist/index.js", "dist/index.d.ts"]) {
  if (!packed.files.includes(need)) throw new Error(`tarball is missing ${need}`);
}
if (packed.files.some((f) => f.startsWith("src/") || f.startsWith("test/"))) throw new Error("tarball ships src or test files");

const tarballs = [packed.path];
if (pkg.dependencies?.["@vernotprotocol/twilio"]) tarballs.unshift(pack(join(here, "vernot-twilio")).path);
// On release day the kits need an SDK version that npm does not have yet, so use the one this run built.
const sdk = join(here, "..", "npm");
if (existsSync(join(sdk, "dist", "index.js"))) tarballs.unshift(pack(sdk).path);
const app = mkdtempSync(join(tmpdir(), "kit-smoke-"));
writeFileSync(join(app, "package.json"), JSON.stringify({ name: "smoke", private: true, type: "module" }));
run("npm", ["install", "--no-audit", "--no-fund", ...tarballs, "typescript@5.9.3", "@types/node@22"], app);

const readme = readFileSync(join(dir, "README.md"), "utf8");
const snippet = readme.split(/^## Try it.*$/m)[1]?.match(/```js\n([\s\S]*?)```/)?.[1];
if (!snippet) throw new Error("README has no ## Try it section with a js block");
writeFileSync(join(app, "try.mjs"), snippet);
const out = run("node", ["try.mjs"], app);
process.stdout.write(out);
if (/false/.test(out) || !/trail ok: true/.test(out)) throw new Error("the README snippet did not report a good trail");

writeFileSync(join(app, "types.ts"), `import * as k from ${JSON.stringify(pkg.name)};\nexport const names: string[] = Object.keys(k);\n`);
writeFileSync(join(app, "tsconfig.json"), JSON.stringify({ compilerOptions: { module: "nodenext", moduleResolution: "nodenext", strict: true, noEmit: true, skipLibCheck: false, types: ["node"] }, include: ["types.ts"] }));
run("npx", ["tsc", "-p", "tsconfig.json"], app);
console.log(`ok: ${pkg.name}@${pkg.version} installs, runs its README snippet and type-checks`);
