// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// In this repo the SDK and the call core are source trees; published, they are npm packages.
const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));
export default defineConfig({
  resolve: { alias: { "@vernotprotocol/sdk": src("../vernot-sdk/src/index.ts"), "@vernotprotocol/twilio": src("../vernot-twilio/src/index.ts") } },
  test: { environment: "node", include: ["test/**/*.spec.ts"] },
});
