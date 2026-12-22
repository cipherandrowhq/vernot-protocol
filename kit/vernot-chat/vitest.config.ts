// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// In this repo the SDK is a source tree; published, it is an npm package.
const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));
export default defineConfig({
  resolve: { alias: { "@vernotprotocol/sdk": src("../vernot-sdk/src/index.ts") } },
  test: { environment: "node", include: ["test/**/*.spec.ts"], exclude: ["test/bench/**", "node_modules/**"] },
});
