// Bundles entry.ts with the VERNOT library into ../assets/live-lab.js. Needs `npm ci` at the repo root; VERNOT_SRC points at another src/.
// --check exits 1 when the shipped bundle no longer matches the library.
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const at = p => fileURLToPath(new URL(p, import.meta.url)), out = at("../assets/live-lab.js"), SRC = resolve(process.env.VERNOT_SRC ?? at("../../src"));
const { build } = createRequire(join(SRC, "../package.json"))("esbuild");
// The panel signs and checks with ML-DSA-44 only, so SLH-DSA and the encryption keys stay out of the page's download.
const unused = { name: "unused", setup(b) {
  b.onResolve({ filter: /^@noble\/post-quantum\/(slh-dsa|ml-kem|hybrid)\.js$/ }, a => ({ path: a.path, namespace: "unused", sideEffects: false }));
  b.onLoad({ filter: /./, namespace: "unused" }, () => ({ contents: "export const slh_dsa_shake_128f = undefined, ml_kem768 = undefined, ml_kem768_x25519 = undefined;" }));
} };
const r = await build({ entryPoints: [at("entry.ts")], bundle: true, format: "iife", globalName: "LiveLab", target: "es2022", minify: true, legalComments: "none", alias: { vernot: join(SRC, "vernot") }, nodePaths: [join(SRC, "../node_modules")], write: false, plugins: [unused] });
const js = r.outputFiles[0].text;
if (process.argv.includes("--check")) { if (readFileSync(out, "utf8") !== js) { console.error("assets/live-lab.js is stale: run node live-lab/build.mjs"); process.exit(1); } } else writeFileSync(out, js);
console.log(`live-lab.js ${(js.length / 1024).toFixed(0)} KB`);
