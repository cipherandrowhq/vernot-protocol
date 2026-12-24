import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bundle } from "../shared/bundle.mjs";

const dir = dirname(fileURLToPath(import.meta.url));
await bundle(dir, { index: join(dir, "src/index.ts") });
