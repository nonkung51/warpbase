// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Pure-function unit tests for the SQLite compiler — no emulator needed.

import { describe, expect, it } from "vitest";
import { compileSelect } from "../../src/rest/compiler/select";
import { compileInsert } from "../../src/rest/compiler/mutate";
import type { Filter, FilterNode, QueryAST } from "../../src/rest/types";

const andOf = (filters: Filter[]): FilterNode => ({
  kind: "and",
  children: filters.map((filter) => ({ kind: "leaf", filter })),
});

function ast(partial: Partial<QueryAST> & { filters?: Filter[] }): QueryAST {
  const { filters, ...rest } = partial;
  return {
    table: "todos",
    select: [{ column: "*" }],
    where: andOf(filters ?? []),
    embeds: [],
    order: [],
    limit: null,
    offset: null,
    returning: "representation",
    count: null,
    singular: false,
    onConflict: null,
    upsert: false,
    columns: null,
    ...rest,
  };
}

describe("compileSelect", () => {
  it("builds a filtered, ordered, limited query with bound params", () => {
    const { sql, params } = compileSelect(
      ast({
        select: [{ column: "title" }, { column: "priority" }],
        filters: [{ column: "priority", op: "gte", value: "2", negate: false }],
        order: [{ column: "priority", ascending: false, nullsFirst: null }],
        limit: 10,
      }),
    );
    expect(sql).toBe(
      'SELECT "title", "priority" FROM "todos" WHERE "priority" >= ? ORDER BY "priority" DESC LIMIT ?',
    );
    expect(params).toEqual(["2", 10]);
  });

  it("ANDs RLS predicates into the WHERE clause", () => {
    const { sql, params } = compileSelect(ast({}), [{ sql: '"user_id" = ?', params: ["u1"] }]);
    expect(sql).toBe('SELECT * FROM "todos" WHERE ("user_id" = ?)');
    expect(params).toEqual(["u1"]);
  });

  it("renders an IN filter with one placeholder per element", () => {
    const { sql, params } = compileSelect(
      ast({ filters: [{ column: "priority", op: "in", value: ["1", "3"], negate: false }] }),
    );
    expect(sql).toContain('"priority" IN (?,?)');
    expect(params).toEqual(["1", "3"]);
  });
});

describe("compileInsert", () => {
  it("builds a multi-row insert honouring an explicit column set", () => {
    const { sql, params } = compileInsert(ast({ columns: ["title", "priority"] }), [
      { title: "a", priority: 1 },
      { title: "b" },
    ]);
    expect(sql).toBe(
      'INSERT INTO "todos" ("title", "priority") VALUES (?, ?), (?, ?) RETURNING *',
    );
    // Missing priority on the second row binds NULL.
    expect(params).toEqual(["a", 1, "b", null]);
  });

  it("emits ON CONFLICT for an upsert with a target", () => {
    const { sql } = compileInsert(ast({ upsert: true, onConflict: ["id"] }), [{ id: 1, title: "x" }]);
    expect(sql).toContain('ON CONFLICT ("id") DO UPDATE SET "title" = excluded."title"');
  });
});
