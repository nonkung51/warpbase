// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// RPC (/rest/v1/rpc/{fn}). In Postgres, PostgREST exposes user-defined SQL
// functions here. SQLite has no stored procedures and no PL/pgSQL, so warpbase
// cannot host database functions — RPC is intentionally **unsupported**.
//
// Rather than invent a non-compatible substitute, every call is answered exactly
// as a real Supabase/PostgREST deployment answers a call to a function that was
// never defined: 404 with code PGRST202. To the client this is indistinguishable
// from a project that simply hasn't declared that function.

import { HttpError } from "../gateway/errors";
import type { AppContext } from "../shared/types";

/** The argument names a call supplies, so the error can render the searched
 *  signature the way PostgREST does (e.g. `public.add(a, b)`). Best-effort. */
async function argNames(ctx: AppContext): Promise<string[]> {
  if (ctx.req.method === "GET") return [...ctx.url.searchParams.keys()];
  if (ctx.req.method === "POST") {
    try {
      const body = await ctx.req.json();
      return body && typeof body === "object" && !Array.isArray(body) ? Object.keys(body) : [];
    } catch {
      return [];
    }
  }
  return [];
}

/** Always 404 PGRST202 — matches PostgREST's "function not in the schema cache". */
export async function handleRpc(ctx: AppContext, fnName: string): Promise<Response> {
  const signature = `public.${fnName}(${(await argNames(ctx)).join(", ")})`;
  throw new HttpError(
    404,
    `Could not find the ${signature} function in the schema cache`,
    "postgrest",
    "PGRST202",
  );
}
