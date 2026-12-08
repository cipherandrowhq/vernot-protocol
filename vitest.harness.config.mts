import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["harness/**/*.kat.ts", "harness/**/*.fuzz.ts"],
    environment: "node",
    testTimeout: 120_000,
  },
});
