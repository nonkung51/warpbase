// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors

import { queryOne } from "../shared/db";
import type { Env } from "../shared/types";

/** Row shape of auth_users. */
export interface UserRow {
  id: string;
  aud: string;
  role: string;
  email: string | null;
  encrypted_password: string | null;
  email_confirmed_at: string | null;
  last_sign_in_at: string | null;
  raw_app_meta_data: string;
  raw_user_meta_data: string;
  is_anonymous: number;
  created_at: string;
  updated_at: string;
}

/** The User object supabase-js expects (subset of GoTrue's). */
export interface SupabaseUser {
  id: string;
  aud: string;
  role: string;
  email: string | null;
  email_confirmed_at: string | null;
  phone: string;
  confirmed_at: string | null;
  last_sign_in_at: string | null;
  app_metadata: Record<string, unknown>;
  user_metadata: Record<string, unknown>;
  identities: unknown[];
  created_at: string;
  updated_at: string;
  is_anonymous: boolean;
}

function parseJSON(s: string): Record<string, unknown> {
  try {
    return JSON.parse(s) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function serializeUser(row: UserRow): SupabaseUser {
  return {
    id: row.id,
    aud: row.aud,
    role: row.role,
    email: row.email,
    email_confirmed_at: row.email_confirmed_at,
    phone: "",
    confirmed_at: row.email_confirmed_at,
    last_sign_in_at: row.last_sign_in_at,
    app_metadata: { provider: "email", providers: ["email"], ...parseJSON(row.raw_app_meta_data) },
    user_metadata: parseJSON(row.raw_user_meta_data),
    identities: [],
    created_at: row.created_at,
    updated_at: row.updated_at,
    is_anonymous: row.is_anonymous === 1,
  };
}

export function getUserById(env: Env, id: string): Promise<UserRow | null> {
  return queryOne<UserRow>(env, "SELECT * FROM auth_users WHERE id = ?", [id]);
}

export function getUserByEmail(env: Env, email: string): Promise<UserRow | null> {
  return queryOne<UserRow>(env, "SELECT * FROM auth_users WHERE email = ? COLLATE NOCASE", [email]);
}
