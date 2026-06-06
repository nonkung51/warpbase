// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors

import { corsHeaders } from "../gateway/cors";
import { postgrestError } from "../gateway/errors";
import type { AppContext } from "../shared/types";
import type { QueryAST } from "./types";

type Row = Record<string, unknown>;

interface RespOpts {
  status: number;
  /** Total row count for Content-Range, when known (count=exact). */
  total?: number | null;
}

function contentRange(offset: number, returned: number, total: number | null): string {
  const totalStr = total === null ? "*" : String(total);
  if (returned === 0) return `*/${totalStr}`;
  return `${offset}-${offset + returned - 1}/${totalStr}`;
}

/** Format result rows into a PostgREST-shaped Response. */
export function respond(ctx: AppContext, ast: QueryAST, rows: Row[], opts: RespOpts): Response {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...corsHeaders(ctx.req),
  };
  headers["Content-Range"] = contentRange(ast.offset ?? 0, rows.length, opts.total ?? null);

  // Minimal writes: no body.
  if (ast.returning === "minimal") {
    return new Response(null, { status: opts.status === 200 ? 204 : opts.status, headers });
  }

  // .single()/.maybeSingle(): exactly one object expected.
  if (ast.singular) {
    if (rows.length === 1) {
      return new Response(JSON.stringify(rows[0]), { status: opts.status, headers });
    }
    return postgrestError(
      ctx.req,
      406,
      "JSON object requested, multiple (or no) rows returned",
      { code: "PGRST116", details: `Results contain ${rows.length} rows` },
    );
  }

  return new Response(JSON.stringify(rows), { status: opts.status, headers });
}
