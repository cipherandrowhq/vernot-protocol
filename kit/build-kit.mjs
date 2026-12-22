#!/usr/bin/env node
// Builds one TypeScript kit for npm: dist/index.js (one ESM bundle, dependencies external) and
// dist/*.d.ts type declarations. Run from the repo root: node kit/build-kit.mjs kit/vernot-email
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const dir = resolve(process.argv[2] ?? "");
const root = resolve(dir, "../..");
const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
const readme = readFileSync(join(dir, "README.md"), "utf8");
// The README is the npm page: its install line must name this package.
const named = [...readme.matchAll(/npm (?:install|i) (?:-\S+ )*(@vernotprotocol\/[a-z0-9-]+)/g)].map((x) => x[1]);
if (!named.length || named.some((n) => n !== pkg.name)) throw new Error(`${dir}/README.md installs ${named.join(", ") || "nothing"}; the package is ${pkg.name}`);

rmSync(join(dir, "dist"), { recursive: true, force: true });
const external = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.peerDependencies ?? {})];
await build({
  entryPoints: [join(dir, "src/index.ts")], outfile: join(dir, "dist/index.js"), bundle: true, format: "esm",
  platform: "node", target: "es2022", sourcemap: true, external, logLevel: "warning",
});

// Declarations are checked against the SDK built in npm/, which on release day npm does not have yet, or else the
// published one, as a user gets them (and the Twilio kit's own build).
const types = mkdtempSync(join(tmpdir(), "kit-types-"));
const sdkRange = pkg.dependencies?.["@vernotprotocol/sdk"] ?? "latest";
const built = join(root, "npm/dist");
if (existsSync(join(built, "index.d.ts"))) cpSync(built, join(types, "package/dist"), { recursive: true });
else {
  const tgz = JSON.parse(execFileSync("npm", ["pack", `@vernotprotocol/sdk@${sdkRange}`, "--json", "--pack-destination", types], { encoding: "utf8" }))[0].filename;
  execFileSync("tar", ["-xzf", join(types, tgz), "-C", types]);
}
const twilioDts = join(dir, "../vernot-twilio/dist/index.d.ts");
const tsconfig = join(mkdtempSync(join(tmpdir(), "kit-tsconfig-")), "tsconfig.json");
writeFileSync(tsconfig, JSON.stringify({
  compilerOptions: {
    target: "es2022", module: "esnext", moduleResolution: "bundler", strict: true, skipLibCheck: true,
    declaration: true, emitDeclarationOnly: true, outDir: join(dir, "dist"), rootDir: join(dir, "src"),
    types: ["node"], typeRoots: [join(root, "node_modules/@types")],
    paths: {
      "@vernotprotocol/sdk": [join(types, "package/dist/index.d.ts")],
      "@vernotprotocol/twilio": [twilioDts],
    },
  },
  include: [join(dir, "src")],
}));
execFileSync(join(root, "node_modules/.bin/tsc"), ["-p", tsconfig], { stdio: "inherit" });
// Node's ESM resolution wants extensions on relative imports in the declarations.
const fix = (d) => {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) fix(p);
    else if (p.endsWith(".d.ts")) writeFileSync(p, readFileSync(p, "utf8").replace(/(from\s+["'])(\.{1,2}\/[^"']*?)(["'])/g, (m, a, s, c) => (/\.(js|json)$/.test(s) ? m : `${a}${s}.js${c}`)));
  }
};
fix(join(dir, "dist"));
console.error(`built ${pkg.name}@${pkg.version} in ${dir}/dist`);
