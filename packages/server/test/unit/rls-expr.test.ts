// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Pure-function unit tests for the RLS policy expression compiler. Verifies the
// SQL path and the JS-eval path agree — the property that keeps WHERE injection
// and WITH CHECK enforcement from drifting.

import { describe, expect, it } from "vitest";
import { PolicyExpr } from "../../src/rls/expr";

const ctx = { userId: "user-1", role: "authenticated" };

describe("PolicyExpr — SQL emission", () => {
  it("binds auth.uid() as a parameter", () => {
    const { sql, params } = PolicyExpr.compile("user_id = auth.uid()").toSql(ctx);
    expect(sql).toBe('"user_id" = ?');
    expect(params).toEqual(["user-1"]);
  });

  it("compiles AND/OR with parentheses and role checks", () => {
    const { sql, params } = PolicyExpr.compile(
      "user_id = auth.uid() or auth.role() = 'admin'",
    ).toSql(ctx);
    expect(sql).toBe('("user_id" = ? OR ? = ?)');
    expect(params).toEqual(["user-1", "authenticated", "admin"]);
  });

  it("maps `= null` to IS NULL", () => {
    const { sql } = PolicyExpr.compile("deleted_at = null").toSql(ctx);
    expect(sql).toBe('"deleted_at" IS NULL');
  });
});

describe("PolicyExpr — JS evaluation", () => {
  it("accepts a row the owner owns and rejects others", () => {
    const e = PolicyExpr.compile("user_id = auth.uid()");
    expect(e.eval({ user_id: "user-1" }, ctx)).toBe(true);
    expect(e.eval({ user_id: "user-2" }, ctx)).toBe(false);
  });

  it("evaluates a bare `true` check as allow-all", () => {
    expect(PolicyExpr.compile("true").eval({ anything: 1 }, ctx)).toBe(true);
  });

  it("handles numeric comparisons", () => {
    const e = PolicyExpr.compile("priority >= 2");
    expect(e.eval({ priority: 3 }, ctx)).toBe(true);
    expect(e.eval({ priority: 1 }, ctx)).toBe(false);
  });

  it("evaluates every comparison operator", () => {
    const cases: Array<[string, Record<string, unknown>, boolean]> = [
      ["n = 5", { n: 5 }, true],
      ["n = 5", { n: 6 }, false],
      ["n != 5", { n: 6 }, true],
      ["n <> 5", { n: 5 }, false],
      ["n < 5", { n: 4 }, true],
      ["n < 5", { n: 5 }, false],
      ["n <= 5", { n: 5 }, true],
      ["n > 5", { n: 6 }, true],
      ["n > 5", { n: 5 }, false],
      ["n >= 5", { n: 4 }, false],
    ];
    for (const [src, row, want] of cases) {
      expect(PolicyExpr.compile(src).eval(row, ctx)).toBe(want);
    }
  });

  it("compares string literals", () => {
    const e = PolicyExpr.compile("status = 'open'");
    expect(e.eval({ status: "open" }, ctx)).toBe(true);
    expect(e.eval({ status: "closed" }, ctx)).toBe(false);
  });

  it("evaluates auth.role() against a literal", () => {
    const e = PolicyExpr.compile("auth.role() = 'authenticated'");
    expect(e.eval({}, ctx)).toBe(true);
    expect(e.eval({}, { userId: null, role: "anon" })).toBe(false);
  });

  it("evaluates AND / OR with correct short-circuit semantics", () => {
    const and = PolicyExpr.compile("a = 1 and b = 2");
    expect(and.eval({ a: 1, b: 2 }, ctx)).toBe(true);
    expect(and.eval({ a: 1, b: 9 }, ctx)).toBe(false);
    const or = PolicyExpr.compile("a = 1 or b = 2");
    expect(or.eval({ a: 9, b: 2 }, ctx)).toBe(true);
    expect(or.eval({ a: 9, b: 9 }, ctx)).toBe(false);
  });

  it("honors parenthesized grouping", () => {
    const e = PolicyExpr.compile("(a = 1 or a = 2) and b = 3");
    expect(e.eval({ a: 2, b: 3 }, ctx)).toBe(true);
    expect(e.eval({ a: 2, b: 4 }, ctx)).toBe(false);
  });

  it("treats null / false / 0 / '0' / '' as falsy in a truthiness test", () => {
    const e = PolicyExpr.compile("flag");
    for (const v of [null, false, 0, "0", ""]) {
      expect(e.eval({ flag: v }, ctx)).toBe(false);
    }
    for (const v of [true, 1, "1", "yes"]) {
      expect(e.eval({ flag: v }, ctx)).toBe(true);
    }
  });

  it("evaluates IS NULL / IS NOT NULL", () => {
    expect(PolicyExpr.compile("deleted_at = null").eval({ deleted_at: null }, ctx)).toBe(true);
    expect(PolicyExpr.compile("deleted_at = null").eval({ deleted_at: "x" }, ctx)).toBe(false);
    expect(PolicyExpr.compile("deleted_at != null").eval({ deleted_at: "x" }, ctx)).toBe(true);
  });

  it("rejects malformed policies", () => {
    expect(() => PolicyExpr.compile("a = ")).toThrow();
    expect(() => PolicyExpr.compile("a = 'unterminated")).toThrow();
    expect(() => PolicyExpr.compile("a @ b")).toThrow();
  });
});
