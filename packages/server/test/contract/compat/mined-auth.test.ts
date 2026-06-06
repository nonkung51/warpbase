// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// ADDITIONAL contract tests for supabase.auth, mined from the upstream auth-js
// (gotrue-js) suites:
//   - https://raw.githubusercontent.com/supabase/auth-js/master/test/GoTrueClient.test.ts
//   - https://raw.githubusercontent.com/supabase/auth-js/master/test/GoTrueApi.test.ts
//
// These cover behaviors NOT already exercised by auth.test.ts: the
// setSession() round-trip, getSession() reads, refreshSession() with no
// argument (stored-token path), signOut() scopes, session independence across
// multiple sign-ins, and metadata preservation across sign-in / refresh.
//
// Area: auth. Email tag: "-mau@example.com". Table prefix (unused — auth owns
// no app tables): "mau_". We clean only our own auth_users rows so re-runs
// against the shared, non-isolated D1 stay deterministic.

import { env, SELF } from "cloudflare:test";
import type { Session, User } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { signJWT, verifyJWT } from "../../../src/shared/jwt";
import { makeClient } from "../../harness/supabase";

const BASE_URL = "https://warpbase.test";

/** A raw POST into the Worker's /auth/v1 surface (for cases supabase-js won't
 *  send through its client-side guards). */
async function rawAuthPost(path: string, body: unknown): Promise<Response> {
  const apikey = await signJWT({ role: "anon" }, env.JWT_SECRET, {
    issuer: "warpbase",
    expiresIn: 3600,
  });
  return SELF.fetch(`${BASE_URL}/auth/v1${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", apikey, Authorization: `Bearer ${apikey}` },
    body: JSON.stringify(body),
  }) as unknown as Response;
}

const TAG = "-mau@example.com";

let n = 0;
function freshEmail(label = "u"): string {
  n += 1;
  return `${label}-${n}-${Date.now().toString(36)}${TAG}`;
}

async function signUp(email: string, password = "password-12345", data?: Record<string, unknown>) {
  const anon = await makeClient();
  return anon.auth.signUp({ email, password, options: data ? { data } : undefined });
}

// Wipe any auth rows this file may have left behind from a previous run.
beforeAll(async () => {
  const like = `%${TAG}`;
  const victims = await env.DB.prepare("SELECT id FROM auth_users WHERE email LIKE ?")
    .bind(like)
    .all<{ id: string }>();
  for (const row of victims.results ?? []) {
    await env.DB.prepare("DELETE FROM auth_refresh_tokens WHERE user_id = ?").bind(row.id).run();
    await env.DB.prepare("DELETE FROM auth_sessions WHERE user_id = ?").bind(row.id).run();
  }
  await env.DB.prepare("DELETE FROM auth_users WHERE email LIKE ?").bind(like).run();
});

// ---------------------------------------------------------------------------
// setSession() — establish a client-side session from a token pair.
//
// Upstream GoTrueClient.test.ts: setSession with a valid (unexpired) access
// token + refresh token returns a populated session and validates the access
// token against /user; getSession() then returns that same session.
// ---------------------------------------------------------------------------
describe("auth — setSession round-trip", () => {
  it("returns the populated session and user for a valid token pair", async () => {
    const email = freshEmail("setsess");
    const { data: up } = await signUp(email);
    const session = up.session as Session;

    const supabase = await makeClient();
    const { data, error } = await supabase.auth.setSession({
      access_token: session.access_token,
      refresh_token: session.refresh_token,
    });
    expect(error).toBeNull();
    // Non-expired path: setSession() validates the access_token via GET /user,
    // so the returned user is the server's serialized user, keyed by sub.
    expect(data.session?.access_token).toBe(session.access_token);
    expect(data.session?.refresh_token).toBe(session.refresh_token);
    expect(data.user?.id).toBe(up.user?.id);
    expect(data.user?.email).toBe(email);
  });

  it("makes getSession() return the same stored session afterwards", async () => {
    const { data: up } = await signUp(freshEmail("getsess"));
    const session = up.session as Session;

    const supabase = await makeClient();
    await supabase.auth.setSession({
      access_token: session.access_token,
      refresh_token: session.refresh_token,
    });

    const { data, error } = await supabase.auth.getSession();
    expect(error).toBeNull();
    expect(data.session?.access_token).toBe(session.access_token);
    expect(data.session?.refresh_token).toBe(session.refresh_token);
    expect(data.session?.user.id).toBe(up.user?.id);
  });

  it("lets getUser() (no arg) resolve the user from the established session", async () => {
    const email = freshEmail("setsess-getuser");
    const { data: up } = await signUp(email);
    const session = up.session as Session;

    const supabase = await makeClient();
    await supabase.auth.setSession({
      access_token: session.access_token,
      refresh_token: session.refresh_token,
    });

    const { data, error } = await supabase.auth.getUser();
    expect(error).toBeNull();
    expect(data.user?.id).toBe(up.user?.id);
    expect(data.user?.email).toBe(email);
  });

  it("rejects setSession with only an access_token (Auth session missing)", async () => {
    const { data: up } = await signUp(freshEmail("setsess-norefresh"));
    const session = up.session as Session;

    const supabase = await makeClient();
    const { data, error } = await supabase.auth.setSession({
      access_token: session.access_token,
      refresh_token: "",
    });
    expect(error).not.toBeNull();
    // supabase-js short-circuits client-side when refresh_token is missing.
    expect(error?.message).toMatch(/Auth session missing/i);
    expect(data.session).toBeNull();
    expect(data.user).toBeNull();
  });

  it("errors when the access_token is expired and the refresh_token is bogus", async () => {
    // An already-expired (negative-lifetime) access token forces setSession()
    // down the refresh path, where warpbase's /token?grant_type=refresh_token
    // rejects the never-issued refresh token.
    const expired = await signJWT(
      { sub: crypto.randomUUID(), role: "authenticated", aud: "authenticated", session_id: "x" },
      env.JWT_SECRET,
      { issuer: "warpbase", expiresIn: -3600 },
    );
    const supabase = await makeClient();
    const { data, error } = await supabase.auth.setSession({
      access_token: expired,
      refresh_token: "never-issued-refresh-token",
    });
    expect(error).not.toBeNull();
    expect(data.session).toBeNull();
    expect(data.user).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// getSession() — pure client-side read; null when nothing is stored.
// Upstream: getSession() with no stored session returns { session: null } and
// NO error (it is not an error condition).
// ---------------------------------------------------------------------------
describe("auth — getSession on a fresh client", () => {
  it("returns a null session and no error when nothing is set", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.auth.getSession();
    expect(error).toBeNull();
    expect(data.session).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// refreshSession() with NO argument — uses the stored refresh token.
// Upstream: refreshSession() (no param) refreshes the current session, yielding
// new access + refresh tokens that differ from the originals.
// ---------------------------------------------------------------------------
describe("auth — refreshSession() with no argument", () => {
  it("rotates the stored session in place after setSession", async () => {
    const { data: up } = await signUp(freshEmail("refresh-stored"));
    const session = up.session as Session;

    const supabase = await makeClient();
    await supabase.auth.setSession({
      access_token: session.access_token,
      refresh_token: session.refresh_token,
    });

    const { data, error } = await supabase.auth.refreshSession();
    expect(error).toBeNull();
    expect(data.session?.refresh_token).toBeTruthy();
    expect(data.session?.refresh_token).not.toBe(session.refresh_token); // rotated
    expect(data.user?.id).toBe(up.user?.id);

    // The rotated access token preserves the same session (session_id unchanged).
    const orig = await verifyJWT(session.access_token, env.JWT_SECRET);
    const next = await verifyJWT((data.session as Session).access_token, env.JWT_SECRET);
    expect(next.session_id).toBe(orig.session_id);
  });

  it("returns an access_token that is itself a usable bearer for getUser(jwt)", async () => {
    const email = freshEmail("refresh-usable");
    const { data: up } = await signUp(email);

    const supabase = await makeClient();
    const { data: refreshed } = await supabase.auth.refreshSession({
      refresh_token: (up.session as Session).refresh_token,
    } as Session);
    const newToken = (refreshed.session as Session).access_token;

    // Hand the freshly minted token to a clean client and resolve the user.
    const verifier = await makeClient();
    const { data, error } = await verifier.auth.getUser(newToken);
    expect(error).toBeNull();
    expect(data.user?.id).toBe(up.user?.id);
    expect(data.user?.email).toBe(email);
  });
});

// ---------------------------------------------------------------------------
// signOut scopes — upstream validates scope ∈ {global, local, others} and POSTs
// /logout?scope=<scope>. warpbase ignores the scope param and always revokes
// the whole session via its session_id (see src/auth/routes.ts#logout).
// ---------------------------------------------------------------------------
describe("auth — signOut scopes", () => {
  it("throws for an invalid scope value (client-side validation)", async () => {
    const { data: up } = await signUp(freshEmail("scope-bad"));
    const supabase = await makeClient((up.session as Session).access_token);
    await supabase.auth.setSession({
      access_token: (up.session as Session).access_token,
      refresh_token: (up.session as Session).refresh_token,
    });
    // supabase-js: "Parameter scope must be one of global, local, others".
    await expect(
      // deliberately invalid scope; cast around the typed union.
      supabase.auth.signOut({ scope: "not-a-real-scope" as unknown as "global" }),
    ).rejects.toThrow(/scope must be one of/i);
  });

  it("scope:'local' still revokes the session server-side in warpbase", async () => {
    const { data: up } = await signUp(freshEmail("scope-local"));
    const session = up.session as Session;

    const supabase = await makeClient(session.access_token);
    await supabase.auth.setSession({
      access_token: session.access_token,
      refresh_token: session.refresh_token,
    });

    const { error } = await supabase.auth.signOut({ scope: "local" });
    expect(error).toBeNull();

    // warpbase's /logout ignores scope and revokes via session_id, so the
    // refresh token is dead regardless of the requested scope.
    const refresher = await makeClient();
    const reuse = await refresher.auth.refreshSession({
      refresh_token: session.refresh_token,
    } as Session);
    expect(reuse.error).not.toBeNull();
    expect(reuse.error?.status).toBe(400);
  });

  it("scope:'global' returns no error and revokes the refresh token", async () => {
    const { data: up } = await signUp(freshEmail("scope-global"));
    const session = up.session as Session;

    const supabase = await makeClient(session.access_token);
    await supabase.auth.setSession({
      access_token: session.access_token,
      refresh_token: session.refresh_token,
    });

    const { error } = await supabase.auth.signOut({ scope: "global" });
    expect(error).toBeNull();

    const refresher = await makeClient();
    const reuse = await refresher.auth.refreshSession({
      refresh_token: session.refresh_token,
    } as Session);
    expect(reuse.error?.status).toBe(400);
  });
});

// ---------------------------------------------------------------------------
// Multiple sign-ins create independent sessions.
// Upstream: signing in again without signing out replaces the *client* session,
// but each server session is independent. warpbase mints a fresh session row +
// refresh token per login (see createSession), so the older session survives.
// ---------------------------------------------------------------------------
describe("auth — independent sessions across multiple sign-ins", () => {
  it("a second sign-in does NOT revoke the first session's refresh token", async () => {
    const email = freshEmail("multi");
    const password = "multi-session-pass-1";
    const up = await signUp(email, password);
    const firstRefresh = (up.data.session as Session).refresh_token;

    // Sign in again — distinct session.
    const supabase = await makeClient();
    const again = await supabase.auth.signInWithPassword({ email, password });
    expect(again.error).toBeNull();
    expect((again.data.session as Session).refresh_token).not.toBe(firstRefresh);

    // The ORIGINAL refresh token is still valid (sessions are independent).
    const refresher = await makeClient();
    const { data, error } = await refresher.auth.refreshSession({
      refresh_token: firstRefresh,
    } as Session);
    expect(error).toBeNull();
    expect(data.session?.access_token).toBeTruthy();
  });

  it("two concurrent sessions carry distinct session_id claims", async () => {
    const email = freshEmail("multi-claims");
    const password = "multi-session-pass-2";
    const up = await signUp(email, password);
    const supabase = await makeClient();
    const again = await supabase.auth.signInWithPassword({ email, password });

    const c1 = await verifyJWT((up.data.session as Session).access_token, env.JWT_SECRET);
    const c2 = await verifyJWT((again.data.session as Session).access_token, env.JWT_SECRET);
    expect(c1.sub).toBe(c2.sub);
    expect(c1.session_id).not.toBe(c2.session_id);
  });
});

// ---------------------------------------------------------------------------
// Metadata is preserved across sign-in and refresh.
// Upstream asserts user_metadata supplied at signUp survives on the user object
// returned by subsequent auth calls.
// ---------------------------------------------------------------------------
describe("auth — metadata preservation", () => {
  it("signInWithPassword returns the user_metadata set at signUp", async () => {
    const email = freshEmail("meta-login");
    const password = "meta-pass-123";
    await signUp(email, password, { nickname: "mau", tier: 3 });

    const supabase = await makeClient();
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    expect(error).toBeNull();
    expect((data.user as User).user_metadata).toMatchObject({ nickname: "mau", tier: 3 });
  });

  it("refreshSession returns the user with preserved user_metadata", async () => {
    const email = freshEmail("meta-refresh");
    const { data: up } = await signUp(email, "password-12345", { nickname: "rfr", tier: 9 });

    const supabase = await makeClient();
    const { data, error } = await supabase.auth.refreshSession({
      refresh_token: (up.session as Session).refresh_token,
    } as Session);
    expect(error).toBeNull();
    expect((data.user as User).user_metadata).toMatchObject({ nickname: "rfr", tier: 9 });
  });
});

// ---------------------------------------------------------------------------
// /token?grant_type=refresh_token edge: an empty refresh_token body.
// Upstream gotrue rejects empty/missing refresh tokens; warpbase returns 400
// "Invalid Refresh Token" (refresh_token_not_found). Driven via a raw request
// because supabase-js never sends an empty token through refreshSession.
// ---------------------------------------------------------------------------
describe("auth — token endpoint validation", () => {
  it("server: refresh grant with an empty refresh_token body → 400", async () => {
    // supabase-js guards an empty refresh_token client-side (AuthSessionMissing,
    // no status), so this hits warpbase's /token endpoint directly.
    const res = await rawAuthPost("/token?grant_type=refresh_token", { refresh_token: "" });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error_code?: string; msg?: string; message?: string };
    // warpbase tags the body with error_code 'refresh_token_not_found'.
    expect(body.error_code).toBe("refresh_token_not_found");
  });

  it("server: unsupported grant_type → 400 unsupported_grant_type", async () => {
    const res = await rawAuthPost("/token?grant_type=client_credentials", {});
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error_code?: string };
    expect(body.error_code).toBe("unsupported_grant_type");
  });

  it("client: refreshSession({ refresh_token: '' }) is an AuthSessionMissing guard", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.auth.refreshSession({
      refresh_token: "",
    } as Session);
    expect(error).not.toBeNull();
    // Client-side guard: no HTTP round-trip, so no numeric status.
    expect(error?.message).toMatch(/Auth session missing/i);
    expect(data.session).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Known gaps — flows warpbase does not implement (COMPATIBILITY.md), recorded
// here as skips so the matrix stays honest without producing failing tests.
// ---------------------------------------------------------------------------
describe("auth — upstream flows warpbase does not implement yet (gaps)", () => {
  it("updateUser merges user_metadata and can change the password", async () => {
    const { data: up } = await signUp("upduser-mau@example.com");
    const sb = await makeClient();
    // updateUser requires a stored session (auth-js reads getSession()).
    await sb.auth.setSession({
      access_token: up.session!.access_token,
      refresh_token: up.session!.refresh_token,
    });

    const upd = await sb.auth.updateUser({ data: { nickname: "neo", level: 7 } });
    expect(upd.error).toBeNull();
    expect(upd.data.user?.user_metadata.nickname).toBe("neo");
    expect(upd.data.user?.user_metadata.level).toBe(7);

    // A second update merges (does not clobber) existing metadata.
    const upd2 = await sb.auth.updateUser({ data: { level: 8 }, password: "new-password-9999" });
    expect(upd2.error).toBeNull();
    expect(upd2.data.user?.user_metadata.nickname).toBe("neo");
    expect(upd2.data.user?.user_metadata.level).toBe(8);

    // The new password works for a fresh sign-in.
    const anon = await makeClient();
    const signIn = await anon.auth.signInWithPassword({
      email: "upduser-mau@example.com",
      password: "new-password-9999",
    });
    expect(signIn.error).toBeNull();
    expect(signIn.data.session?.access_token).toBeTruthy();
  });

  it.skip("resetPasswordForEmail / recover — needs email delivery (not implemented)", () => {
    // Upstream: POST /recover sends a reset link. warpbase has no email
    // transport and no /recover route (COMPATIBILITY.md: 🗓️).
  });

  it.skip("signInWithOtp / magic links — needs email delivery (not implemented)", () => {
    // Upstream: POST /otp issues a one-time code / magic link. No /otp route in
    // warpbase (COMPATIBILITY.md: 🗓️ "Needs email delivery").
  });

  it.skip("signInWithOAuth — no OAuth provider flow (not implemented)", () => {
    // Upstream: builds a provider authorize URL and handles the callback.
    // warpbase implements neither the authorize nor callback endpoints
    // (COMPATIBILITY.md: 🗓️).
  });

  it.skip("signInAnonymously — no anonymous sign-in route (not implemented)", () => {
    // Upstream: POST /signup with no credentials creates an anonymous user with
    // is_anonymous=true. warpbase's /signup requires email+password (returns 400
    // validation_failed otherwise); there is no anonymous grant.
  });

  it.skip("admin.listUsers / getUserById / updateUserById — no admin API surface", () => {
    // Upstream GoTrueApi.test.ts exercises GET /admin/users etc. warpbase
    // implements no /admin/* auth routes; service_role bypass is RLS-only.
  });
});
