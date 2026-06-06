// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Contract tests — AREA: protocol.
//
// Cross-cutting HTTP / wire-protocol semantics of the warpbase Worker (the
// Kong-equivalent gateway + PostgREST-shaped error envelope). These hit the
// Worker DIRECTLY via `SELF.fetch` (not through supabase-js) so we can assert
// raw status codes, headers, and error bodies the way the real
// Supabase/PostgREST/GoTrue/Kong edge would emit them. A few cases also drive
// the real supabase-js client to confirm the envelope is parseable end to end.
//
// Namespacing (shared D1 across all files):
//   - tables prefixed "cp_"
//   - emails end with "-cprotocol@example.com"

import { SELF, env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { signJWT } from "../../../src/shared/jwt";
import { makeClient } from "../../harness/supabase";
import { createTable, resetTable } from "../../harness/seed";

const BASE = "https://warpbase.test";

/** Mint an anon apikey JWT signed with the test secret, exactly like the harness. */
function anonKey(): Promise<string> {
  return signJWT({ role: "anon" }, env.JWT_SECRET, { issuer: "warpbase", expiresIn: 3600 });
}

/** Standard supabase-js REST headers: apikey + Authorization both present. */
function restHeaders(key: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    "content-type": "application/json",
    ...extra,
  };
}

interface PgErr {
  code: string;
  message: string;
  details: string | null;
  hint: string | null;
}

beforeAll(async () => {
  await createTable("cp_items");
});

// =====================================================================
// Health / liveness
// =====================================================================
describe("protocol — health endpoint", () => {
  it("GET / returns 200 { name:'warpbase', status:'ok' }", async () => {
    const res = await SELF.fetch(`${BASE}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    const body = (await res.json()) as { name: string; status: string; version?: string };
    expect(body.name).toBe("warpbase");
    expect(body.status).toBe("ok");
  });

  it("GET /health returns 200 { name:'warpbase', status:'ok' }", async () => {
    const res = await SELF.fetch(`${BASE}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { name: string; status: string };
    expect(body.name).toBe("warpbase");
    expect(body.status).toBe("ok");
  });

  it("health response carries CORS headers (gateway wraps every JSON response)", async () => {
    const res = await SELF.fetch(`${BASE}/health`, { headers: { Origin: "https://app.example.com" } });
    expect(res.status).toBe(200);
    // warpbase echoes the request Origin (permissive CORS).
    expect(res.headers.get("access-control-allow-origin")).toBe("https://app.example.com");
  });
});

// =====================================================================
// CORS preflight (OPTIONS) — the Kong-equivalent preflight handler.
// =====================================================================
describe("protocol — CORS preflight", () => {
  it("OPTIONS /rest/v1/anything → 204 with Allow-Origin and Allow-Methods", async () => {
    const res = await SELF.fetch(`${BASE}/rest/v1/anything`, {
      method: "OPTIONS",
      headers: { Origin: "https://app.example.com" },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://app.example.com");
    const methods = res.headers.get("access-control-allow-methods") ?? "";
    for (const m of ["GET", "POST", "PATCH", "DELETE", "OPTIONS"]) {
      expect(methods).toContain(m);
    }
  });

  it("OPTIONS preflight has an empty body (204 No Content)", async () => {
    const res = await SELF.fetch(`${BASE}/rest/v1/cp_items`, { method: "OPTIONS" });
    expect(res.status).toBe(204);
    const text = await res.text();
    expect(text).toBe("");
  });

  it("preflight with no Origin falls back to Allow-Origin '*'", async () => {
    const res = await SELF.fetch(`${BASE}/rest/v1/cp_items`, { method: "OPTIONS" });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("preflight echoes back the requested headers (Access-Control-Request-Headers)", async () => {
    const res = await SELF.fetch(`${BASE}/rest/v1/cp_items`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://app.example.com",
        "Access-Control-Request-Headers": "authorization, apikey, x-custom",
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-headers")).toBe("authorization, apikey, x-custom");
  });

  it("preflight default allow-headers cover the supabase-js header set", async () => {
    const res = await SELF.fetch(`${BASE}/rest/v1/cp_items`, { method: "OPTIONS" });
    const allow = (res.headers.get("access-control-allow-headers") ?? "").toLowerCase();
    for (const h of ["authorization", "apikey", "content-type", "prefer", "range"]) {
      expect(allow).toContain(h);
    }
  });

  it("preflight exposes content-range (so postgrest-js can read counts)", async () => {
    const res = await SELF.fetch(`${BASE}/rest/v1/cp_items`, { method: "OPTIONS" });
    const expose = (res.headers.get("access-control-expose-headers") ?? "").toLowerCase();
    expect(expose).toContain("content-range");
  });

  it("preflight sets Access-Control-Max-Age and Allow-Credentials", async () => {
    const res = await SELF.fetch(`${BASE}/rest/v1/cp_items`, { method: "OPTIONS" });
    expect(res.headers.get("access-control-max-age")).toBe("86400");
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
  });

  it("OPTIONS works for any prefix, e.g. /auth/v1 and /storage/v1", async () => {
    for (const path of ["/auth/v1/token", "/storage/v1/object/bucket/x", "/functions/v1/hello"]) {
      const res = await SELF.fetch(`${BASE}${path}`, { method: "OPTIONS" });
      expect(res.status).toBe(204);
      expect(res.headers.get("access-control-allow-methods")).toBeTruthy();
    }
  });

  it("OPTIONS on an unknown path is still treated as a preflight (204, not 404)", async () => {
    // The router short-circuits OPTIONS before route dispatch.
    const res = await SELF.fetch(`${BASE}/totally/unknown`, { method: "OPTIONS" });
    expect(res.status).toBe(204);
  });
});

// =====================================================================
// 404 unknown route — PostgREST-shaped error envelope.
// =====================================================================
describe("protocol — 404 unknown route", () => {
  it("returns a PostgREST-shaped body { code, message, details, hint }", async () => {
    const res = await SELF.fetch(`${BASE}/nope`);
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/json");
    const body = (await res.json()) as PgErr;
    expect(body.code).toContain("PGRST");
    expect(body.code).toBe("PGRST404");
    expect(typeof body.message).toBe("string");
    // The envelope must carry all four keys, even when null.
    expect(body).toHaveProperty("details");
    expect(body).toHaveProperty("hint");
    expect(body.details).toBeNull();
    expect(body.hint).toBeNull();
  });

  it("a deep unknown path also 404s with PGRST404", async () => {
    const res = await SELF.fetch(`${BASE}/v2/does/not/exist`);
    expect(res.status).toBe(404);
    const body = (await res.json()) as PgErr;
    expect(body.code).toBe("PGRST404");
  });

  it("a 404 error body still carries CORS headers", async () => {
    const res = await SELF.fetch(`${BASE}/nope`, { headers: { Origin: "https://x.example.com" } });
    expect(res.status).toBe(404);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://x.example.com");
  });
});

// =====================================================================
// Bad REST queries — 400 PostgREST error with a helpful message.
// =====================================================================
describe("protocol — bad REST query → 400 PostgREST error", () => {
  it("unsupported filter operator → 400 with a helpful message", async () => {
    const key = await anonKey();
    const res = await SELF.fetch(`${BASE}/rest/v1/cp_items?priority=foo.5`, {
      headers: restHeaders(key),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as PgErr;
    // warpbase emits a generic PGRST<status> code; real PostgREST uses PGRST100
    // for query-parse errors. We assert the warpbase contract (PGRST400) here and
    // record the divergence in suspectedGaps.
    expect(body.code).toBe("PGRST400");
    expect(body.message.toLowerCase()).toContain("unsupported operator");
    // Helpful hint about which operators ARE supported is folded into the message.
    expect(body.message).toContain("foo");
  });

  it("malformed filter (no operator dot) → 400", async () => {
    const key = await anonKey();
    const res = await SELF.fetch(`${BASE}/rest/v1/cp_items?priority=5`, {
      headers: restHeaders(key),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as PgErr;
    expect(body.code).toBe("PGRST400");
    expect(body.message.toLowerCase()).toContain("malformed filter");
  });

  it("invalid order modifier → 400", async () => {
    const key = await anonKey();
    const res = await SELF.fetch(`${BASE}/rest/v1/cp_items?order=priority.sideways`, {
      headers: restHeaders(key),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as PgErr;
    expect(body.code).toBe("PGRST400");
    expect(body.message.toLowerCase()).toContain("order");
  });

  it("invalid limit value → 400", async () => {
    const key = await anonKey();
    const res = await SELF.fetch(`${BASE}/rest/v1/cp_items?limit=-3`, {
      headers: restHeaders(key),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as PgErr;
    expect(body.code).toBe("PGRST400");
    expect(body.message.toLowerCase()).toContain("limit");
  });

  it("invalid table identifier (non-ident chars) → 400", async () => {
    const key = await anonKey();
    const res = await SELF.fetch(`${BASE}/rest/v1/bad-table-name`, {
      headers: restHeaders(key),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as PgErr;
    expect(body.code).toBe("PGRST400");
    expect(body.message.toLowerCase()).toContain("invalid table name");
  });

  it("the 400 envelope is parseable by the real supabase-js client", async () => {
    // postgrest-js requires { code, message, details, hint }; this proves the
    // shape round-trips through the real client rather than just over the wire.
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from("cp_items")
      .select("*")
      // a filter the parser rejects (unsupported op via raw filter)
      .filter("priority", "weird" as never, 1);
    expect(data).toBeNull();
    expect(error).not.toBeNull();
    expect(error!.code).toBe("PGRST400");
    expect(typeof error!.message).toBe("string");
  });
});

// =====================================================================
// Content-Range header on a successful select.
// =====================================================================
describe("protocol — Content-Range header", () => {
  beforeEach(() => resetTable("cp_items"));

  it("present on a plain select with total '*' when count is not requested", async () => {
    const key = await anonKey();
    // seed 3 rows directly
    await env.DB.prepare("INSERT INTO cp_items (title) VALUES ('a'),('b'),('c')").run();

    const res = await SELF.fetch(`${BASE}/rest/v1/cp_items?select=id`, {
      headers: restHeaders(key),
    });
    expect(res.status).toBe(200);
    const cr = res.headers.get("content-range");
    expect(cr).not.toBeNull();
    // 3 rows returned starting at offset 0, total unknown → "0-2/*"
    expect(cr).toBe("0-2/*");
  });

  it("uses '*/N' form for an empty result set", async () => {
    const key = await anonKey();
    const res = await SELF.fetch(`${BASE}/rest/v1/cp_items?select=id`, {
      headers: restHeaders(key),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-range")).toBe("*/*");
    expect(await res.json()).toEqual([]);
  });

  it("reflects an offset in the start of the range", async () => {
    const key = await anonKey();
    await env.DB.prepare("INSERT INTO cp_items (title) VALUES ('a'),('b'),('c'),('d')").run();
    const res = await SELF.fetch(`${BASE}/rest/v1/cp_items?select=id&order=id.asc&offset=1&limit=2`, {
      headers: restHeaders(key),
    });
    expect(res.status).toBe(200);
    // offset 1, 2 rows returned → "1-2/*"
    expect(res.headers.get("content-range")).toBe("1-2/*");
  });

  it("includes an exact total when Prefer: count=exact is sent", async () => {
    const key = await anonKey();
    await env.DB.prepare("INSERT INTO cp_items (title) VALUES ('a'),('b'),('c')").run();
    const res = await SELF.fetch(`${BASE}/rest/v1/cp_items?select=id`, {
      headers: restHeaders(key, { Prefer: "count=exact" }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-range")).toBe("0-2/3");
  });

  it("HEAD request (count=exact) returns a Content-Range with the exact total", async () => {
    const key = await anonKey();
    await env.DB.prepare("INSERT INTO cp_items (title) VALUES ('a'),('b')").run();
    const res = await SELF.fetch(`${BASE}/rest/v1/cp_items?select=id`, {
      method: "HEAD",
      headers: restHeaders(key, { Prefer: "count=exact" }),
    });
    expect(res.status).toBe(200);
    // warpbase still runs the SELECT for HEAD (no head-only short-circuit), so
    // the range numerator reflects the fetched rows; the workerd runtime strips
    // the body for HEAD. Range: rows 0-1 of total 2 → "0-1/2".
    // NOTE: real PostgREST does NOT fetch rows for a HEAD count and emits "*/2".
    // Recorded in suspectedGaps.
    expect(res.headers.get("content-range")).toBe("0-1/2");
  });

  it("Content-Range is reachable through the real supabase-js client (count)", async () => {
    await env.DB.prepare("INSERT INTO cp_items (title) VALUES ('a'),('b'),('c'),('d')").run();
    const supabase = await makeClient();
    const { count, error } = await supabase
      .from("cp_items")
      .select("*", { count: "exact", head: true });
    expect(error).toBeNull();
    expect(count).toBe(4);
  });
});

// =====================================================================
// RPC routing + error envelopes.
// =====================================================================
// RPC is unsupported on SQLite: every /rpc/{fn} call is answered exactly as a
// real PostgREST gives for an undefined function — 404 PGRST202.
describe("protocol — rpc is unsupported (always PGRST202)", () => {
  it("an rpc call → 404 PGRST202 (matches PostgREST 'function not in schema cache')", async () => {
    const key = await anonKey();
    const res = await SELF.fetch(`${BASE}/rest/v1/rpc/cp_no_such_fn`, {
      method: "POST",
      headers: restHeaders(key),
      body: "{}",
    });
    expect(res.status).toBe(404);
    const body = (await res.json()) as PgErr;
    expect(body.code).toBe("PGRST202");
    expect(body.message.toLowerCase()).toContain("could not find");
    expect(body.message.toLowerCase()).toContain("schema cache");
  });

  it("the unsupported rpc error still carries CORS headers", async () => {
    const key = await anonKey();
    const res = await SELF.fetch(`${BASE}/rest/v1/rpc/add`, {
      method: "POST",
      headers: restHeaders(key, { Origin: "https://app.example.com" }),
      body: JSON.stringify({ a: 2, b: 5 }),
    });
    expect(res.status).toBe(404);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://app.example.com");
    expect(((await res.json()) as PgErr).code).toBe("PGRST202");
  });
});

// =====================================================================
// Embedded-resource relationship error (PGRST200) — analogous to PostgREST.
// =====================================================================
describe("protocol — embedded resource relationship error", () => {
  it("requesting an embed with no FK relationship → 400 PGRST200", async () => {
    const key = await anonKey();
    // cp_items has no FK to a 'cp_items' parent; ask for a bogus embed.
    const res = await SELF.fetch(
      `${BASE}/rest/v1/cp_items?select=${encodeURIComponent("id,cp_unrelated(id)")}`,
      { headers: restHeaders(key) },
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as PgErr;
    expect(body.code).toBe("PGRST200");
    expect(body.message.toLowerCase()).toContain("relationship");
  });

  it("a nested (deeper than one level) embed → 501 PGRST501 (not-yet-supported)", async () => {
    const key = await anonKey();
    // alias:table(child(col)) — warpbase supports only one level of embedding.
    const res = await SELF.fetch(
      `${BASE}/rest/v1/cp_items?select=${encodeURIComponent("id,a:cp_x(b:cp_y(id))")}`,
      { headers: restHeaders(key) },
    );
    expect(res.status).toBe(501);
    const body = (await res.json()) as PgErr;
    // warpbase invents a PGRST501 code for the unimplemented nested-embed case;
    // real PostgREST fully supports nested embeds (no 501). Recorded in gaps.
    expect(body.code).toBe("PGRST501");
    expect(body.message.toLowerCase()).toContain("nested");
  });
});

// =====================================================================
// Method handling.
// =====================================================================
describe("protocol — HTTP method handling", () => {
  it("PUT to a REST table (no upsert path) → 405 method not allowed", async () => {
    const key = await anonKey();
    const res = await SELF.fetch(`${BASE}/rest/v1/cp_items`, {
      method: "PUT",
      headers: restHeaders(key),
      body: JSON.stringify({ title: "x" }),
    });
    expect(res.status).toBe(405);
    const body = (await res.json()) as PgErr;
    // 405 → generic PGRST405 code (warpbase derives PGRST<status>).
    expect(body.code).toBe("PGRST405");
    expect(body.message.toLowerCase()).toContain("not allowed");
  });

  it("GET rpc is also unsupported → 404 PGRST202 (same as POST)", async () => {
    const key = await anonKey();
    const res = await SELF.fetch(`${BASE}/rest/v1/rpc/add?a=4&b=6`, {
      headers: restHeaders(key),
    });
    expect(res.status).toBe(404);
    expect(((await res.json()) as PgErr).code).toBe("PGRST202");
  });
});

// =====================================================================
// Server errors are caught at the worker boundary as PGRST500.
// =====================================================================
describe("protocol — internal error envelope", () => {
  it("a query against a nonexistent table returns 404 PGRST205", async () => {
    const key = await anonKey();
    const res = await SELF.fetch(`${BASE}/rest/v1/cp_definitely_missing_table?select=id`, {
      headers: restHeaders(key),
    });
    // warpbase validates the relation up front and returns PostgREST's
    // 404 PGRST205 (undefined_table), matching real PostgREST.
    expect(res.status).toBe(404);
    const body = (await res.json()) as PgErr;
    expect(body.code).toBe("PGRST205");
    expect(typeof body.message).toBe("string");
  });
});

// =====================================================================
// Auth (GoTrue) error envelope is distinct from the PostgREST one.
// =====================================================================
describe("protocol — auth error envelope (GoTrue-shaped)", () => {
  it("unknown auth route → 404 GoTrue-shaped body { code, msg }", async () => {
    const res = await SELF.fetch(`${BASE}/auth/v1/no-such-endpoint`);
    expect(res.status).toBe(404);
    const body = (await res.json()) as { code: number; msg: string; error_code?: string };
    // GoTrue errors are { code:<status>, error_code, msg } — NOT PostgREST shaped.
    expect(body.code).toBe(404);
    expect(typeof body.msg).toBe("string");
    expect(body).not.toHaveProperty("hint");
  });

  it("signup with missing fields → 400 GoTrue validation error", async () => {
    const res = await SELF.fetch(`${BASE}/auth/v1/signup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "" }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: number; error_code?: string; msg: string };
    expect(body.code).toBe(400);
    expect(body.error_code).toBe("validation_failed");
    expect(body.msg.toLowerCase()).toContain("required");
  });
});

// =====================================================================
// Functions error envelope. (Shelved: Edge Functions are out of the MVP — the
// /functions/v1 route was removed, so unknown paths now fall through to the
// gateway's generic PGRST404 instead of a functions-shaped envelope.)
// =====================================================================
describe.skip("protocol — functions error envelope", () => {
  it("unknown function → 404 with code FUNCTIONS404 (PostgREST-shaped body)", async () => {
    const key = await anonKey();
    const res = await SELF.fetch(`${BASE}/functions/v1/cp-no-such-fn`, {
      method: "POST",
      headers: restHeaders(key),
      body: "{}",
    });
    expect(res.status).toBe(404);
    const body = (await res.json()) as PgErr;
    // warpbase uses a non-PostgREST code here ("FUNCTIONS404"); supabase-js's
    // FunctionsHttpError only checks the non-2xx status, so the client still
    // surfaces an error. Recorded in suspectedGaps.
    expect(body.code).toBe("FUNCTIONS404");
    expect(body.message.toLowerCase()).toContain("not found");
  });

  it("the real supabase-js functions client surfaces a non-2xx as an error", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.functions.invoke("cp-no-such-fn-2", { body: {} });
    expect(data).toBeNull();
    expect(error).not.toBeNull();
  });
});

// =====================================================================
// apikey / Authorization header handling (gateway auth middleware).
// =====================================================================
describe("protocol — apikey & Authorization handling", () => {
  beforeEach(() => resetTable("cp_items"));

  it("a valid anon apikey can read a public (RLS-disabled) table", async () => {
    const key = await anonKey();
    await env.DB.prepare("INSERT INTO cp_items (title) VALUES ('readable')").run();
    const res = await SELF.fetch(`${BASE}/rest/v1/cp_items?select=title`, {
      headers: restHeaders(key),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ title: "readable" }]);
  });

  it("an invalid bearer token is treated as anonymous (role downgraded), not rejected outright", async () => {
    // buildContext swallows bad JWTs → role 'anon'. With RLS off on cp_items the
    // read still succeeds (warpbase does not 401 at the gateway for a bad token).
    const res = await SELF.fetch(`${BASE}/rest/v1/cp_items?select=title`, {
      headers: { apikey: "garbage", Authorization: "Bearer not-a-real-jwt" },
    });
    expect(res.status).toBe(200);
  });

  // Identity propagation (service_role bypass, authenticated uid via auth.uid())
  // is verified through real RLS behaviour in compat/rls.test.ts — it used to be
  // probed here via the `whoami` RPC, which no longer exists (RPC is unsupported).
});

// =====================================================================
// Content negotiation: .single() Accept header → PGRST116 envelope.
// =====================================================================
describe("protocol — Accept header / single-object negotiation", () => {
  beforeEach(() => resetTable("cp_items"));

  it("Accept: application/vnd.pgrst.object+json with 0 rows → 406 PGRST116", async () => {
    const key = await anonKey();
    const res = await SELF.fetch(`${BASE}/rest/v1/cp_items?select=id&id=eq.999999`, {
      headers: restHeaders(key, { Accept: "application/vnd.pgrst.object+json" }),
    });
    expect(res.status).toBe(406);
    const body = (await res.json()) as PgErr;
    expect(body.code).toBe("PGRST116");
    expect(body.details).toContain("0 rows");
  });

  it("Accept: single-object with multiple rows → 406 PGRST116", async () => {
    const key = await anonKey();
    await env.DB.prepare("INSERT INTO cp_items (title) VALUES ('a'),('b')").run();
    const res = await SELF.fetch(`${BASE}/rest/v1/cp_items?select=id`, {
      headers: restHeaders(key, { Accept: "application/vnd.pgrst.object+json" }),
    });
    expect(res.status).toBe(406);
    const body = (await res.json()) as PgErr;
    expect(body.code).toBe("PGRST116");
    expect(body.details).toContain("2 rows");
  });

  it("Accept: single-object with exactly one row → 200 single object (not an array)", async () => {
    const key = await anonKey();
    await env.DB.prepare("INSERT INTO cp_items (title) VALUES ('only')").run();
    const res = await SELF.fetch(`${BASE}/rest/v1/cp_items?select=title`, {
      headers: restHeaders(key, { Accept: "application/vnd.pgrst.object+json" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body)).toBe(false);
    expect(body).toEqual({ title: "only" });
  });
});

// =====================================================================
// Prefer: return=minimal → 204 with no body (write path).
// =====================================================================
describe("protocol — Prefer: return=minimal", () => {
  beforeEach(() => resetTable("cp_items"));

  it("insert with return=minimal → 201? no — minimal write returns 201 with empty body", async () => {
    const key = await anonKey();
    const res = await SELF.fetch(`${BASE}/rest/v1/cp_items`, {
      method: "POST",
      headers: restHeaders(key, { Prefer: "return=minimal" }),
      body: JSON.stringify({ title: "min" }),
    });
    // warpbase keeps the insert status (201) for minimal writes; body is empty.
    expect(res.status).toBe(201);
    const text = await res.text();
    expect(text).toBe("");
    expect(res.headers.get("content-range")).not.toBeNull();
  });

  it("insert with return=representation → 201 with the row(s)", async () => {
    const key = await anonKey();
    const res = await SELF.fetch(`${BASE}/rest/v1/cp_items`, {
      method: "POST",
      headers: restHeaders(key, { Prefer: "return=representation" }),
      body: JSON.stringify({ title: "rep" }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { title: string }[];
    expect(Array.isArray(body)).toBe(true);
    expect(body[0]!.title).toBe("rep");
  });
});
