// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors

/** Permissive CORS, like a default Supabase deployment. */
// TODO: tighten this up in the future, e.g. only allow certain origins and headers.
export function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("Origin") ?? "*";
  const reqHeaders =
    req.headers.get("Access-Control-Request-Headers") ??
    "authorization, apikey, content-type, x-client-info, prefer, range";
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD",
    "Access-Control-Allow-Headers": reqHeaders,
    "Access-Control-Expose-Headers": "content-range, content-profile, prefer",
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

export function preflight(req: Request): Response {
  return new Response(null, { status: 204, headers: corsHeaders(req) });
}
