// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from "vitest/config";
// Many tests start the real program, 1 to 2 s each time on a slow machine, so the usual 5 s is too close.
export default defineConfig({ test: { environment: "node", include: ["test/**/*.spec.ts"], testTimeout: 30_000 } });
