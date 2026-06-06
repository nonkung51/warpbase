// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// warpbase — a Supabase-compatible Backend-as-a-Service on the Cloudflare stack.
// Entry point: builds the per-request context and hands off to the gateway router.

import { buildContext } from "./gateway/auth-middleware";
import { route } from "./gateway/router";
import type { Env } from "./shared/types";

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const ctx = await buildContext(req, env);
    return route(ctx);
  },
} satisfies ExportedHandler<Env>;
