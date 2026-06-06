// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Unit tests for the pure type-generation logic (SQLite affinity → TS types,
// system-table filtering, and the Row/Insert/Update shape rendering).

import { describe, expect, it } from "vitest";
import {
  isUserTable,
  sqliteToTs,
  tableType,
  type ColumnInfo,
} from "../src/commands/gentypes";

describe("sqliteToTs — SQLite affinity → TypeScript", () => {
  it("maps integer affinities to number", () => {
    for (const t of ["INTEGER", "INT", "BIGINT", "int8"]) {
      expect(sqliteToTs(t)).toBe("number");
    }
  });

  it("maps text affinities to string", () => {
    for (const t of ["TEXT", "VARCHAR(255)", "CLOB", "char(10)"]) {
      expect(sqliteToTs(t)).toBe("string");
    }
  });

  it("maps real/numeric affinities to number", () => {
    for (const t of ["REAL", "FLOAT", "DOUBLE", "NUMERIC", "DECIMAL(10,2)"]) {
      expect(sqliteToTs(t)).toBe("number");
    }
  });

  it("maps BOOLEAN to boolean and BLOB to string", () => {
    expect(sqliteToTs("BOOLEAN")).toBe("boolean");
    expect(sqliteToTs("BLOB")).toBe("string");
  });

  it("falls back to string for unknown affinity", () => {
    expect(sqliteToTs("")).toBe("string");
    expect(sqliteToTs("JSON")).toBe("string");
  });
});

describe("isUserTable — system-table filtering", () => {
  it("rejects warpbase + sqlite system prefixes", () => {
    for (const n of ["sqlite_sequence", "_cf_KV", "d1_migrations", "auth_users", "rls_policies"]) {
      expect(isUserTable(n)).toBe(false);
    }
  });

  it("accepts ordinary app tables", () => {
    for (const n of ["todos", "posts", "profiles"]) {
      expect(isUserTable(n)).toBe(true);
    }
  });
});

describe("tableType — Row/Insert/Update shapes", () => {
  const cols: ColumnInfo[] = [
    { name: "id", type: "INTEGER", notnull: 1, dflt_value: null, pk: 1 },
    { name: "title", type: "TEXT", notnull: 1, dflt_value: null, pk: 0 },
    { name: "done", type: "BOOLEAN", notnull: 0, dflt_value: "0", pk: 0 },
  ];
  const out = tableType("todos", cols);

  it("renders required, optional, and nullable columns correctly", () => {
    // Row: every column present, non-null types except nullable ones.
    expect(out).toContain("id: number");
    expect(out).toContain("title: string");
    expect(out).toContain("done: boolean | null");
    // Insert: pk + defaulted/nullable become optional.
    expect(out).toContain("id?: number");
    expect(out).toContain("done?: boolean | null");
    // Update: everything optional.
    expect(out).toContain("title?: string");
  });

  it("wraps the table in Row/Insert/Update blocks", () => {
    expect(out).toContain("todos: {");
    expect(out).toContain("Row: {");
    expect(out).toContain("Insert: {");
    expect(out).toContain("Update: {");
  });
});
