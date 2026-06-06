// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors

import type { Env } from "../src/shared/types";

declare module "cloudflare:test" {
  // Bindings available to tests = the Worker's Env plus test-only extras.
  interface ProvidedEnv extends Env {
    TEST_MIGRATIONS: D1Migration[];
  }
}
