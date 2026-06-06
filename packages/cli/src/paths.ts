// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Path resolution for the monorepo. The CLI operates on the server package
// (where wrangler.jsonc, migrations/, .dev.vars, seed.sql, and the local
// .wrangler state live), regardless of the directory the CLI is invoked from.

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// This file lives at packages/cli/src/paths.ts.
const here = dirname(fileURLToPath(import.meta.url));

/** The CLI package directory. */
export function cliDir(): string {
  return resolve(here, "..");
}

/** The server package directory. */
export function serverDir(): string {
  return resolve(here, "..", "..", "server");
}

/** The monorepo root (for the hoisted node_modules/.bin/wrangler). */
export function repoRoot(): string {
  return resolve(here, "..", "..", "..");
}
