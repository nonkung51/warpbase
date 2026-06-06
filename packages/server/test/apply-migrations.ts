// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Applies warpbase's D1 migrations to the in-memory test database before tests.

import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll } from "vitest";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
