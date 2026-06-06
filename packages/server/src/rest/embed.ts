// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Resolve PostgREST embedded resources (FK joins) by introspecting the schema,
// fetching related rows in one query per embed, and stitching them onto base
// rows. RLS is applied to the embedded table too. Then project to requested cols.

import { rlsFor } from "../rls/engine";
import { query } from "../shared/db";
import { getForeignKeys } from "../shared/introspect";
import type { AppContext } from "../shared/types";
import { HttpError } from "../gateway/errors";
import { compilePredicates, quoteIdent, type Sql } from "./compiler/dialect";
import type { EmbeddedResource, QueryAST } from "./types";

type Row = Record<string, unknown>;

interface Relationship {
  kind: "many-to-one" | "one-to-many";
  localKey: string; // column on the base row to match
  foreignKey: string; // column on the target row to match
}

async function relationship(
  env: AppContext["env"],
  base: string,
  target: string,
): Promise<Relationship> {
  // base.fk -> target  (each base row has one target): many-to-one
  for (const fk of await getForeignKeys(env, base)) {
    if (fk.refTable === target) {
      return { kind: "many-to-one", localKey: fk.column, foreignKey: fk.refColumn };
    }
  }
  // target.fk -> base  (each base row has many targets): one-to-many
  for (const fk of await getForeignKeys(env, target)) {
    if (fk.refTable === base) {
      return { kind: "one-to-many", localKey: fk.refColumn, foreignKey: fk.column };
    }
  }
  throw new HttpError(
    400,
    `could not find a relationship between '${base}' and '${target}'`,
    "postgrest",
    "PGRST200",
  );
}

function projectColumns(rows: Row[], embed: EmbeddedResource): Row[] {
  if (embed.select.length === 1 && embed.select[0]!.column === "*") return rows;
  return rows.map((r) => {
    const out: Row = {};
    for (const c of embed.select) {
      out[c.alias ?? c.column] = r[c.column];
    }
    return out;
  });
}

async function resolveOne(
  ctx: AppContext,
  baseTable: string,
  baseRows: Row[],
  embed: EmbeddedResource,
): Promise<void> {
  const rel = await relationship(ctx.env, baseTable, embed.table);
  const keyVals = [...new Set(baseRows.map((r) => r[rel.localKey]).filter((v) => v != null))];

  if (keyVals.length === 0) {
    for (const r of baseRows) r[embed.alias] = rel.kind === "one-to-many" ? [] : null;
    return;
  }

  // Fetch related rows (with the target table's RLS applied), filtered to the keys.
  const rls = await rlsFor(ctx, embed.table, "SELECT");
  const inList: Sql = {
    sql: `${quoteIdent(rel.foreignKey)} IN (${keyVals.map(() => "?").join(",")})`,
    params: keyVals,
  };
  const where = compilePredicates({ kind: "and", children: [] }, [inList, ...rls.using]);
  const related = await query<Row>(
    ctx.env,
    `SELECT * FROM ${quoteIdent(embed.table)} WHERE ${where.sql}`,
    where.params,
  );
  const projected = projectColumns(related, embed);

  // Index projected rows by their (unprojected) foreign key for stitching.
  const byKey = new Map<string, Row[]>();
  related.forEach((raw, i) => {
    const k = String(raw[rel.foreignKey]);
    const arr = byKey.get(k) ?? [];
    arr.push(projected[i]!);
    byKey.set(k, arr);
  });

  for (const r of baseRows) {
    const matches = byKey.get(String(r[rel.localKey])) ?? [];
    r[embed.alias] = rel.kind === "one-to-many" ? matches : (matches[0] ?? null);
  }
}

/** Project rows down to the requested select columns (+ any embed aliases),
 *  matching PostgREST. Used by both the read path and mutation responses. */
export function projectRows(ast: QueryAST, rows: Row[]): Row[] {
  const wantsAll = ast.select.length === 1 && ast.select[0]!.column === "*";
  if (wantsAll && ast.embeds.length === 0) return rows;

  const embedAliases = new Set(ast.embeds.map((e) => e.alias));
  return rows.map((r) => {
    const out: Row = {};
    if (wantsAll) {
      for (const [k, v] of Object.entries(r)) out[k] = v;
    } else {
      for (const c of ast.select) out[c.alias ?? c.column] = r[c.column];
    }
    for (const alias of embedAliases) if (alias in r) out[alias] = r[alias];
    return out;
  });
}

/** Attach embedded resources to base rows, then project base columns. */
export async function resolveEmbeds(ctx: AppContext, ast: QueryAST, baseRows: Row[]): Promise<Row[]> {
  for (const embed of ast.embeds) {
    await resolveOne(ctx, ast.table, baseRows, embed);
  }
  return projectRows(ast, baseRows);
}
