#!/usr/bin/env node
// Builds the @vernotprotocol/mcp package: one ESM file, dist/server.js, with the reference
// code from src/vernot bundled in and the npm dependencies left external. Run from the repo
// root: npm run build:mcp
import { build } from "tsup";
import { readFileSync, rmSync, chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
const rootPkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

// The server must ship the same crypto versions the repo is tested with.
for (const [dep, v] of Object.entries(pkg.dependencies)) {
  const tested = rootPkg.dependencies?.[dep];
  if (tested && /^\d/.test(tested) && tested !== v) {
    console.error(`kit/vernot-mcp/package.json pins ${dep}@${v}, the repo tests ${tested}`);
    process.exit(1);
  }
}
// The README is the npm page: every install line must name this package.
const readme = readFileSync(join(here, "README.md"), "utf8");
const named = new Set([...readme.matchAll(/npx -y (\S+)|"(@vernot[^"]*)"/g)].map((x) => x[1] ?? x[2]));
if ([...named].some((n) => n.replace(/@latest$/, "") !== pkg.name)) {
  console.error(`kit/vernot-mcp/README.md names ${[...named].join(", ")}; the package is ${pkg.name}`);
  process.exit(1);
}

rmSync(join(here, "dist"), { recursive: true, force: true });
await build({
  entry: { server: join(here, "src/server.ts") },
  outDir: join(here, "dist"),
  format: ["esm"],
  platform: "node",
  target: "node20",
  tsconfig: join(root, "tsconfig.json"),
  external: Object.keys(pkg.dependencies).map((d) => new RegExp(`^${d}(/|$)`)),
  define: { __VERNOT_MCP_VERSION__: JSON.stringify(pkg.version) },
  sourcemap: true,
  clean: true,
  silent: true,
});
chmodSync(join(here, "dist/server.js"), 0o755);
console.error(`built ${pkg.name}@${pkg.version} in kit/vernot-mcp/dist`);
