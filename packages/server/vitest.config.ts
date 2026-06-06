// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors

import {
  defineWorkersConfig,
  readD1Migrations,
} from "@cloudflare/vitest-pool-workers/config";

export default defineWorkersConfig(async () => {
  // Read migrations/*.sql so tests can apply them to the in-memory D1.
  const migrations = await readD1Migrations("./migrations");

  return {
    test: {
      setupFiles: ["./test/apply-migrations.ts"],
      coverage: {
        provider: "istanbul" as const,
        reporter: ["json"],
        reportsDirectory: "coverage",
        include: ["src/**"],
      },
      poolOptions: {
        workers: {
          // Disabled so all test files share one D1 instance; tests keep
          // themselves isolated via distinct table names + explicit cleanup.
          isolatedStorage: false,
          // One worker so the shared (non-isolated) storage isn't raced by
          // parallel test files applying migrations at once.
          singleWorker: true,
          wrangler: { configPath: "./wrangler.jsonc" },
          miniflare: {
            // Test-only secret; the real one is set via `wrangler secret put`.
            bindings: {
              JWT_SECRET: "test-secret-at-least-32-characters-long!!",
              TEST_MIGRATIONS: migrations,
            },
          },
        },
      },
    },
  };
});
