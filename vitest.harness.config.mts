import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["harness/**/*.kat.ts", "harness/**/*.fuzz.ts"],
    environment: "node",
    setupFiles: ["./scripts/test-no-grant-status.ts"],
    testTimeout: 120_000,
  },
});
