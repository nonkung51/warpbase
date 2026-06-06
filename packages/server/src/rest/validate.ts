// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Validate that a request references a real table and real columns BEFORE
// compiling SQL. This is essential on SQLite: a double-quoted identifier that
// doesn't match a column is silently treated as a STRING LITERAL, so an unknown
// column would otherwise return wrong data instead of erroring. PostgREST
// returns 404 (undefined table) / 400 (undefined column); we match that.

import { HttpError } from "../gateway/errors";
import { getColumns } from "../shared/introspect";
import type { AppContext } from "../shared/types";
import type { FilterNode, QueryAST } from "./types";

function columnsInTree(node: FilterNode, out: Set<string>): void {
  if (node.kind === "leaf") {
    out.add(node.filter.column);
    return;
  }
  for (const child of node.children) columnsInTree(child, out);
}

/** Every column an AST references on the BASE table (excludes embeds). */
function referencedColumns(ast: QueryAST): Set<string> {
  const cols = new Set<string>();
  for (const c of ast.select) if (c.column !== "*") cols.add(c.column);
  columnsInTree(ast.where, cols);
  for (const o of ast.order) cols.add(o.column);
  return cols;
}

/**
 * Throw if the table doesn't exist (404 PGRST205) or any referenced column is
 * unknown (400 42703). `writeColumns` are extra columns from an insert/update body.
 */
export async function validateTable(
  ctx: AppContext,
  ast: QueryAST,
  writeColumns: string[] = [],
): Promise<void> {
  const columns = await getColumns(ctx.env, ast.table);
  if (columns.length === 0) {
    throw new HttpError(
      404,
      `relation "public.${ast.table}" does not exist`,
      "postgrest",
      "PGRST205",
    );
  }
  const known = new Set(columns);
  const referenced = referencedColumns(ast);
  for (const c of writeColumns) referenced.add(c);
  if (ast.onConflict) for (const c of ast.onConflict) referenced.add(c);

  for (const c of referenced) {
    if (c !== "*" && !known.has(c)) {
      throw new HttpError(400, `column "${c}" does not exist`, "postgrest", "42703");
    }
  }
}
