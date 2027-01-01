// Bundles the node with the SDK inside: n8n does not allow community nodes to have runtime dependencies.
import { build } from "esbuild";
import { cpSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sdkAlias } from "../shared/sdkAlias.mjs";

const here = dirname(fileURLToPath(import.meta.url)), dist = join(here, "dist");
rmSync(dist, { recursive: true, force: true });
const { metafile } = await build({
  entryPoints: { "nodes/Vernot/Vernot.node": join(here, "nodes/Vernot/Vernot.node.ts"), "credentials/VernotApi.credentials": join(here, "credentials/VernotApi.credentials.ts") },
  outdir: dist, bundle: true, format: "cjs", platform: "node", target: "node20", logLevel: "warning", legalComments: "inline",
  external: ["n8n-workflow"], metafile: true, absWorkingDir: here,
  // n8n bans these globals in community nodes. host.ts gives the SDK n8n's own sleep, Node's crypto and a quiet console instead.
  inject: [join(here, "nodes/Vernot/host.ts")], define: { globalThis: "hostGlobal", console: "hostConsole", process: "hostProcess" },
  ...sdkAlias,
});

// Anything bundled here must be named, with its license, in THIRD_PARTY_NOTICES.md.
const known = /(^|\/)(nodes|credentials)\/|kit\/shared\/|\.\.\/shared\/|(^|\/)src\/(vernot|lib)\/|vernot-sdk\/src\/|(^|\/)npm\/dist\/|node_modules\/@vernotprotocol\/sdk\/|node_modules\/@noble\/(hashes|curves|post-quantum)\//;
for (const out of Object.values(metafile.outputs)) {
  for (const [file, { bytesInOutput }] of Object.entries(out.inputs)) {
    if (bytesInOutput && !known.test(file)) throw new Error(`${file} is bundled but not in THIRD_PARTY_NOTICES.md`);
  }
}
for (const f of ["nodes/Vernot/vernot.svg", "nodes/Vernot/vernot.dark.svg", "nodes/Vernot/Vernot.node.json"]) cpSync(join(here, f), join(dist, f));
cpSync(join(here, "nodes/Vernot/vernot.svg"), join(dist, "credentials/vernot.svg"));
cpSync(join(here, "nodes/Vernot/vernot.dark.svg"), join(dist, "credentials/vernot.dark.svg"));
