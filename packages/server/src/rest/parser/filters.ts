// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Parse PostgREST filter query params, e.g. ?age=gt.18&status=in.(a,b)&name=like.*x*

import { HttpError } from "../../gateway/errors";
import type { Filter, FilterOp } from "../types";

const OPS = new Set<FilterOp>([
  "eq", "neq", "gt", "gte", "lt", "lte", "like", "ilike", "in", "is",
]);

// Query keys that are modifiers, not filters.
const RESERVED = new Set([
  "select", "order", "limit", "offset", "on_conflict", "columns", "and", "or",
]);

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

function assertColumn(name: string): string {
  if (!IDENT.test(name)) throw new HttpError(400, `invalid column name: ${name}`);
  return name;
}

/** Coerce a bare token to a JS value SQLite can compare sensibly. */
function coerceScalar(raw: string): unknown {
  if (raw === "null") return null;
  if (raw === "true") return 1;
  if (raw === "false") return 0;
  // Strip PostgREST's optional double quotes around a value.
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) return raw.slice(1, -1);
  return raw;
}

/** Split on commas that are NOT inside double quotes (PostgREST quotes values
 *  containing commas/parens, e.g. in.("a,b",c)). */
function splitQuoted(s: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === '"') { inQ = !inQ; cur += c; }
    else if (c === "," && !inQ) { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

/** Parse `in.(a,b,c)` payload into an array of coerced values. */
function parseInList(body: string): unknown[] {
  const inner = body.startsWith("(") && body.endsWith(")") ? body.slice(1, -1) : body;
  if (inner.trim() === "") return [];
  return splitQuoted(inner).map((s) => coerceScalar(s.trim()));
}

/** Parse a single `column=op.value` pair into a Filter, or null if reserved. */
export function parseFilter(key: string, rawValue: string): Filter | null {
  if (RESERVED.has(key)) return null;
  const column = assertColumn(key);

  let rest = rawValue;
  let negate = false;
  if (rest.startsWith("not.")) {
    negate = true;
    rest = rest.slice(4);
  }

  const dot = rest.indexOf(".");
  if (dot === -1) throw new HttpError(400, `malformed filter for "${key}": ${rawValue}`);
  const opStr = rest.slice(0, dot);
  const body = rest.slice(dot + 1);
  if (!OPS.has(opStr as FilterOp)) {
    throw new HttpError(400, `unsupported operator "${opStr}" (MVP supports: ${[...OPS].join(", ")})`);
  }
  const op = opStr as FilterOp;

  let value: unknown;
  if (op === "in") value = parseInList(body);
  else if (op === "is") value = body === "null" ? null : coerceScalar(body);
  else value = coerceScalar(body);

  return { column, op, value, negate };
}
