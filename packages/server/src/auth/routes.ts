// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// GoTrue-compatible auth endpoints under /auth/v1. Implements the subset that
// supabase.auth.{signUp, signInWithPassword, getUser, signOut, refreshSession}
// exercises.

import { corsHeaders } from "../gateway/cors";
import { authError } from "../gateway/errors";
import { execute } from "../shared/db";
import type { AppContext } from "../shared/types";
import { nowISO, uuid } from "../shared/util";
import { hashPassword, verifyPassword } from "./password";
import { createSession, refreshSession, revokeSession } from "./tokens";
import { getUserByEmail, getUserById, serializeUser } from "./users";

function json(ctx: AppContext, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...corsHeaders(ctx.req) },
  });
}

async function readBody(ctx: AppContext): Promise<Record<string, unknown>> {
  try {
    return ((await ctx.req.json()) as Record<string, unknown>) ?? {};
  } catch {
    return {};
  }
}

export async function handleAuth(ctx: AppContext, path: string): Promise<Response> {
  const method = ctx.req.method;

  if (path === "/signup" && method === "POST") return signup(ctx);
  if (path === "/token" && method === "POST") return token(ctx);
  if (path === "/user" && method === "GET") return getUser(ctx);
  if (path === "/user" && (method === "PUT" || method === "PATCH")) return updateUser(ctx);
  if (path === "/logout" && method === "POST") return logout(ctx);

  return authError(ctx.req, 404, "not found");
}

async function signup(ctx: AppContext): Promise<Response> {
  const body = await readBody(ctx);
  const email = typeof body.email === "string" ? body.email.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!email || !password) {
    return authError(ctx.req, 400, "email and password are required", "validation_failed");
  }

  const existing = await getUserByEmail(ctx.env, email);
  if (existing) {
    return authError(ctx.req, 422, "User already registered", "user_already_exists");
  }

  const id = uuid();
  const now = nowISO();
  const encrypted = await hashPassword(password);
  const meta = JSON.stringify(body.data ?? {});
  // Autoconfirm signups for the MVP (no email delivery yet).
  await execute(
    ctx.env,
    `INSERT INTO auth_users
       (id, aud, role, email, encrypted_password, email_confirmed_at,
        raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
     VALUES (?, 'authenticated', 'authenticated', ?, ?, ?, '{}', ?, ?, ?)`,
    [id, email, encrypted, now, meta, now, now],
  );

  const row = await getUserById(ctx.env, id);
  if (!row) return authError(ctx.req, 500, "failed to create user");
  const session = await createSession(ctx.env, row);
  return json(ctx, session, 200);
}

async function passwordGrant(ctx: AppContext): Promise<Response> {
  const body = await readBody(ctx);
  const email = typeof body.email === "string" ? body.email.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const row = email ? await getUserByEmail(ctx.env, email) : null;
  if (!row || !row.encrypted_password || !(await verifyPassword(password, row.encrypted_password))) {
    return authError(ctx.req, 400, "Invalid login credentials", "invalid_credentials");
  }
  return json(ctx, await createSession(ctx.env, row), 200);
}

async function refreshGrant(ctx: AppContext): Promise<Response> {
  const body = await readBody(ctx);
  const refreshToken = typeof body.refresh_token === "string" ? body.refresh_token : "";
  const session = refreshToken ? await refreshSession(ctx.env, refreshToken) : null;
  if (!session) return authError(ctx.req, 400, "Invalid Refresh Token", "refresh_token_not_found");
  return json(ctx, session, 200);
}

async function token(ctx: AppContext): Promise<Response> {
  const grant = ctx.url.searchParams.get("grant_type") ?? "password";
  if (grant === "password") return passwordGrant(ctx);
  if (grant === "refresh_token") return refreshGrant(ctx);
  return authError(ctx.req, 400, `unsupported grant_type: ${grant}`, "unsupported_grant_type");
}

async function getUser(ctx: AppContext): Promise<Response> {
  if (!ctx.userId) return authError(ctx.req, 401, "invalid claim: missing sub", "bad_jwt");
  const row = await getUserById(ctx.env, ctx.userId);
  if (!row) return authError(ctx.req, 404, "user not found", "user_not_found");
  return json(ctx, serializeUser(row), 200);
}

async function updateUser(ctx: AppContext): Promise<Response> {
  if (!ctx.userId) return authError(ctx.req, 401, "invalid claim: missing sub", "bad_jwt");
  const row = await getUserById(ctx.env, ctx.userId);
  if (!row) return authError(ctx.req, 404, "user not found", "user_not_found");

  const body = await readBody(ctx);
  const sets: string[] = [];
  const params: unknown[] = [];
  if (typeof body.email === "string" && body.email.trim()) {
    sets.push("email = ?");
    params.push(body.email.trim());
  }
  if (typeof body.password === "string" && body.password) {
    sets.push("encrypted_password = ?");
    params.push(await hashPassword(body.password));
  }
  if (body.data && typeof body.data === "object") {
    let current: Record<string, unknown> = {};
    try {
      current = JSON.parse(row.raw_user_meta_data) as Record<string, unknown>;
    } catch {
      current = {};
    }
    sets.push("raw_user_meta_data = ?");
    params.push(JSON.stringify({ ...current, ...(body.data as Record<string, unknown>) }));
  }

  if (sets.length > 0) {
    sets.push("updated_at = ?");
    params.push(nowISO());
    params.push(ctx.userId);
    await execute(ctx.env, `UPDATE auth_users SET ${sets.join(", ")} WHERE id = ?`, params);
  }

  const updated = await getUserById(ctx.env, ctx.userId);
  return json(ctx, serializeUser(updated!), 200);
}

async function logout(ctx: AppContext): Promise<Response> {
  const sessionId = ctx.claims?.session_id;
  if (typeof sessionId === "string") await revokeSession(ctx.env, sessionId);
  return new Response(null, { status: 204, headers: corsHeaders(ctx.req) });
}
