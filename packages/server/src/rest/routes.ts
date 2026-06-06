// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// PostgREST-compatible data API under /rest/v1. Orchestrates: parse → resolve
// RLS → compile → run on D1 → format. RLS predicates are injected by rls/engine.

import { HttpError } from "../gateway/errors";
import { execute, query, queryOne } from "../shared/db";
import type { AppContext } from "../shared/types";
import { rlsFor } from "../rls/engine";
import { quoteIdent } from "./compiler/dialect";
import { compileDelete, compileInsert, compileUpdate } from "./compiler/mutate";
import { compileCount, compileSelect } from "./compiler/select";
import { projectRows, resolveEmbeds } from "./embed";
import { handleRpc } from "./rpc";
import { parseRequest } from "./parser";
import { respond } from "./response";
import { validateTable } from "./validate";
import type { QueryAST } from "./types";

type Row = Record<string, unknown>;

export async function handleRest(ctx: AppContext, path: string): Promise<Response> {
  // RPC (/rest/v1/rpc/{fn}) is unsupported on SQLite — handleRpc 404s with PGRST202.
  if (path.startsWith("/rpc/")) return handleRpc(ctx, path.slice("/rpc/".length));

  const ast = parseRequest(ctx);
  try {
    switch (ctx.req.method) {
      case "GET":
      case "HEAD":
        return await read(ctx, ast);
      case "POST":
        return await insert(ctx, ast);
      case "PATCH":
        return await update(ctx, ast);
      case "DELETE":
        return await remove(ctx, ast);
      default:
        throw new HttpError(405, `method ${ctx.req.method} not allowed`);
    }
  } catch (err) {
    throw mapDbError(err);
  }
}

/** Translate raw SQLite/D1 constraint errors into PostgREST-shaped HTTP errors. */
function mapDbError(err: unknown): unknown {
  if (err instanceof HttpError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  if (/no such table/i.test(msg)) return new HttpError(404, msg, "postgrest", "PGRST205");
  if (/no such column/i.test(msg)) return new HttpError(400, msg, "postgrest", "42703");
  if (/NOT NULL constraint failed/i.test(msg)) return new HttpError(400, msg, "postgrest", "23502");
  if (/UNIQUE constraint failed/i.test(msg)) return new HttpError(409, msg, "postgrest", "23505");
  if (/FOREIGN KEY constraint failed/i.test(msg)) return new HttpError(409, msg, "postgrest", "23503");
  if (/CHECK constraint failed/i.test(msg)) return new HttpError(400, msg, "postgrest", "23514");
  return err;
}

async function read(ctx: AppContext, ast: QueryAST): Promise<Response> {
  await validateTable(ctx, ast);
  const rls = await rlsFor(ctx, ast.table, "SELECT");
  const { sql, params } = compileSelect(ast, rls.using);
  let rows = await query<Row>(ctx.env, sql, params);

  if (ast.embeds.length > 0) rows = await resolveEmbeds(ctx, ast, rows);

  let total: number | null = null;
  if (ast.count === "exact") {
    const c = compileCount(ast, rls.using);
    const row = await queryOne<{ count: number }>(ctx.env, c.sql, c.params);
    total = Number(row?.count ?? 0);
  }
  return respond(ctx, ast, rows, { status: 200, total });
}

async function readJson(ctx: AppContext): Promise<unknown> {
  try {
    return await ctx.req.json();
  } catch {
    throw new HttpError(400, "invalid JSON body");
  }
}

async function insert(ctx: AppContext, ast: QueryAST): Promise<Response> {
  const body = await readJson(ctx);
  const rows = (Array.isArray(body) ? body : [body]) as Row[];
  const writeCols = ast.columns ?? [...new Set(rows.flatMap((r) => Object.keys(r)))];
  await validateTable(ctx, ast, writeCols);
  const rls = await rlsFor(ctx, ast.table, "INSERT");

  const { sql, params } = compileInsert(ast, rows);
  const inserted = await query<Row>(ctx.env, sql, params);

  // Enforce WITH CHECK: every produced row must satisfy the policy, else the
  // whole statement is rejected (compensating delete keeps it all-or-nothing).
  if (inserted.some((r) => !rls.checkRow(r))) {
    await compensate(ctx, ast.table, inserted);
    throw new HttpError(403, "new row violates row-level security policy", "postgrest", "42501");
  }
  return respond(ctx, ast, await projected(ctx, ast, inserted), { status: 201 });
}

async function update(ctx: AppContext, ast: QueryAST): Promise<Response> {
  const patch = (await readJson(ctx)) as Row;
  if (Array.isArray(patch) || typeof patch !== "object" || patch === null) {
    throw new HttpError(400, "update body must be a JSON object");
  }
  await validateTable(ctx, ast, Object.keys(patch));
  const rls = await rlsFor(ctx, ast.table, "UPDATE");

  // Atomic WITH CHECK: validate the rows the update WOULD produce BEFORE mutating,
  // so a violating update never corrupts data (Postgres aborts the statement).
  if (rls.enforced) {
    const probe = { ...ast, select: [{ column: "*" }], embeds: [], order: [], limit: null, offset: null };
    const sel = compileSelect(probe, rls.using);
    const candidates = await query<Row>(ctx.env, sel.sql, sel.params);
    for (const row of candidates) {
      if (!rls.checkRow({ ...row, ...patch })) {
        throw new HttpError(403, "new row violates row-level security policy", "postgrest", "42501");
      }
    }
  }

  const { sql, params } = compileUpdate(ast, patch, rls.using);
  const updated = await query<Row>(ctx.env, sql, params);
  return respond(ctx, ast, await projected(ctx, ast, updated), { status: 200 });
}

async function remove(ctx: AppContext, ast: QueryAST): Promise<Response> {
  await validateTable(ctx, ast);
  const rls = await rlsFor(ctx, ast.table, "DELETE");
  const { sql, params } = compileDelete(ast, rls.using);
  const deleted = await query<Row>(ctx.env, sql, params);
  return respond(ctx, ast, await projected(ctx, ast, deleted), { status: 200 });
}

/** Project mutation RETURNING rows to the requested select (+ resolve embeds). */
function projected(ctx: AppContext, ast: QueryAST, rows: Row[]): Promise<Row[]> | Row[] {
  if (ast.returning === "minimal") return rows;
  return ast.embeds.length ? resolveEmbeds(ctx, ast, rows) : projectRows(ast, rows);
}

/** Remove just-inserted rows that violated a check policy (best-effort rollback). */
async function compensate(ctx: AppContext, table: string, rows: Row[]): Promise<void> {
  const ids = rows.map((r) => r.id).filter((v) => v !== undefined && v !== null);
  if (ids.length === 0) return;
  const placeholders = ids.map(() => "?").join(", ");
  await execute(ctx.env, `DELETE FROM ${quoteIdent(table)} WHERE "id" IN (${placeholders})`, ids);
}
