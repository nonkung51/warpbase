// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Minimal HS256 JWT sign/verify on Web Crypto — no external dependency, so the
// same code runs in Workers and in tests. Compatible with the tokens supabase-js
// expects: it treats the access token as opaque and just forwards it.

import type { Claims } from "./types";
import { b64urlDecode, b64urlEncode, b64urlEncodeStr } from "./util";

const enc = new TextEncoder();
const dec = new TextDecoder();

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export interface SignOptions {
  /** Seconds until expiry. Omit for no `exp` (e.g. anon/service keys can be long-lived). */
  expiresIn?: number;
  issuer?: string;
}

/** Sign a JWT (HS256). `iat`/`exp` are filled in unless already present. */
export async function signJWT(
  payload: Record<string, unknown>,
  secret: string,
  opts: SignOptions = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const body: Record<string, unknown> = { iat: now, ...payload };
  if (opts.issuer && body.iss === undefined) body.iss = opts.issuer;
  if (opts.expiresIn !== undefined && body.exp === undefined) {
    body.exp = now + opts.expiresIn;
  }

  const header = { alg: "HS256", typ: "JWT" };
  const signingInput =
    b64urlEncodeStr(JSON.stringify(header)) + "." + b64urlEncodeStr(JSON.stringify(body));

  const key = await hmacKey(secret);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(signingInput));
  return signingInput + "." + b64urlEncode(new Uint8Array(sig));
}

class JWTError extends Error {}

/** Verify signature + expiry and return the claims. Throws JWTError on failure. */
export async function verifyJWT(token: string, secret: string): Promise<Claims> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new JWTError("malformed token");
  const [h, p, s] = parts as [string, string, string];

  const key = await hmacKey(secret);
  const ok = await crypto.subtle.verify(
    "HMAC",
    key,
    b64urlDecode(s),
    enc.encode(h + "." + p),
  );
  if (!ok) throw new JWTError("bad signature");

  let claims: Claims;
  try {
    claims = JSON.parse(dec.decode(b64urlDecode(p)));
  } catch {
    throw new JWTError("bad payload");
  }

  const now = Math.floor(Date.now() / 1000);
  if (typeof claims.exp === "number" && claims.exp < now) throw new JWTError("token expired");
  if (!claims.role) claims.role = "authenticated";
  return claims;
}
