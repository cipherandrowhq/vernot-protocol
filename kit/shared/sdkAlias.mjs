// Where a bundled kit takes the SDK from: its source here, or the package built in npm/ in the open repo.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const found = [at("../vernot-sdk/src/index.ts"), at("../../npm/dist/index.js")].find((p) => existsSync(p));
export const sdkAlias = found ? { alias: { "@vernotprotocol/sdk": found } } : {};
