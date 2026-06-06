// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// The contract-test harness: spin up the real, unmodified @supabase/supabase-js
// client pointed at the warpbase Worker running inside Miniflare (workerd).
// `SELF` is the default Worker; routing ignores the host, so the URL is a dummy.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env, SELF } from "cloudflare:test";
import { signJWT } from "../../src/shared/jwt";

const BASE_URL = "https://warpbase.test";

// Route supabase-js's fetch into the Worker under test.
const workerFetch: typeof fetch = (input, init) =>
  SELF.fetch(input as RequestInfo, init as RequestInit | undefined) as Promise<Response>;

/** Mint an anon API key (a JWT with role 'anon') signed with the test secret. */
function anonKey(): Promise<string> {
  return signJWT({ role: "anon" }, env.JWT_SECRET, {
    issuer: "warpbase",
    expiresIn: 3600,
  });
}

/** A fresh supabase-js client, optionally with a user's access token applied. */
export async function makeClient(accessToken?: string): Promise<SupabaseClient> {
  const key = await anonKey();
  return createClient(BASE_URL, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: workerFetch,
      headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
    },
  });
}
