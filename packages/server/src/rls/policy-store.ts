// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors

import { query, queryOne } from "../shared/db";
import type { Env } from "../shared/types";

export interface Policy {
  command: string; // ALL | SELECT | INSERT | UPDATE | DELETE
  roles: string[];
  using: string | null;
  check: string | null;
}

interface PolicyRow {
  command: string;
  roles: string;
  using_expr: string | null;
  check_expr: string | null;
}

/** Is RLS turned on for this table? Tables absent from rls_tables are open. */
export async function isRlsEnabled(env: Env, table: string): Promise<boolean> {
  const row = await queryOne<{ rls_enabled: number }>(
    env,
    "SELECT rls_enabled FROM rls_tables WHERE table_name = ?",
    [table],
  );
  return row?.rls_enabled === 1;
}

export async function loadPolicies(env: Env, table: string): Promise<Policy[]> {
  const rows = await query<PolicyRow>(
    env,
    "SELECT command, roles, using_expr, check_expr FROM rls_policies WHERE table_name = ?",
    [table],
  );
  return rows.map((r) => ({
    command: r.command,
    roles: parseRoles(r.roles),
    using: r.using_expr,
    check: r.check_expr,
  }));
}

function parseRoles(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : ["authenticated"];
  } catch {
    return ["authenticated"];
  }
}
