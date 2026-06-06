// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors

import { HttpError } from "../../gateway/errors";
import type { QueryAST } from "../types";
import { bindValue, compilePredicates, quoteIdent, type Sql } from "./dialect";

type Row = Record<string, unknown>;

function unionColumns(rows: Row[]): string[] {
  const seen = new Set<string>();
  const cols: string[] = [];
  for (const row of rows) {
    for (const k of Object.keys(row)) {
      if (!seen.has(k)) { seen.add(k); cols.push(k); }
    }
  }
  return cols;
}

/** INSERT (with optional upsert). Always RETURNING * so the route can honour
 *  return=representation and so M3 can validate rows against check policies. */
export function compileInsert(ast: QueryAST, rows: Row[]): Sql {
  if (rows.length === 0) throw new HttpError(400, "no rows to insert");
  // postgrest-js declares the column set on bulk inserts via ?columns=...; honour
  // it so rows with missing keys bind NULL consistently. Otherwise infer from rows.
  const cols = ast.columns ?? unionColumns(rows);
  if (cols.length === 0) throw new HttpError(400, "rows have no columns");

  const colSql = cols.map(quoteIdent).join(", ");
  const tuple = `(${cols.map(() => "?").join(", ")})`;
  const valuesSql = rows.map(() => tuple).join(", ");
  const params = rows.flatMap((r) => cols.map((c) => bindValue(r[c])));
  const table = quoteIdent(ast.table);

  let head = `INSERT INTO ${table}`;
  let conflict = "";
  if (ast.upsert) {
    if (ast.onConflict && ast.onConflict.length > 0) {
      const target = ast.onConflict.map(quoteIdent).join(", ");
      const updates = cols
        .filter((c) => !ast.onConflict!.includes(c))
        .map((c) => `${quoteIdent(c)} = excluded.${quoteIdent(c)}`);
      conflict = updates.length
        ? ` ON CONFLICT (${target}) DO UPDATE SET ${updates.join(", ")}`
        : ` ON CONFLICT (${target}) DO NOTHING`;
    } else {
      // No explicit conflict target → replace-on-conflict (MVP behaviour).
      head = `INSERT OR REPLACE INTO ${table}`;
    }
  }

  return { sql: `${head} (${colSql}) VALUES ${valuesSql}${conflict} RETURNING *`, params };
}

export function compileUpdate(ast: QueryAST, patch: Row, rls: Sql[] = []): Sql {
  const cols = Object.keys(patch);
  if (cols.length === 0) throw new HttpError(400, "no columns to update");

  const setSql = cols.map((c) => `${quoteIdent(c)} = ?`).join(", ");
  const params: unknown[] = cols.map((c) => bindValue(patch[c]));

  let sql = `UPDATE ${quoteIdent(ast.table)} SET ${setSql}`;
  const where = compilePredicates(ast.where, rls);
  if (where.sql) { sql += ` WHERE ${where.sql}`; params.push(...where.params); }
  return { sql: `${sql} RETURNING *`, params };
}

export function compileDelete(ast: QueryAST, rls: Sql[] = []): Sql {
  let sql = `DELETE FROM ${quoteIdent(ast.table)}`;
  const where = compilePredicates(ast.where, rls);
  const params: unknown[] = [];
  if (where.sql) { sql += ` WHERE ${where.sql}`; params.push(...where.params); }
  return { sql: `${sql} RETURNING *`, params };
}
