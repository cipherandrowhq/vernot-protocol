// Builds the unpacked extension into dist: scripts bundled with the SDK inside, no remote code.
import { build } from "esbuild";
import { cpSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sdkAlias } from "../shared/sdkAlias.mjs";

const here = dirname(fileURLToPath(import.meta.url)), dist = join(here, "dist");
rmSync(dist, { recursive: true, force: true });
cpSync(join(here, "static"), dist, { recursive: true });
await build({
  entryPoints: { popup: join(here, "src/popup.ts"), records: join(here, "src/records.ts") }, outdir: dist, bundle: true,
  format: "iife", platform: "browser", target: "chrome120", minify: true, legalComments: "eof", logLevel: "warning",
  ...sdkAlias,
});
