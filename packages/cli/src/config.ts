// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Build the deployment wrangler config with the real, just-provisioned resource
// IDs. Pure templating so it can be unit-tested without touching the filesystem.

export interface WranglerConfigInput {
  name: string;
  d1DatabaseName: string;
  d1DatabaseId: string;
  compatibilityDate?: string;
}

/** Produce a wrangler config object for the warpbase Worker. */
export function buildWranglerConfig(input: WranglerConfigInput): Record<string, unknown> {
  return {
    $schema: "node_modules/wrangler/config-schema.json",
    name: input.name,
    main: "src/index.ts",
    compatibility_date: input.compatibilityDate ?? "2025-01-01",
    compatibility_flags: ["nodejs_compat"],
    observability: { enabled: true },
    d1_databases: [
      {
        binding: "DB",
        database_name: input.d1DatabaseName,
        database_id: input.d1DatabaseId,
        migrations_dir: "migrations",
      },
    ],
    vars: { JWT_ISS: "warpbase", JWT_EXP_SECONDS: "3600" },
  };
}

/** Serialize a wrangler config to pretty JSON (valid JSONC). */
export function serializeConfig(config: Record<string, unknown>): string {
  return JSON.stringify(config, null, 2) + "\n";
}
