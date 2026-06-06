// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// The standalone Row-Level Security engine. A sibling of rest/ (not nested in
// it) because the realtime DO will reuse it per subscriber in M4.
//
// Semantics mirror Postgres RLS:
//   • service_role bypasses RLS entirely.
//   • A table not marked rls_enabled is open.
//   • Permissive policies combine with OR. With RLS on and no matching policy
//     for the command/role, the operation is denied (deny-by-default).
//   • USING gates which rows are visible/affected (SELECT/UPDATE/DELETE).
//   • WITH CHECK gates the rows a write produces (INSERT/UPDATE); when a policy
//     omits CHECK, its USING expression is reused as the check (as in Postgres).

import type { Sql } from "../rest/compiler/dialect";
import type { AppContext, Env } from "../shared/types";
import { PolicyExpr, type EvalCtx } from "./expr";
import { isRlsEnabled, loadPolicies, type Policy } from "./policy-store";

export type Command = "SELECT" | "INSERT" | "UPDATE" | "DELETE";

export interface RlsDecision {
  using: Sql[];
  checkRow: (row: Record<string, unknown>) => boolean;
  /** True when RLS is actually enforced for this table (not open/bypassed). */
  enforced: boolean;
}

const OPEN: RlsDecision = { using: [], checkRow: () => true, enforced: false };
const DENY_SQL: Sql = { sql: "0", params: [] };

function roleMatches(roles: string[], role: string): boolean {
  return roles.includes(role) || roles.includes("public") || roles.includes("*");
}

function appliesTo(p: Policy, command: Command, role: string): boolean {
  return (p.command === command || p.command === "ALL") && roleMatches(p.roles, role);
}

/** OR a set of policy expressions into one SQL predicate; empty ⇒ deny. */
function combineUsing(exprs: string[], evalCtx: EvalCtx): Sql {
  if (exprs.length === 0) return DENY_SQL;
  const parts: string[] = [];
  const params: unknown[] = [];
  for (const src of exprs) {
    const compiled = PolicyExpr.compile(src).toSql(evalCtx);
    parts.push(`(${compiled.sql})`);
    params.push(...compiled.params);
  }
  return { sql: parts.join(" OR "), params };
}

/** OR a set of CHECK expressions into a JS row validator; empty ⇒ reject. */
function combineCheck(exprs: string[], evalCtx: EvalCtx): (row: Record<string, unknown>) => boolean {
  if (exprs.length === 0) return () => false;
  const compiled = exprs.map((s) => PolicyExpr.compile(s));
  return (row) => compiled.some((e) => e.eval(row, evalCtx));
}

export async function rlsFor(
  ctx: AppContext,
  table: string,
  command: Command,
): Promise<RlsDecision> {
  if (ctx.role === "service_role") return OPEN;
  if (!(await isRlsEnabled(ctx.env, table))) return OPEN;

  const policies = (await loadPolicies(ctx.env, table)).filter((p) =>
    appliesTo(p, command, ctx.role),
  );
  const evalCtx: EvalCtx = { userId: ctx.userId, role: ctx.role };

  if (command === "INSERT") {
    // INSERT has no row filter — only WITH CHECK on the produced rows.
    const checks = policies.map((p) => p.check ?? p.using).filter((e): e is string => !!e);
    return { using: [], checkRow: combineCheck(checks, evalCtx), enforced: true };
  }

  if (command === "DELETE") {
    const usings = policies.map((p) => p.using).filter((e): e is string => !!e);
    return { using: [combineUsing(usings, evalCtx)], checkRow: () => true, enforced: true };
  }

  if (command === "UPDATE") {
    const usings = policies.map((p) => p.using).filter((e): e is string => !!e);
    const checks = policies.map((p) => p.check ?? p.using).filter((e): e is string => !!e);
    return { using: [combineUsing(usings, evalCtx)], checkRow: combineCheck(checks, evalCtx), enforced: true };
  }

  // SELECT
  const usings = policies.map((p) => p.using).filter((e): e is string => !!e);
  return { using: [combineUsing(usings, evalCtx)], checkRow: () => true, enforced: true };
}
