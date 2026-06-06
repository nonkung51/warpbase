// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors

import { execute, queryOne } from "../shared/db";
import { signJWT } from "../shared/jwt";
import type { Env } from "../shared/types";
import { nowISO, randomToken, uuid } from "../shared/util";
import { serializeUser, type SupabaseUser, type UserRow } from "./users";

export interface SessionResponse {
  access_token: string;
  token_type: "bearer";
  expires_in: number;
  expires_at: number;
  refresh_token: string;
  user: SupabaseUser;
}

function expSeconds(env: Env): number {
  const n = Number(env.JWT_EXP_SECONDS);
  return Number.isFinite(n) && n > 0 ? n : 3600;
}

async function mintAccessToken(env: Env, row: UserRow, sessionId: string): Promise<string> {
  const expiresIn = expSeconds(env);
  return signJWT(
    {
      sub: row.id,
      email: row.email ?? undefined,
      role: row.role,
      aud: row.aud,
      session_id: sessionId,
    },
    env.JWT_SECRET,
    { issuer: env.JWT_ISS ?? "warpbase", expiresIn },
  );
}

/** Create a brand-new session (login / signup) with a fresh refresh token. */
export async function createSession(env: Env, row: UserRow): Promise<SessionResponse> {
  const sessionId = uuid();
  const now = nowISO();
  await execute(env, "INSERT INTO auth_sessions (id, user_id, created_at, updated_at) VALUES (?, ?, ?, ?)", [
    sessionId,
    row.id,
    now,
    now,
  ]);
  await execute(env, "UPDATE auth_users SET last_sign_in_at = ?, updated_at = ? WHERE id = ?", [
    now,
    now,
    row.id,
  ]);

  const refreshToken = randomToken();
  await execute(
    env,
    "INSERT INTO auth_refresh_tokens (token, user_id, session_id) VALUES (?, ?, ?)",
    [refreshToken, row.id, sessionId],
  );

  return buildSession(env, row, sessionId, refreshToken);
}

interface RefreshRow {
  id: number;
  token: string;
  user_id: string;
  session_id: string | null;
  revoked: number;
}

/** Rotate a refresh token: revoke the old, issue a new one in the same session. */
export async function refreshSession(
  env: Env,
  presentedToken: string,
): Promise<SessionResponse | null> {
  const tok = await queryOne<RefreshRow>(
    env,
    "SELECT * FROM auth_refresh_tokens WHERE token = ? AND revoked = 0",
    [presentedToken],
  );
  if (!tok) return null;

  const row = await queryOne<UserRow>(env, "SELECT * FROM auth_users WHERE id = ?", [tok.user_id]);
  if (!row) return null;

  const newToken = randomToken();
  await execute(env, "UPDATE auth_refresh_tokens SET revoked = 1, updated_at = ? WHERE id = ?", [
    nowISO(),
    tok.id,
  ]);
  await execute(
    env,
    "INSERT INTO auth_refresh_tokens (token, user_id, session_id, parent) VALUES (?, ?, ?, ?)",
    [newToken, row.id, tok.session_id, presentedToken],
  );

  return buildSession(env, row, tok.session_id ?? uuid(), newToken);
}

async function buildSession(
  env: Env,
  row: UserRow,
  sessionId: string,
  refreshToken: string,
): Promise<SessionResponse> {
  const expiresIn = expSeconds(env);
  const accessToken = await mintAccessToken(env, row, sessionId);
  return {
    access_token: accessToken,
    token_type: "bearer",
    expires_in: expiresIn,
    expires_at: Math.floor(Date.now() / 1000) + expiresIn,
    refresh_token: refreshToken,
    user: serializeUser(row),
  };
}

/** Revoke all refresh tokens for a session (logout). */
export async function revokeSession(env: Env, sessionId: string): Promise<void> {
  await execute(env, "UPDATE auth_refresh_tokens SET revoked = 1 WHERE session_id = ?", [sessionId]);
  await execute(env, "DELETE FROM auth_sessions WHERE id = ?", [sessionId]);
}
