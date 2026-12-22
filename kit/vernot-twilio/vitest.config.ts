// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// In this repo the SDK is the source tree; published, it is the npm package.
export default defineConfig({
  resolve: { alias: { "@vernotprotocol/sdk": fileURLToPath(new URL("../vernot-sdk/src/index.ts", import.meta.url)) } },
  test: { environment: "node", include: ["test/**/*.spec.ts"] },
});
