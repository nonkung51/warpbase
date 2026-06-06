// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors

const TEXT = new TextEncoder();

/** RFC4122 v4 uuid (replaces Postgres gen_random_uuid()). */
export function uuid(): string {
  return crypto.randomUUID();
}

/** ISO-8601 timestamp with a trailing Z, matching what Supabase returns. */
export function nowISO(): string {
  return new Date().toISOString().replace(/\.\d+Z$/, "Z");
}

/** Base64url-encode bytes (RFC 4648 §5, no padding). The shared encoding used by
 *  JWTs, PBKDF2 hashes, and tokens. */
export function b64urlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Base64url-encode a UTF-8 string. */
export function b64urlEncodeStr(s: string): string {
  return b64urlEncode(TEXT.encode(s));
}

/** Decode a base64url string back to bytes. */
export function b64urlDecode(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Random url-safe token (refresh tokens, etc.). */
export function randomToken(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return b64urlEncode(buf);
}
