// Bundles a kit that a host loads as CommonJS, with the SDK inside, so there is nothing else to install.
import { build } from "esbuild";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { sdkAlias } from "./sdkAlias.mjs";

/** `entries` maps an output file (under dist, no extension) to its source. */
export async function bundle(dir, entries, external = []) {
  rmSync(join(dir, "dist"), { recursive: true, force: true });
  await build({
    entryPoints: entries, outdir: join(dir, "dist"), bundle: true, format: "cjs", platform: "node", target: "node20",
    logLevel: "warning", external, legalComments: "inline", ...sdkAlias,
  });
}
