#!/usr/bin/env node
// Builds the npm package in npm/: one ESM bundle of src/vernot/index.ts, the `vernot` command, plus bundled
// type declarations, with the licence files beside them. Run from the repo root:
//   npm run build:npm
import { build } from "tsup";
import { copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
const rootPkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

// The package must ship the same crypto versions the repo is tested with.
for (const [dep, v] of Object.entries(rootPkg.dependencies)) {
  if (pkg.dependencies[dep] !== v) {
    console.error(`npm/package.json pins ${dep}@${pkg.dependencies[dep]}, the repo tests ${v}`);
    process.exit(1);
  }
}

// The README is the npm page: it must install and import the name being published.
const readme = readFileSync(join(here, "README.md"), "utf8");
const names = new Set([...readme.matchAll(/npm install (\S+)|from "([^".][^"]*)"/g)].map((x) => x[1] ?? x[2]));
if ([...names].some((n) => n !== pkg.name)) {
  console.error(`npm/README.md names ${[...names].join(", ")}; the package is ${pkg.name}`);
  process.exit(1);
}

rmSync(join(here, "dist"), { recursive: true, force: true });
await build({
  entry: { index: join(root, "src/vernot/index.ts") },
  outDir: join(here, "dist"),
  format: ["esm"],
  platform: "neutral",
  target: "es2022",
  dts: { compilerOptions: { types: ["node"] } },
  tsconfig: join(root, "tsconfig.json"),
  define: { __VERNOT_VERSION__: JSON.stringify(pkg.version) },
  external: Object.keys(pkg.dependencies).map((d) => new RegExp(`^${d}(/|$)`)),
  sourcemap: true,
  clean: true,
  silent: true,
});
// The `vernot` command: one Node file beside the library.
await build({
  entry: { vernot: join(root, "kit/vernot-sdk/bin/vernot.ts") },
  outDir: join(here, "dist"),
  format: ["esm"],
  platform: "node",
  target: "node20",
  tsconfig: join(root, "tsconfig.json"),
  define: { __VERNOT_VERSION__: JSON.stringify(pkg.version) },
  external: Object.keys(pkg.dependencies).map((d) => new RegExp(`^${d}(/|$)`)),
  clean: false,
  silent: true,
});
const cli = join(here, "dist", "vernot.js");
writeFileSync(cli, readFileSync(cli, "utf8").replace(/^(#!.*\n)?/, "#!/usr/bin/env node\n"), { mode: 0o755 });
for (const f of ["LICENSE", "NOTICE", "PATENTS.md"]) copyFileSync(join(root, f), join(here, f));
console.error(`built ${pkg.name}@${pkg.version} in npm/dist`);
