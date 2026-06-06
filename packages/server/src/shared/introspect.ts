// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Schema introspection over D1/SQLite. The FK graph drives PostgREST embedded
// resources. Results are cached per isolate since the schema rarely changes
// within a request lifetime.

import { query } from "./db";
import type { Env } from "./types";

export interface ForeignKey {
  /** Column on this table. */
  column: string;
  /** Table it references. */
  refTable: string;
  /** Column it references on the referenced table. */
  refColumn: string;
}

const fkCache = new Map<string, ForeignKey[]>();
const colCache = new Map<string, string[]>();

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Column names of a table (empty array if the table does not exist). */
export async function getColumns(env: Env, table: string): Promise<string[]> {
  if (!IDENT.test(table)) return [];
  const cached = colCache.get(table);
  if (cached) return cached;
  const rows = await query<{ name: string }>(env, `PRAGMA table_info(${table})`);
  const cols = rows.map((r) => r.name);
  if (cols.length > 0) colCache.set(table, cols);
  return cols;
}

export async function getForeignKeys(env: Env, table: string): Promise<ForeignKey[]> {
  if (!IDENT.test(table)) return [];
  const cached = fkCache.get(table);
  if (cached) return cached;
  const rows = await query<{ table: string; from: string; to: string }>(
    env,
    `PRAGMA foreign_key_list(${table})`,
  );
  const fks = rows.map((r) => ({ column: r.from, refTable: r.table, refColumn: r.to }));
  fkCache.set(table, fks);
  return fks;
}

