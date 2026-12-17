// SPDX-License-Identifier: Apache-2.0
// One file gateway with Node's single executable application feature (Node 22: --experimental-sea-config).
// Builds for the machine it runs on (macOS arm64 on an Apple Silicon Mac, Linux x64 here); SEA cannot
// cross build. Not published: the output stays in kit/vernot-gateway/dist/.
//
//   npm run build:gateway-sea            -> kit/vernot-gateway/dist/vernot-gateway-<os>-<arch>
//   ./dist/vernot-gateway-<os>-<arch> keygen gateway.key
//
// Needs postject (fetched by npx, pinned below) and, on macOS, codesign (Xcode command line tools).
// The file is a copy of the running node, so build it with the official nodejs.org Node (or setup-node):
// a Homebrew or distro node links shared libraries that other machines lack. --portable makes that an error.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const POSTJECT = "postject@1.0.0-alpha.6";
const FUSE = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const dist = join(here, "dist");
const name = `vernot-gateway-${process.platform}-${process.arch}${process.platform === "win32" ? ".exe" : ""}`;
const out = join(dist, name);
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: "inherit", cwd: root, ...opts });

const mac = process.platform === "darwin";
/** Shared libraries the running node needs beyond the OS's own (null: could not tell). */
function foreignLibs(file) {
  try {
    if (mac) return execFileSync("otool", ["-L", file], { encoding: "utf8" }).split("\n").slice(1).map((l) => l.trim().split(" ")[0])
      .filter((p) => p && !/^\/(usr\/lib|System\/Library)\//.test(p));
    if (process.platform === "linux") return execFileSync("ldd", [file], { encoding: "utf8" }).split("\n").map((l) => l.trim().split(" ")[0])
      .filter((n) => n && !/^(linux-vdso|linux-gate|\/lib|lib(c|m|dl|pthread|rt|gcc_s|stdc\+\+)\.so|ld-linux)/.test(n));
  } catch { return null; }
  return [];
}
const libs = foreignLibs(process.execPath);
if (libs === null || libs.length) {
  const msg = libs === null ? `could not list the shared libraries of ${process.execPath}` : `${process.execPath} needs ${libs.join(", ")}, which other machines may not have; use the official Node build`;
  if (process.argv.includes("--portable")) throw new Error(`build-sea: ${msg}`);
  console.error(`build-sea: WARNING ${msg}`);
}

mkdirSync(dist, { recursive: true });
// SEA on Node 22 runs one CommonJS script; everything the gateway imports is pure JS or a node: builtin.
const main = join(dist, "gateway.sea.cjs"), blob = join(dist, "gateway.sea.blob"), cfg = join(dist, "sea-config.json");
run("npx", ["esbuild", "kit/vernot-gateway/src/server.ts", "--bundle", "--platform=node", "--format=cjs", "--target=node22", `--outfile=${main}`, "--log-level=warning"]);
writeFileSync(cfg, JSON.stringify({ main, output: blob, disableExperimentalSEAWarning: true, useCodeCache: false, useSnapshot: false }));
run(process.execPath, ["--experimental-sea-config", cfg]);
rmSync(out, { force: true });
copyFileSync(process.execPath, out);
chmodSync(out, 0o755);
if (mac) run("codesign", ["--remove-signature", out]);
run("npx", ["--yes", POSTJECT, out, "NODE_SEA_BLOB", blob, "--sentinel-fuse", FUSE, ...(mac ? ["--macho-segment-name", "NODE_SEA"] : [])]);
if (mac) run("codesign", ["--sign", "-", out]);
for (const f of [main, blob, cfg]) rmSync(f, { force: true });
// Proof it runs: the binary answers with its usage error when given no config.
try { execFileSync(out, [], { stdio: "pipe", env: { PATH: process.env.PATH } }); } catch (e) {
  if (!/VERNOT_GATEWAY_CONFIG is not set/.test(String(e.stderr))) throw new Error(`built ${out}, but it did not start: ${String(e.stderr).slice(0, 200)}`);
}
console.log(out);
