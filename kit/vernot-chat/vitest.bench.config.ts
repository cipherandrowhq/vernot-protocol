// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));
export default defineConfig({
  resolve: { alias: { "@vernotprotocol/sdk": src("../vernot-sdk/src/index.ts") } },
  test: { environment: "node", include: ["test/bench/**/*.spec.ts"], testTimeout: 300_000 },
});
