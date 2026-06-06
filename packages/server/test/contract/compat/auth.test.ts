// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Contract tests for supabase.auth (GoTrue) compatibility. Every test drives the
// REAL, unmodified @supabase/supabase-js client against the warpbase Worker.
//
// Area: auth. Email tag: "-cauth@example.com". (Auth owns no app tables, but we
// clean our own auth_users rows so re-runs against the shared D1 are stable.)

import { env } from "cloudflare:test";
import type { Session, User } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { signJWT, verifyJWT } from "../../../src/shared/jwt";
import { makeClient } from "../../harness/supabase";

const TAG = "-cauth@example.com";

// A unique-per-test email so concurrent rows never collide within this file.
let n = 0;
function freshEmail(label = "u"): string {
  n += 1;
  return `${label}-${n}-${Date.now().toString(36)}${TAG}`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Sign up directly (returns full data) so individual tests stay terse. */
async function signUp(email: string, password = "password-12345") {
  const anon = await makeClient();
  return anon.auth.signUp({ email, password });
}

// Wipe any auth rows this file may have left behind from a previous run, so the
// "duplicate signup" assertions are deterministic on a shared, non-isolated DB.
beforeAll(async () => {
  const like = `%${TAG}`;
  // Delete in FK-safe order (sessions/refresh tokens cascade, but be explicit).
  const victims = await env.DB.prepare("SELECT id FROM auth_users WHERE email LIKE ?")
    .bind(like)
    .all<{ id: string }>();
  for (const row of victims.results ?? []) {
    await env.DB.prepare("DELETE FROM auth_refresh_tokens WHERE user_id = ?").bind(row.id).run();
    await env.DB.prepare("DELETE FROM auth_sessions WHERE user_id = ?").bind(row.id).run();
  }
  await env.DB.prepare("DELETE FROM auth_users WHERE email LIKE ?").bind(like).run();
});

describe("auth — signUp", () => {
  it("returns BOTH a session and a user", async () => {
    const email = freshEmail("signup");
    const { data, error } = await signUp(email);
    expect(error).toBeNull();
    expect(data.session).not.toBeNull();
    expect(data.user).not.toBeNull();
    expect(data.session?.access_token).toBeTruthy();
    expect(data.session?.refresh_token).toBeTruthy();
  });

  it("gives the user a uuid id and the matching email", async () => {
    const email = freshEmail("signup");
    const { data } = await signUp(email);
    const user = data.user as User;
    expect(user.id).toMatch(UUID_RE);
    // warpbase stores the email as submitted (trimmed). freshEmail() is already
    // lowercase, so this is an exact round-trip of the submitted address.
    expect(user.email).toBe(email);
  });

  it("sets role 'authenticated' and aud 'authenticated' on the user", async () => {
    const { data } = await signUp(freshEmail("role"));
    const user = data.user as User;
    expect(user.role).toBe("authenticated");
    expect(user.aud).toBe("authenticated");
  });

  it("sets app_metadata.provider === 'email' and providers includes 'email'", async () => {
    const { data } = await signUp(freshEmail("provider"));
    const user = data.user as User;
    expect(user.app_metadata.provider).toBe("email");
    expect(user.app_metadata.providers).toContain("email");
  });

  it("autoconfirms the user (email_confirmed_at / confirmed_at populated)", async () => {
    const { data } = await signUp(freshEmail("confirm"));
    const user = data.user as User & { confirmed_at?: string | null };
    expect(user.email_confirmed_at).toBeTruthy();
    expect(user.confirmed_at).toBeTruthy();
  });

  it("reports the user as not anonymous with empty user_metadata by default", async () => {
    const { data } = await signUp(freshEmail("anon"));
    const user = data.user as User & { is_anonymous?: boolean };
    expect(user.is_anonymous).toBe(false);
    expect(user.user_metadata).toEqual({});
  });

  it("persists user_metadata supplied via signUp options.data", async () => {
    const anon = await makeClient();
    const email = freshEmail("meta");
    const { data, error } = await anon.auth.signUp({
      email,
      password: "password-12345",
      options: { data: { display_name: "Cauth Tester", level: 7 } },
    });
    expect(error).toBeNull();
    expect(data.user?.user_metadata).toMatchObject({ display_name: "Cauth Tester", level: 7 });
  });

  it("rejects a duplicate signup with status 422", async () => {
    const email = freshEmail("dup");
    const first = await signUp(email);
    expect(first.error).toBeNull();

    const { data, error } = await signUp(email);
    expect(error).not.toBeNull();
    expect(error?.status).toBe(422);
    // warpbase tags the GoTrue body with error_code 'user_already_exists'.
    expect(error?.message).toMatch(/already registered/i);
    expect(data.user).toBeNull();
    expect(data.session).toBeNull();
  });

  it("treats emails as case-insensitive for duplicate detection", async () => {
    const base = freshEmail("Case").toLowerCase();
    const first = await signUp(base);
    expect(first.error).toBeNull();
    // Same address, different casing -> still a duplicate.
    const { error } = await signUp(base.toUpperCase());
    expect(error).not.toBeNull();
    expect(error?.status).toBe(422);
  });
});

describe("auth — the access token is a real, verifiable JWT", () => {
  it("verifies with JWT_SECRET and carries the expected claims", async () => {
    const email = freshEmail("jwt");
    const { data } = await signUp(email);
    const session = data.session as Session;
    const user = data.user as User;

    const claims = await verifyJWT(session.access_token, env.JWT_SECRET);
    expect(claims.sub).toBe(user.id);
    expect(claims.role).toBe("authenticated");
    expect(claims.aud).toBe("authenticated");
    expect(claims.email).toBe(email);
    expect(typeof claims.session_id).toBe("string");
    expect((claims.session_id as string).length).toBeGreaterThan(0);
  });

  it("issues a token whose exp is strictly after iat (a positive lifetime)", async () => {
    const { data } = await signUp(freshEmail("exp"));
    const claims = await verifyJWT((data.session as Session).access_token, env.JWT_SECRET);
    expect(typeof claims.iat).toBe("number");
    expect(typeof claims.exp).toBe("number");
    expect(claims.exp as number).toBeGreaterThan(claims.iat as number);
    expect((claims.exp as number) - (claims.iat as number)).toBe(3600);
  });

  it("sets the configured issuer claim", async () => {
    const { data } = await signUp(freshEmail("iss"));
    const claims = await verifyJWT((data.session as Session).access_token, env.JWT_SECRET);
    expect(claims.iss).toBe("warpbase");
  });

  it("uses a JWT header of alg HS256 / typ JWT", async () => {
    const { data } = await signUp(freshEmail("hdr"));
    const token = (data.session as Session).access_token;
    const headerB64 = token.split(".")[0]!;
    const header = JSON.parse(atob(headerB64.replace(/-/g, "+").replace(/_/g, "/")));
    expect(header.alg).toBe("HS256");
    expect(header.typ).toBe("JWT");
  });
});

describe("auth — session envelope (expires_in / expires_at)", () => {
  it("returns a positive numeric expires_in", async () => {
    const { data } = await signUp(freshEmail("expin"));
    const session = data.session as Session;
    expect(typeof session.expires_in).toBe("number");
    expect(session.expires_in).toBeGreaterThan(0);
    expect(session.expires_in).toBe(3600);
  });

  it("returns expires_at ~ now + expires_in (within a small skew)", async () => {
    const before = Math.floor(Date.now() / 1000);
    const { data } = await signUp(freshEmail("expat"));
    const session = data.session as Session;
    const nowGuess = before + session.expires_in;
    // Allow a few seconds of clock/processing skew on either side.
    expect(session.expires_at as number).toBeGreaterThanOrEqual(nowGuess - 5);
    expect(session.expires_at as number).toBeLessThanOrEqual(nowGuess + 5);
  });

  it("declares token_type 'bearer'", async () => {
    const { data } = await signUp(freshEmail("ttype"));
    expect((data.session as Session).token_type).toBe("bearer");
  });
});

describe("auth — signInWithPassword", () => {
  it("returns a session for the correct password", async () => {
    const email = freshEmail("login");
    const password = "right-password-987";
    await signUp(email, password);

    const supabase = await makeClient();
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    expect(error).toBeNull();
    expect(data.session?.access_token).toBeTruthy();
    expect(data.session?.refresh_token).toBeTruthy();
    expect(data.user?.email).toBe(email);
  });

  it("mints a fresh access token on each sign-in (new session_id)", async () => {
    const email = freshEmail("relogin");
    const password = "right-password-987";
    const up = await signUp(email, password);
    const supabase = await makeClient();
    const again = await supabase.auth.signInWithPassword({ email, password });

    const c1 = await verifyJWT((up.data.session as Session).access_token, env.JWT_SECRET);
    const c2 = await verifyJWT((again.data.session as Session).access_token, env.JWT_SECRET);
    expect(c1.sub).toBe(c2.sub); // same user
    expect(c1.session_id).not.toBe(c2.session_id); // distinct sessions
  });

  it("rejects a wrong password with status 400 and a non-empty message", async () => {
    const email = freshEmail("wrongpw");
    await signUp(email, "the-correct-one");

    const supabase = await makeClient();
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password: "definitely-wrong",
    });
    expect(error).not.toBeNull();
    expect(error?.status).toBe(400);
    expect(typeof error?.message).toBe("string");
    expect(error?.message.length).toBeGreaterThan(0);
    expect(data.session).toBeNull();
    expect(data.user).toBeNull();
  });

  it("rejects an unknown email with status 400", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.auth.signInWithPassword({
      email: freshEmail("ghost"),
      password: "whatever-123",
    });
    expect(error).not.toBeNull();
    expect(error?.status).toBe(400);
    expect(data.session).toBeNull();
  });

  it("does not leak whether the email exists (same message for wrong-pw and unknown-email)", async () => {
    const email = freshEmail("enum");
    await signUp(email, "the-correct-one");
    const supabase = await makeClient();

    const wrongPw = await supabase.auth.signInWithPassword({ email, password: "nope-nope" });
    const unknown = await supabase.auth.signInWithPassword({
      email: freshEmail("enum-ghost"),
      password: "nope-nope",
    });
    expect(wrongPw.error?.message).toBe(unknown.error?.message);
  });
});

describe("auth — getUser(jwt)", () => {
  it("returns the user for a valid access token", async () => {
    const email = freshEmail("getuser");
    const { data: up } = await signUp(email);
    const token = (up.session as Session).access_token;

    const supabase = await makeClient(token);
    const { data, error } = await supabase.auth.getUser(token);
    expect(error).toBeNull();
    expect(data.user?.id).toBe(up.user?.id);
    expect(data.user?.email).toBe(email);
    expect(data.user?.role).toBe("authenticated");
  });

  it("errors on a malformed/garbage token", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.auth.getUser("not-a-jwt-at-all");
    expect(error).not.toBeNull();
    // warpbase: an unverifiable bearer is treated as anonymous and /user 401s.
    expect(error?.status).toBe(401);
    expect(data.user).toBeNull();
  });

  it("errors on a structurally-valid JWT signed with the WRONG secret", async () => {
    const forged = await signJWT(
      { sub: crypto.randomUUID(), role: "authenticated", aud: "authenticated" },
      "a-totally-different-secret-key-32+chars",
      { issuer: "warpbase", expiresIn: 3600 },
    );
    const supabase = await makeClient();
    const { error } = await supabase.auth.getUser(forged);
    expect(error).not.toBeNull();
    expect(error?.status).toBe(401);
  });

  it("errors on an EXPIRED token (exp in the past)", async () => {
    // Sign a token that is already expired (negative lifetime).
    const expired = await signJWT(
      { sub: crypto.randomUUID(), role: "authenticated", aud: "authenticated" },
      env.JWT_SECRET,
      { issuer: "warpbase", expiresIn: -3600 },
    );
    const supabase = await makeClient();
    const { data, error } = await supabase.auth.getUser(expired);
    expect(error).not.toBeNull();
    expect(error?.status).toBe(401);
    expect(data.user).toBeNull();
  });

  it("errors for a well-signed token whose sub does not exist", async () => {
    // Validly signed by warpbase's secret, but the user was never created.
    const orphan = await signJWT(
      { sub: crypto.randomUUID(), role: "authenticated", aud: "authenticated", session_id: "x" },
      env.JWT_SECRET,
      { issuer: "warpbase", expiresIn: 3600 },
    );
    const supabase = await makeClient();
    const { data, error } = await supabase.auth.getUser(orphan);
    expect(error).not.toBeNull();
    // warpbase returns 404 user_not_found when the (valid) sub has no row.
    expect(error?.status).toBe(404);
    expect(data.user).toBeNull();
  });
});

describe("auth — refreshSession (rotation)", () => {
  it("returns a NEW access_token and NEW refresh_token", async () => {
    const { data: up } = await signUp(freshEmail("refresh"));
    const session = up.session as Session;

    const supabase = await makeClient();
    const { data, error } = await supabase.auth.refreshSession({
      refresh_token: session.refresh_token,
    } as Session);
    expect(error).toBeNull();
    const next = data.session as Session;
    expect(next.access_token).toBeTruthy();
    expect(next.refresh_token).toBeTruthy();
    expect(next.refresh_token).not.toBe(session.refresh_token); // rotated
    expect(data.user?.id).toBe(up.user?.id);
  });

  it("preserves the user identity across refresh (same sub, same session_id)", async () => {
    const { data: up } = await signUp(freshEmail("refresh-id"));
    const session = up.session as Session;
    const orig = await verifyJWT(session.access_token, env.JWT_SECRET);

    const supabase = await makeClient();
    const { data } = await supabase.auth.refreshSession({
      refresh_token: session.refresh_token,
    } as Session);
    const next = await verifyJWT((data.session as Session).access_token, env.JWT_SECRET);
    expect(next.sub).toBe(orig.sub);
    expect(next.session_id).toBe(orig.session_id); // rotation stays within the session
  });

  it("rejects reuse of the OLD refresh_token after rotation", async () => {
    const { data: up } = await signUp(freshEmail("reuse"));
    const oldRefresh = (up.session as Session).refresh_token;

    const supabase = await makeClient();
    const first = await supabase.auth.refreshSession({ refresh_token: oldRefresh } as Session);
    expect(first.error).toBeNull();

    // The original refresh token was revoked on rotation -> reuse fails.
    const reuse = await supabase.auth.refreshSession({ refresh_token: oldRefresh } as Session);
    expect(reuse.error).not.toBeNull();
    expect(reuse.error?.status).toBe(400);
    expect(reuse.data.session).toBeNull();
  });

  it("allows the NEW refresh_token to be used once more (chained rotation)", async () => {
    const { data: up } = await signUp(freshEmail("chain"));
    const supabase = await makeClient();

    const r1 = await supabase.auth.refreshSession({
      refresh_token: (up.session as Session).refresh_token,
    } as Session);
    expect(r1.error).toBeNull();
    const r2 = await supabase.auth.refreshSession({
      refresh_token: (r1.data.session as Session).refresh_token,
    } as Session);
    expect(r2.error).toBeNull();
    expect((r2.data.session as Session).refresh_token).not.toBe(
      (r1.data.session as Session).refresh_token,
    );
  });

  it("rejects a refresh with a completely unknown refresh_token", async () => {
    const supabase = await makeClient();
    const { error } = await supabase.auth.refreshSession({
      refresh_token: "this-token-was-never-issued",
    } as Session);
    expect(error).not.toBeNull();
    expect(error?.status).toBe(400);
  });
});

describe("auth — signOut revokes the session", () => {
  it("after signOut, the session's refresh_token can no longer be refreshed", async () => {
    const email = freshEmail("signout");
    const { data: up } = await signUp(email);
    const session = up.session as Session;

    // Establish a real GoTrue session in the client (the harness only injects an
    // Authorization header), so signOut() actually POSTs /logout with the token.
    const supabase = await makeClient(session.access_token);
    const set = await supabase.auth.setSession({
      access_token: session.access_token,
      refresh_token: session.refresh_token,
    });
    expect(set.error).toBeNull();

    const { error: outErr } = await supabase.auth.signOut();
    expect(outErr).toBeNull();

    // The refresh tokens for that session were revoked -> refresh now fails.
    const refresher = await makeClient();
    const { error } = await refresher.auth.refreshSession({
      refresh_token: session.refresh_token,
    } as Session);
    expect(error).not.toBeNull();
    expect(error?.status).toBe(400);
  });

  it("signOut is idempotent / safe with no usable server session (harness header only)", async () => {
    // makeClient(token) injects the bearer but does NOT establish a GoTrue
    // session, so signOut() short-circuits client-side and succeeds as a no-op.
    const { data: up } = await signUp(freshEmail("signout-noop"));
    const supabase = await makeClient((up.session as Session).access_token);
    const { error } = await supabase.auth.signOut();
    expect(error).toBeNull();
  });
});

describe("auth — distinct users", () => {
  it("two different signups get distinct ids and distinct tokens", async () => {
    const a = await signUp(freshEmail("distinct-a"));
    const b = await signUp(freshEmail("distinct-b"));
    expect(a.data.user?.id).not.toBe(b.data.user?.id);
    expect((a.data.session as Session).access_token).not.toBe(
      (b.data.session as Session).access_token,
    );
    expect((a.data.session as Session).refresh_token).not.toBe(
      (b.data.session as Session).refresh_token,
    );

    const ca = await verifyJWT((a.data.session as Session).access_token, env.JWT_SECRET);
    const cb = await verifyJWT((b.data.session as Session).access_token, env.JWT_SECRET);
    expect(ca.sub).not.toBe(cb.sub);
    expect(ca.session_id).not.toBe(cb.session_id);
  });

  it("the same user signing in twice gets two distinct refresh tokens", async () => {
    const email = freshEmail("twologin");
    const password = "same-user-pass-1";
    const up = await signUp(email, password);
    const supabase = await makeClient();
    const again = await supabase.auth.signInWithPassword({ email, password });
    expect((up.data.session as Session).refresh_token).not.toBe(
      (again.data.session as Session).refresh_token,
    );
  });
});

describe("auth — input validation", () => {
  it("rejects signUp with an empty password", async () => {
    const anon = await makeClient();
    // supabase-js only validates locally that an email/phone is present (not the
    // password), so the empty password reaches warpbase, which returns a 400
    // validation error ("email and password are required").
    const { data, error } = await anon.auth.signUp({ email: freshEmail("empty-pw"), password: "" });
    expect(error).not.toBeNull();
    expect(error?.status).toBe(400);
    expect(data.session).toBeNull();
    expect(data.user).toBeNull();
  });
});
