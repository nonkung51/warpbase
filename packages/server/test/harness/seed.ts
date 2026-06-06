// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Test fixtures: create user tables and RLS policies directly via the D1 binding
// (the part of the system supabase-js can't set up itself).

import { env } from "cloudflare:test";

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Create a simple user table. Each test file uses its own name so they stay
 *  independent now that isolated storage is off. */
export async function createTable(name: string): Promise<void> {
  if (!IDENT.test(name)) throw new Error(`bad table name: ${name}`);
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS ${name} (
       id         INTEGER PRIMARY KEY AUTOINCREMENT,
       title      TEXT NOT NULL,
       done       INTEGER NOT NULL DEFAULT 0,
       priority   INTEGER DEFAULT 0,
       user_id    TEXT,
       created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
     )`,
  ).run();
}

export async function resetTable(name: string): Promise<void> {
  if (!IDENT.test(name)) throw new Error(`bad table name: ${name}`);
  await env.DB.prepare(`DELETE FROM ${name}`).run();
}

/** Enable RLS on a table and add a policy (used by M3 tests). */
export async function enableRls(table: string): Promise<void> {
  await env.DB
    .prepare(`INSERT OR REPLACE INTO rls_tables (table_name, rls_enabled) VALUES (?, 1)`)
    .bind(table)
    .run();
}

export async function addPolicy(p: {
  table: string;
  name: string;
  command?: string;
  roles?: string[];
  using?: string;
  check?: string;
}): Promise<void> {
  await env.DB
    .prepare(
      `INSERT OR REPLACE INTO rls_policies (table_name, name, command, roles, using_expr, check_expr)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      p.table,
      p.name,
      p.command ?? "ALL",
      JSON.stringify(p.roles ?? ["authenticated"]),
      p.using ?? null,
      p.check ?? null,
    )
    .run();
}
