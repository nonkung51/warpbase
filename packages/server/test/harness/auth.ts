// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Auth helpers for tests: sign up a user and get an access token, or mint a
// service_role key for RLS-bypass scenarios.

import { env } from "cloudflare:test";
import { signJWT } from "../../src/shared/jwt";
import { makeClient } from "./supabase";

export interface Identity {
  id: string;
  token: string;
}

/** Sign up a fresh user (autoconfirmed) and return their id + access token. */
export async function signUp(email: string, password = "password-12345"): Promise<Identity> {
  const anon = await makeClient();
  const { data, error } = await anon.auth.signUp({ email, password });
  if (error) throw error;
  return { id: data.user!.id, token: data.session!.access_token };
}

/** A service_role JWT (bypasses RLS), signed with the test secret. */
export function serviceKey(): Promise<string> {
  return signJWT({ role: "service_role" }, env.JWT_SECRET, { issuer: "warpbase" });
}
