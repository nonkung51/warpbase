// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors

import { handleAuth } from "../auth/routes";
import { handleRest } from "../rest/routes";
import type { AppContext } from "../shared/types";
import { corsHeaders, preflight } from "./cors";
import { HttpError, postgrestError } from "./errors";

const json = (ctx: AppContext, body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...corsHeaders(ctx.req) },
  });

/** Top-level dispatch by path prefix — the Kong-equivalent. */
export async function route(ctx: AppContext): Promise<Response> {
  const { pathname } = ctx.url;
  const method = ctx.req.method;

  if (method === "OPTIONS") return preflight(ctx.req);

  if (pathname === "/" || pathname === "/health") {
    return json(ctx, { name: "warpbase", status: "ok", version: "0.0.0" });
  }

  try {
    if (pathname.startsWith("/auth/v1")) {
      return await handleAuth(ctx, pathname.slice("/auth/v1".length) || "/");
    }
    if (pathname.startsWith("/rest/v1")) {
      return await handleRest(ctx, pathname.slice("/rest/v1".length) || "/");
    }
  } catch (err) {
    if (err instanceof HttpError) return err.toResponse(ctx.req);
    const message = err instanceof Error ? err.message : "internal error";
    return postgrestError(ctx.req, 500, message, { code: "PGRST500" });
  }

  return postgrestError(ctx.req, 404, "not found", { code: "PGRST404" });
}
