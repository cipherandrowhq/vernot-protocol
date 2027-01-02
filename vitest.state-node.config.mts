import { defineConfig } from "vitest/config";

// Tests that need Node itself or a framework that is not a dependency of this repo. The Integrations workflow installs
// the frameworks: python3 scripts/ci/framework-compat.py --only langgraph-ts
export default defineConfig({
  test: {
    include: ["src/vernot/__tests__/*.node-test.ts"],
    environment: "node",
    setupFiles: ["./scripts/test-no-grant-status.ts"],
    testTimeout: 30_000,
  },
});
