// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Verifies the request's bearer token exactly once and builds the AppContext.
// supabase-js sends two headers: `apikey` (the anon/service key) and
// `Authorization: Bearer <token>` (the anon key when logged out, the user's
// access token when logged in). We trust the Authorization token for identity.

import { verifyJWT } from "../shared/jwt";
import type { AppContext, Claims, Env } from "../shared/types";

function bearer(req: Request): string | null {
  const h = req.headers.get("Authorization");
  if (h?.startsWith("Bearer ")) return h.slice(7).trim();
  // Fall back to the apikey header (logged-out requests may only send that).
  return req.headers.get("apikey");
}

export async function buildContext(req: Request, env: Env): Promise<AppContext> {
  const url = new URL(req.url);
  let claims: Claims | null = null;

  const token = bearer(req);
  if (token) {
    try {
      claims = await verifyJWT(token, env.JWT_SECRET);
    } catch {
      // Invalid token → treated as anonymous. Routes decide if that's allowed.
      claims = null;
    }
  }

  return {
    env,
    req,
    url,
    claims,
    role: claims?.role ?? "anon",
    userId: claims?.sub ?? null,
  };
}
