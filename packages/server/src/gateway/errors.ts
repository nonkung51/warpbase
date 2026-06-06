// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Error responses shaped to match what supabase-js expects to parse:
//  - PostgREST (postgrest-js): { code, details, hint, message }
//  - GoTrue   (auth-js):       { code, error_code, msg }

import { corsHeaders } from "./cors";

interface PostgrestErrorBody {
  code: string;
  details: string | null;
  hint: string | null;
  message: string;
}

function json(body: unknown, status: number, req: Request): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...corsHeaders(req) },
  });
}

/** PostgREST-style error (used by the /rest layer). */
export function postgrestError(
  req: Request,
  status: number,
  message: string,
  opts: { code?: string; details?: string | null; hint?: string | null } = {},
): Response {
  const body: PostgrestErrorBody = {
    code: opts.code ?? `PGRST${status}`,
    details: opts.details ?? null,
    hint: opts.hint ?? null,
    message,
  };
  return json(body, status, req);
}

/** GoTrue-style error (used by the /auth layer). */
export function authError(
  req: Request,
  status: number,
  msg: string,
  errorCode?: string,
): Response {
  return json({ code: status, error_code: errorCode, msg }, status, req);
}

/** A thrown error carrying an HTTP status, caught at the worker boundary. */
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public kind: "postgrest" | "auth" = "postgrest",
    public errorCode?: string,
  ) {
    super(message);
  }

  toResponse(req: Request): Response {
    return this.kind === "auth"
      ? authError(req, this.status, this.message, this.errorCode)
      : postgrestError(req, this.status, this.message, { code: this.errorCode });
  }
}
