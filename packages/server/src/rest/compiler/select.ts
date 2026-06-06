// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors

import type { QueryAST } from "../types";
import { compilePredicates, quoteIdent, type Sql } from "./dialect";

function selectList(ast: QueryAST): string {
  // With embeds we need every base column (incl. FK/PK) to resolve joins; the
  // route projects down to the requested columns afterwards.
  if (ast.embeds.length > 0) return "*";
  if (ast.select.length === 1 && ast.select[0]!.column === "*") return "*";
  return ast.select
    .map((c) => {
      if (c.column === "*") return "*";
      const col = quoteIdent(c.column);
      return c.alias ? `${col} AS ${quoteIdent(c.alias)}` : col;
    })
    .join(", ");
}

function orderBy(ast: QueryAST): string {
  if (ast.order.length === 0) return "";
  const terms = ast.order.map((o) => {
    let t = `${quoteIdent(o.column)} ${o.ascending ? "ASC" : "DESC"}`;
    if (o.nullsFirst !== null) t += o.nullsFirst ? " NULLS FIRST" : " NULLS LAST";
    return t;
  });
  return ` ORDER BY ${terms.join(", ")}`;
}

/** SELECT ... FROM table [WHERE ...] [ORDER BY ...] [LIMIT/OFFSET]. */
export function compileSelect(ast: QueryAST, rls: Sql[] = []): Sql {
  const where = compilePredicates(ast.where, rls);
  const params: unknown[] = [];
  let sql = `SELECT ${selectList(ast)} FROM ${quoteIdent(ast.table)}`;
  if (where.sql) {
    sql += ` WHERE ${where.sql}`;
    params.push(...where.params);
  }
  sql += orderBy(ast);

  if (ast.limit !== null) {
    sql += ` LIMIT ?`;
    params.push(ast.limit);
    if (ast.offset !== null) { sql += ` OFFSET ?`; params.push(ast.offset); }
  } else if (ast.offset !== null) {
    sql += ` LIMIT -1 OFFSET ?`;
    params.push(ast.offset);
  }
  return { sql, params };
}

/** SELECT COUNT(*) over the same predicates (for Prefer: count=exact). */
export function compileCount(ast: QueryAST, rls: Sql[] = []): Sql {
  const where = compilePredicates(ast.where, rls);
  let sql = `SELECT COUNT(*) AS count FROM ${quoteIdent(ast.table)}`;
  const params: unknown[] = [];
  if (where.sql) { sql += ` WHERE ${where.sql}`; params.push(...where.params); }
  return { sql, params };
}
