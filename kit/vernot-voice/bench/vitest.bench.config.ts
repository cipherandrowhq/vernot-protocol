// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from "vitest/config";
import base from "../vitest.config";
export default defineConfig({ resolve: base.resolve, test: { include: ["bench/**/*.bench.ts"], testTimeout: 600_000, pool: "forks", execArgv: ["--expose-gc"] } });
