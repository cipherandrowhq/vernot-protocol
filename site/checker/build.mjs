// Bundles checker/core.ts with the VERNOT library into assets/checker.js (no runtime dependencies).
// VERNOT_SRC points at the library's src/ in a checkout with its npm deps (and esbuild) installed:
//   VERNOT_SRC=/path/to/vernot-protocol/src node checker/build.mjs
// --check builds to a temp file and exits 1 if assets/checker.js differs (the banner line aside),
// so a library change that was not rebuilt into the page is caught.
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(process.env.VERNOT_SRC ?? join(HERE, "../../src"));
const { build } = createRequire(join(SRC, "../package.json"))("esbuild");
let rev = "unknown";
try { rev = execSync("git rev-parse --short HEAD", { cwd: SRC }).toString().trim(); } catch {}
const CHECK = process.argv.includes("--check");
const SHIPPED = join(HERE, "../assets/checker.js");
const OUT = CHECK ? join(mkdtempSync(join(tmpdir(), "vernot-checker-")), "checker.js") : SHIPPED;
await build({
  entryPoints: [join(HERE, "core.ts")],
  bundle: true, format: "iife", globalName: "VernotChecker", target: "es2022", minify: true,
  alias: { vernot: join(SRC, "vernot") },
  nodePaths: [join(SRC, "../node_modules")],
  outfile: OUT,
  banner: { js: `/* VERNOT checker. Built from the VERNOT library at ${rev}. Verifies in the browser; messages are not uploaded. */` },
  logLevel: CHECK ? "warning" : "info",
});
if (CHECK) {
  const body = (f) => readFileSync(f, "utf8").replace(/^\/\*[^\n]*\*\/\n/, "");
  if (body(OUT) !== body(SHIPPED)) {
    console.error("checker.js is out of date with the library: run node site/vernot/checker/build.mjs");
    process.exit(1);
  }
  console.log("checker.js matches the library");
}
