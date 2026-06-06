// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// SQLite dialect helpers: identifier quoting, value binding coercion, and the
// WHERE builder shared by select/update/delete. Values are ALWAYS bound as
// parameters; identifiers are validated then quoted (they can't be bound).

import { HttpError } from "../../gateway/errors";
import type { Filter, FilterNode } from "../types";

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface Sql {
  sql: string;
  params: unknown[];
}

export function quoteIdent(name: string): string {
  if (!IDENT.test(name)) throw new HttpError(400, `invalid identifier: ${name}`);
  return `"${name}"`;
}

/** Coerce a JS value into something D1 can bind. */
export function bindValue(v: unknown): unknown {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "object") return JSON.stringify(v); // json columns
  return v;
}

/** PostgREST LIKE patterns use `*` as the wildcard; SQLite uses `%`. */
function likePattern(v: unknown): string {
  return String(v).replace(/\*/g, "%");
}

function compileOne(f: Filter): Sql {
  const col = quoteIdent(f.column);
  let clause: string;
  let params: unknown[] = [];

  switch (f.op) {
    case "eq":
      if (f.value === null) clause = `${col} IS NULL`;
      else { clause = `${col} = ?`; params = [bindValue(f.value)]; }
      break;
    case "neq":
      if (f.value === null) clause = `${col} IS NOT NULL`;
      else { clause = `${col} <> ?`; params = [bindValue(f.value)]; }
      break;
    case "gt": clause = `${col} > ?`; params = [bindValue(f.value)]; break;
    case "gte": clause = `${col} >= ?`; params = [bindValue(f.value)]; break;
    case "lt": clause = `${col} < ?`; params = [bindValue(f.value)]; break;
    case "lte": clause = `${col} <= ?`; params = [bindValue(f.value)]; break;
    case "like":
    case "ilike":
      // SQLite's LIKE is case-insensitive for ASCII, so both map to LIKE in the MVP.
      clause = `${col} LIKE ?`;
      params = [likePattern(f.value)];
      break;
    case "in": {
      const arr = Array.isArray(f.value) ? f.value : [];
      if (arr.length === 0) { clause = `${col} IN (NULL)`; break; }
      clause = `${col} IN (${arr.map(() => "?").join(",")})`;
      params = arr.map(bindValue);
      break;
    }
    case "is":
      if (f.value === null) clause = `${col} IS NULL`;
      else { clause = `${col} = ?`; params = [bindValue(f.value)]; }
      break;
    default:
      throw new HttpError(400, `unsupported operator`);
  }

  if (f.negate) clause = `NOT (${clause})`;
  return { sql: clause, params };
}

/** Compile a node to a SQL fragment. Nested and/or groups are parenthesized;
 *  leaves are not. Returns "" for an empty group. */
function compileExpr(node: FilterNode, params: unknown[]): string {
  if (node.kind === "leaf") {
    const c = compileOne(node.filter);
    params.push(...c.params);
    return c.sql;
  }
  const sub = node.children.map((c) => compileExpr(c, params)).filter((s) => s.length > 0);
  if (sub.length === 0) return "";
  return `(${sub.join(node.kind === "and" ? " AND " : " OR ")})`;
}

/**
 * Build a boolean expression (no WHERE keyword) from the filter tree, optionally
 * ANDed with extra predicates (the RLS rewriter from M3). Top-level conditions
 * are joined with AND without an outer paren; nested groups are parenthesized.
 */
export function compilePredicates(where: FilterNode, extra: Sql[] = []): Sql {
  const parts: string[] = [];
  const params: unknown[] = [];
  // `where` is the root AND — emit each child as a top-level conjunct.
  const children = where.kind === "leaf" ? [where] : where.children;
  for (const child of children) {
    const s = compileExpr(child, params);
    if (s) parts.push(s);
  }
  for (const e of extra) {
    if (!e.sql) continue;
    parts.push(`(${e.sql})`);
    params.push(...e.params);
  }
  return { sql: parts.join(" AND "), params };
}
