// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors

/** Cloudflare bindings + config available to every request. */
export interface Env {
  DB: D1Database;

  /** Shared HS256 secret — signs/verifies all JWTs, like Supabase's JWT secret. */
  JWT_SECRET: string;
  /** Token issuer claim. */
  JWT_ISS?: string;
  /** Access-token lifetime in seconds (string in wrangler vars). */
  JWT_EXP_SECONDS?: string;
}

/** Claims carried by a warpbase JWT (subset of Supabase's). */
export interface Claims {
  sub?: string; // user id (absent for anon/service tokens)
  email?: string;
  role: string; // 'anon' | 'authenticated' | 'service_role'
  aud?: string;
  iss?: string;
  iat?: number;
  exp?: number;
  session_id?: string;
  [k: string]: unknown;
}

/** Per-request context threaded through the gateway and services. */
export interface AppContext {
  env: Env;
  req: Request;
  url: URL;
  /** Verified claims from the Authorization bearer token, if any. */
  claims: Claims | null;
  /** Convenience: claims.role, defaulting to 'anon'. */
  role: string;
  /** Convenience: claims.sub. */
  userId: string | null;
}
