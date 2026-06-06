// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Parse order/limit/offset and the Prefer/Range/Accept headers.

import { HttpError } from "../../gateway/errors";
import type { OrderTerm, Returning } from "../types";

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function parseOrder(raw: string | null): OrderTerm[] {
  if (!raw) return [];
  return raw.split(",").map((term) => {
    const parts = term.trim().split(".");
    const column = parts[0] ?? "";
    if (!IDENT.test(column)) throw new HttpError(400, `invalid order column: ${column}`);
    let ascending = true;
    let nullsFirst: boolean | null = null;
    for (const mod of parts.slice(1)) {
      if (mod === "asc") ascending = true;
      else if (mod === "desc") ascending = false;
      else if (mod === "nullsfirst") nullsFirst = true;
      else if (mod === "nullslast") nullsFirst = false;
      else throw new HttpError(400, `invalid order modifier: ${mod}`);
    }
    return { column, ascending, nullsFirst };
  });
}

export function parseIntParam(raw: string | null, name: string): number | null {
  if (raw === null) return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new HttpError(400, `invalid ${name}: ${raw}`);
  return n;
}

export interface PreferOptions {
  returning: Returning;
  count: "exact" | null;
  upsert: boolean;
}

/** Parse the Prefer header (return=, count=, resolution=). */
export function parsePrefer(header: string | null, method: string): PreferOptions {
  // Default: GET returns rows; writes return minimal unless asked.
  const isRead = method === "GET" || method === "HEAD";
  const opts: PreferOptions = {
    returning: isRead ? "representation" : "minimal",
    count: null,
    upsert: false,
  };
  if (!header) return opts;

  for (const directive of header.split(",")) {
    const [k, v] = directive.trim().split("=");
    if (k === "return" && (v === "representation" || v === "minimal")) opts.returning = v;
    else if (k === "count" && v === "exact") opts.count = "exact";
    else if (k === "resolution" && v === "merge-duplicates") opts.upsert = true;
  }
  return opts;
}

/** supabase-js `.single()`/`.maybeSingle()` sends this Accept header. */
export function wantsSingleObject(accept: string | null): boolean {
  return accept?.includes("application/vnd.pgrst.object+json") ?? false;
}

export interface RangeRequest {
  offset: number;
  limit: number | null;
}

/** Parse a `Range: 0-9` header (rows unit) into offset/limit. */
export function parseRange(range: string | null): RangeRequest | null {
  if (!range) return null;
  const m = /^(\d+)-(\d*)$/.exec(range.trim());
  if (!m) return null;
  const start = Number(m[1]);
  const end = m[2] === "" ? null : Number(m[2]);
  return { offset: start, limit: end === null ? null : end - start + 1 };
}
