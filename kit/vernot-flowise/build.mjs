import { cpSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bundle } from "../shared/bundle.mjs";

const dir = dirname(fileURLToPath(import.meta.url));
// The layout matches flowise-components/dist, so installing is one copy.
await bundle(dir, {
  "nodes/tools/Vernot/VernotSign": join(dir, "src/VernotSign.ts"),
  "nodes/tools/Vernot/VernotSignedTools": join(dir, "src/VernotSignedTools.ts"),
  "credentials/VernotApi.credential": join(dir, "src/VernotApi.credential.ts"),
}, ["../../../src/utils", "@langchain/core", "zod"]);
cpSync(join(dir, "src/vernot.svg"), join(dir, "dist/nodes/tools/Vernot/vernot.svg"));
