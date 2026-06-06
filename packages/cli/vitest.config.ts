// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// The CLI runs under Node (it spawns wrangler via node:child_process), so unlike
// the Worker it can't be tested in the workerd pool. This is a plain Node vitest
// project for the CLI's own logic.

import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    coverage: {
      provider: "istanbul",
      reporter: ["json"],
      reportsDirectory: "coverage",
      include: ["src/**"],
    },
  },
});
