// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Generate the warpbase JWT secret and the anon / service_role API keys — exactly
// like Supabase's keys: long-lived JWTs signed (HS256) with the project secret.
// Self-contained (Web Crypto only) so the CLI has no dependency on Worker types;
// the token format mirrors src/shared/jwt.ts so keys verify identically at runtime.

const enc = new TextEncoder();
const TEN_YEARS = 10 * 365 * 24 * 60 * 60;

function b64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlStr(s: string): string {
  return b64url(enc.encode(s));
}

async function signJWT(
  payload: Record<string, unknown>,
  secret: string,
  opts: { issuer?: string; expiresIn?: number } = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const body: Record<string, unknown> = { iat: now, ...payload };
  if (opts.issuer && body.iss === undefined) body.iss = opts.issuer;
  if (opts.expiresIn !== undefined && body.exp === undefined) body.exp = now + opts.expiresIn;

  const header = { alg: "HS256", typ: "JWT" };
  const signingInput = b64urlStr(JSON.stringify(header)) + "." + b64urlStr(JSON.stringify(body));
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(signingInput));
  return signingInput + "." + b64url(new Uint8Array(sig));
}

/** A strong random JWT secret (base64url, ~48 bytes of entropy). */
export function generateSecret(bytes = 48): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return b64url(buf);
}

export interface ApiKeys {
  anonKey: string;
  serviceRoleKey: string;
}

/** Mint the anon + service_role keys for a project secret. */
export async function generateApiKeys(secret: string, issuer = "warpbase"): Promise<ApiKeys> {
  const [anonKey, serviceRoleKey] = await Promise.all([
    signJWT({ role: "anon" }, secret, { issuer, expiresIn: TEN_YEARS }),
    signJWT({ role: "service_role" }, secret, { issuer, expiresIn: TEN_YEARS }),
  ]);
  return { anonKey, serviceRoleKey };
}

// ---- Local development (fixed, well-known) ---------------------------------
// Like the Supabase CLI, local dev uses a FIXED secret so the anon/service keys
// are identical every run, for every project. NEVER use these in production.

export const LOCAL_JWT_SECRET = "super-secret-jwt-token-with-at-least-32-characters-long";
const LOCAL_IAT = 1700000000; // fixed → deterministic tokens
const LOCAL_EXP = 2000000000; // 2033

/** The fixed local anon + service_role keys (deterministic). */
export async function localApiKeys(): Promise<ApiKeys> {
  const claims = (role: string) => ({ role, iss: "warpbase", iat: LOCAL_IAT, exp: LOCAL_EXP });
  const [anonKey, serviceRoleKey] = await Promise.all([
    signJWT(claims("anon"), LOCAL_JWT_SECRET),
    signJWT(claims("service_role"), LOCAL_JWT_SECRET),
  ]);
  return { anonKey, serviceRoleKey };
}
