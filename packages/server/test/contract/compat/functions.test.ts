// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// supabase-js compatibility contract test — Edge Functions area.
//
// Drives the REAL, unmodified @supabase/supabase-js client (`supabase.functions`)
// against the warpbase Worker inside Miniflare. The goal is to prove warpbase is a
// drop-in substitute for Supabase Edge Functions for the surface warpbase claims to
// support (COMPATIBILITY.md: `invoke(name, { body })` ✅; Deno runtime ❌).
//
// Area prefix: "cf_"   •   Email tag: "-cfunctions@example.com"
//
// Notes on warpbase's contract (src/functions/routes.ts):
//   - Built-in edge functions: `hello`, `echo`. We register a namespaced edge
//     `cf_whoami` here through the documented `registerFunction` extension API to
//     exercise caller-claim access.
//   - Unknown function → HttpError(404) shaped as a PostgREST body
//     { code:"FUNCTIONS404", ... }. supabase-js wraps any non-2xx as FunctionsHttpError.
//   - The handler always serializes JSON results as `application/json` with
//     `JSON.stringify(result ?? null)`.

import { describe, expect, it, beforeAll } from "vitest";
import { FunctionsHttpError } from "@supabase/supabase-js";
import { makeClient } from "../../harness/supabase";
import { signUp, serviceKey } from "../../harness/auth";
// Edge Functions are shelved in the MVP (src/functions/ was removed). This file
// is kept as a `describe.skip` spec; `registerFunction` is stubbed to a no-op so
// the spec still type-checks.
const registerFunction = (..._args: unknown[]): void => {};
import type { AppContext } from "../../../src/shared/types";

// A unique suffix so concurrent files don't collide on signup emails.
const TAG = "-cfunctions@example.com";

beforeAll(() => {
  // To contract-test caller-claim propagation into an edge function (the equivalent
  // of a Supabase Deno function reading the JWT), register a namespaced edge function
  // returning `{ uid, role }` from the request context.
  registerFunction("cf_whoami", (_body: unknown, ctx: AppContext) => ({
    uid: ctx.userId,
    role: ctx.role,
  }));
  // A function whose handler returns a raw Response with a custom content-type, to
  // assert the handler's Response pass-through + CORS-merging behavior.
  registerFunction(
    "cf_raw_text",
    () =>
      new Response("plain-text-payload", {
        status: 200,
        headers: { "content-type": "text/plain" },
      }),
  );
  // A function that echoes back what readBody() parsed, so we can assert body
  // decoding by content-type (json vs text vs none).
  registerFunction("cf_body_kind", (body: unknown) => ({
    typeofBody: body === null ? "null" : Array.isArray(body) ? "array" : typeof body,
    body: body ?? null,
  }));
  // A function that returns `undefined` to assert the `result ?? null` coercion.
  registerFunction("cf_undefined", () => undefined);
});

describe.skip("compat/functions — hello (built-in)", () => {
  it("invoke('hello', { body: { name } }) → { message: 'Hello <name>' }", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.functions.invoke("hello", {
      body: { name: "Ada" },
    });
    expect(error).toBeNull();
    expect(data).toEqual({ message: "Hello Ada" });
  });

  it("defaults name to 'world' when body is an empty object", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.functions.invoke("hello", { body: {} });
    expect(error).toBeNull();
    expect(data).toEqual({ message: "Hello world" });
  });

  it("defaults name to 'world' when body is omitted entirely", async () => {
    const supabase = await makeClient();
    // No body → supabase-js sends no Content-Type/body → readBody() returns null →
    // handler reads `null?.name` → 'world'.
    const { data, error } = await supabase.functions.invoke("hello");
    expect(error).toBeNull();
    expect(data).toEqual({ message: "Hello world" });
  });

  it("uses 'world' when body provides an unrelated field (no name)", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.functions.invoke("hello", {
      body: { other: "x" },
    });
    expect(error).toBeNull();
    expect(data).toEqual({ message: "Hello world" });
  });

  it("interpolates non-trivial names verbatim", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.functions.invoke("hello", {
      body: { name: "Ada Lovelace & Co." },
    });
    expect(error).toBeNull();
    expect(data).toEqual({ message: "Hello Ada Lovelace & Co." });
  });

  it("treats an empty-string name as a literal empty string (no defaulting)", async () => {
    const supabase = await makeClient();
    // `?? "world"` only defaults null/undefined, so "" stays "".
    const { data, error } = await supabase.functions.invoke("hello", {
      body: { name: "" },
    });
    expect(error).toBeNull();
    expect(data).toEqual({ message: "Hello " });
  });
});

describe.skip("compat/functions — echo (built-in, JSON round-trip)", () => {
  it("round-trips a flat object", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.functions.invoke("echo", {
      body: { a: 1, b: "two", c: true },
    });
    expect(error).toBeNull();
    expect(data).toEqual({ a: 1, b: "two", c: true });
  });

  it("round-trips arrays", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.functions.invoke("echo", {
      body: { list: [1, 2, 3], nested: [[4], [5, 6]] },
    });
    expect(error).toBeNull();
    expect(data).toEqual({ list: [1, 2, 3], nested: [[4], [5, 6]] });
  });

  it("round-trips deeply nested JSON", async () => {
    const supabase = await makeClient();
    const payload = {
      level1: { level2: { level3: { values: [{ k: "v" }, { k: "w" }] } } },
      flag: false,
      n: null,
    };
    const { data, error } = await supabase.functions.invoke("echo", { body: payload });
    expect(error).toBeNull();
    expect(data).toEqual(payload);
  });

  it("round-trips a top-level array body", async () => {
    const supabase = await makeClient();
    // supabase-js JSON.stringifies arrays; warpbase parses + echoes them.
    const { data, error } = await supabase.functions.invoke("echo", {
      body: [1, "a", { x: true }],
    });
    expect(error).toBeNull();
    expect(data).toEqual([1, "a", { x: true }]);
  });

  it("preserves numeric precision and booleans", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.functions.invoke("echo", {
      body: { int: 0, neg: -42, float: 3.14159, zeroFalse: false },
    });
    expect(error).toBeNull();
    expect(data).toEqual({ int: 0, neg: -42, float: 3.14159, zeroFalse: false });
  });

  it("preserves an empty object", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.functions.invoke("echo", { body: {} });
    expect(error).toBeNull();
    expect(data).toEqual({});
  });

  it("returns null when echo is invoked with no body at all", async () => {
    const supabase = await makeClient();
    // No body → readBody() returns null → echo returns `body ?? null` → null,
    // serialized as JSON `null`.
    const { data, error } = await supabase.functions.invoke("echo");
    expect(error).toBeNull();
    expect(data).toBeNull();
  });
});

describe.skip("compat/functions — body decoding by content-type", () => {
  it("decodes a JSON object body into an object", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.functions.invoke("cf_body_kind", {
      body: { hello: "world" },
    });
    expect(error).toBeNull();
    expect(data).toEqual({ typeofBody: "object", body: { hello: "world" } });
  });

  it("decodes a string body as text (Content-Type text/plain)", async () => {
    const supabase = await makeClient();
    // supabase-js sets Content-Type: text/plain for string bodies; warpbase's
    // readBody() returns the raw text for text/* content types.
    const { data, error } = await supabase.functions.invoke("cf_body_kind", {
      body: "just a string",
    });
    expect(error).toBeNull();
    expect(data).toEqual({ typeofBody: "string", body: "just a string" });
  });

  it("decodes a missing body as null", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.functions.invoke("cf_body_kind");
    expect(error).toBeNull();
    expect(data).toEqual({ typeofBody: "null", body: null });
  });

  it("decodes a JSON array body as an array", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.functions.invoke("cf_body_kind", {
      body: [1, 2, 3],
    });
    expect(error).toBeNull();
    expect(data).toEqual({ typeofBody: "array", body: [1, 2, 3] });
  });
});

describe.skip("compat/functions — identity (caller claims via cf_whoami edge fn)", () => {
  it("authenticated caller → { uid: <user id>, role: 'authenticated' }", async () => {
    const user = await signUp(`alice${TAG}`);
    const supabase = await makeClient(user.token);
    const { data, error } = await supabase.functions.invoke("cf_whoami");
    expect(error).toBeNull();
    expect(data).toEqual({ uid: user.id, role: "authenticated" });
  });

  it("anonymous caller → { uid: null, role: 'anon' }", async () => {
    const supabase = await makeClient(); // anon key only
    const { data, error } = await supabase.functions.invoke("cf_whoami");
    expect(error).toBeNull();
    expect(data).toEqual({ uid: null, role: "anon" });
  });

  it("service_role caller → { uid: null, role: 'service_role' }", async () => {
    const supabase = await makeClient(await serviceKey());
    const { data, error } = await supabase.functions.invoke("cf_whoami");
    expect(error).toBeNull();
    expect(data).toEqual({ uid: null, role: "service_role" });
  });

  it("two distinct users see their own ids", async () => {
    const bob = await signUp(`bob${TAG}`);
    const carol = await signUp(`carol${TAG}`);
    expect(bob.id).not.toBe(carol.id);

    const bobClient = await makeClient(bob.token);
    const carolClient = await makeClient(carol.token);
    const { data: bobData } = await bobClient.functions.invoke("cf_whoami");
    const { data: carolData } = await carolClient.functions.invoke("cf_whoami");
    expect(bobData).toEqual({ uid: bob.id, role: "authenticated" });
    expect(carolData).toEqual({ uid: carol.id, role: "authenticated" });
  });

  it("an invalid/garbage bearer token is treated as anonymous (not 401)", async () => {
    // buildContext() swallows verify failures → anon. Edge functions don't require
    // auth, so a bad token degrades to anon rather than erroring.
    const supabase = await makeClient("not-a-real-jwt");
    const { data, error } = await supabase.functions.invoke("cf_whoami");
    expect(error).toBeNull();
    expect(data).toEqual({ uid: null, role: "anon" });
  });
});

describe.skip("compat/functions — unknown function error shape", () => {
  it("invoke('does-not-exist') → FunctionsHttpError, no data", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.functions.invoke("cf_does-not-exist", {
      body: {},
    });
    expect(data).toBeNull();
    expect(error).not.toBeNull();
    // Note: instanceof is unreliable across the test runner's duplicated module
    // copies of supabase-js; assert the error identity by name instead.
    expect((error as FunctionsHttpError).name).toBe("FunctionsHttpError");
    // supabase-js' canonical message for any non-2xx.
    expect((error as Error).message).toBe(
      "Edge Function returned a non-2xx status code",
    );
  });

  it("the error context exposes the 404 status and warpbase's error body", async () => {
    const supabase = await makeClient();
    const { error } = await supabase.functions.invoke("cf_unknown_fn");
    const ctx = (error as FunctionsHttpError).context as Response;
    expect(ctx.status).toBe(404);
    // warpbase shapes the 404 as a PostgREST-style body via HttpError. This is a
    // divergence from Supabase (whose 404 body differs); recorded in suspectedGaps.
    const body = (await ctx.json()) as {
      code: string;
      message: string;
      details: string | null;
      hint: string | null;
    };
    expect(body.code).toBe("FUNCTIONS404");
    expect(body.message).toContain("Function not found");
    expect(body.message).toContain("cf_unknown_fn");
  });

  it("does not fall through to the global 404 (the /functions/v1 route is matched)", async () => {
    const supabase = await makeClient();
    const { error } = await supabase.functions.invoke("cf_nope");
    const ctx = (error as FunctionsHttpError).context as Response;
    const body = (await ctx.json()) as { code: string };
    // Confirms the functions handler produced this (FUNCTIONS404), not the
    // gateway's terminal not-found (PGRST404).
    expect(body.code).toBe("FUNCTIONS404");
    expect(body.code).not.toBe("PGRST404");
  });
});

describe.skip("compat/functions — response shaping & content types", () => {
  it("a handler returning undefined yields JSON null (result ?? null)", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.functions.invoke("cf_undefined");
    expect(error).toBeNull();
    expect(data).toBeNull();
  });

  it("a handler returning a raw Response passes through body + content-type", async () => {
    const supabase = await makeClient();
    // Content-Type is text/plain → supabase-js parses the body as text.
    const { data, error } = await supabase.functions.invoke("cf_raw_text");
    expect(error).toBeNull();
    expect(data).toBe("plain-text-payload");
  });

  it("successful JSON responses set content-type application/json (parsed as object)", async () => {
    const supabase = await makeClient();
    // If warpbase didn't send application/json, supabase-js would hand back a
    // string; asserting an object proves the content-type contract.
    const { data, error } = await supabase.functions.invoke("hello", {
      body: { name: "X" },
    });
    expect(error).toBeNull();
    expect(typeof data).toBe("object");
    expect(data).not.toBeNull();
  });

  it("invoke succeeds with a custom non-conflicting header passed through", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.functions.invoke("hello", {
      headers: { "x-custom-header": "abc" },
      body: { name: "Header" },
    });
    expect(error).toBeNull();
    expect(data).toEqual({ message: "Hello Header" });
  });
});

describe.skip("compat/functions — HTTP method handling", () => {
  it("default invoke uses POST and succeeds", async () => {
    const supabase = await makeClient();
    // supabase-js defaults method to POST; warpbase's handler is method-agnostic.
    const { data, error } = await supabase.functions.invoke("hello", {
      body: { name: "Post" },
    });
    expect(error).toBeNull();
    expect(data).toEqual({ message: "Hello Post" });
  });

  it("explicit GET method (no body) still resolves the function", async () => {
    const supabase = await makeClient();
    // warpbase dispatches by path only; GET reaches the handler. readBody() returns
    // null (no body), so hello defaults to 'world'.
    const { data, error } = await supabase.functions.invoke("hello", {
      method: "GET",
    });
    expect(error).toBeNull();
    expect(data).toEqual({ message: "Hello world" });
  });

  it("explicit DELETE method reaches the handler", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.functions.invoke("echo", {
      method: "DELETE",
      body: { deleted: true },
    });
    expect(error).toBeNull();
    expect(data).toEqual({ deleted: true });
  });
});

describe.skip("compat/functions — divergences vs Supabase (documented)", () => {
  it.skip("Deno-runtime semantics (Request/Response, env, esm imports) — not supported (❌)", () => {
    // COMPATIBILITY.md: warpbase runs functions in-Worker via registerFunction,
    // not a Deno runtime / deploy pipeline. Supabase functions get a full Deno
    // Request handler, EdgeRuntime, and `Deno.serve`. Out of scope for warpbase.
  });
});
