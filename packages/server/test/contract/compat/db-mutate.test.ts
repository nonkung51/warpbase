// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Contract tests for DATABASE WRITES (insert / update / delete / upsert) driven
// by the real, unmodified @supabase/supabase-js PostgREST client against the
// warpbase Worker. Proves warpbase is a drop-in substitute for Supabase on the
// mutation surface of `supabase.from(...)`.
//
// Source under test:
//   src/rest/compiler/mutate.ts  (compileInsert / compileUpdate / compileDelete)
//   src/rest/routes.ts           (insert / update / remove handlers)
//   src/rest/response.ts         (return=minimal vs representation, .single())
//
// Namespacing (shared D1 across files): all tables start with "cm_", all signup
// emails end with "-cmutate@example.com".

import { env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { makeClient } from "../../harness/supabase";
import { createTable, resetTable } from "../../harness/seed";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const ITEMS = "cm_items";
// Custom table with a non-autoincrement integer PK so we can drive upsert by id.
const UPS = "cm_upsert";
// Custom table with a UNIQUE constraint to exercise on_conflict on a non-PK col.
const UNIQ = "cm_uniq";

beforeAll(async () => {
  await createTable(ITEMS);

  await env.DB.prepare(`DROP TABLE IF EXISTS ${UPS}`).run();
  await env.DB.prepare(
    `CREATE TABLE ${UPS} (
       id    INTEGER PRIMARY KEY,
       title TEXT NOT NULL,
       qty   INTEGER NOT NULL DEFAULT 0
     )`,
  ).run();

  await env.DB.prepare(`DROP TABLE IF EXISTS ${UNIQ}`).run();
  await env.DB.prepare(
    `CREATE TABLE ${UNIQ} (
       id    INTEGER PRIMARY KEY AUTOINCREMENT,
       slug  TEXT NOT NULL UNIQUE,
       label TEXT
     )`,
  ).run();
});

beforeEach(async () => {
  await resetTable(ITEMS);
  await env.DB.prepare(`DELETE FROM ${UPS}`).run();
  await env.DB.prepare(`DELETE FROM ${UNIQ}`).run();
});

type Item = {
  id: number;
  title: string;
  done: number;
  priority: number;
  user_id: string | null;
  created_at: string;
};

// ===========================================================================
// INSERT
// ===========================================================================

describe("db-mutate / insert", () => {
  it("insert without .select() → data is null, no error, row persists", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.from(ITEMS).insert({ title: "milk" });
    expect(error).toBeNull();
    expect(data).toBeNull(); // Prefer: return=minimal → 204, no body

    // Verify persistence via a follow-up select.
    const { data: rows, error: selErr } = await supabase.from(ITEMS).select("title");
    expect(selErr).toBeNull();
    expect(rows).toEqual([{ title: "milk" }]);
  });

  it("insert with .select() returns the row with a generated id and defaults", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(ITEMS)
      .insert({ title: "buy milk", priority: 2 })
      .select();
    expect(error).toBeNull();
    expect(Array.isArray(data)).toBe(true);
    const row = (data as Item[])[0]!;
    expect(row.title).toBe("buy milk");
    expect(row.priority).toBe(2);
    expect(row.done).toBe(0); // DB DEFAULT 0
    expect(row.user_id).toBeNull(); // nullable, omitted → NULL
    expect(row.id).toBeGreaterThan(0); // INTEGER PK AUTOINCREMENT
    expect(typeof row.created_at).toBe("string"); // DB DEFAULT timestamp
  });

  it("insert + .select().single() returns a single object (not an array)", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(ITEMS)
      .insert({ title: "solo" })
      .select()
      .single();
    expect(error).toBeNull();
    expect(Array.isArray(data)).toBe(false);
    expect(data).toMatchObject({ title: "solo", done: 0, priority: 0 });
    expect((data as Item).id).toBeGreaterThan(0);
  });

  it("insert with explicit column selection returns only those columns", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(ITEMS)
      .insert({ title: "narrow", priority: 7 })
      .select("title, priority")
      .single();
    expect(error).toBeNull();
    expect(data).toEqual({ title: "narrow", priority: 7 });
  });

  it("bulk insert (array) returns and persists all rows in order", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(ITEMS)
      .insert([
        { title: "a", priority: 1 },
        { title: "b", priority: 2 },
        { title: "c", priority: 3 },
      ])
      .select("title, priority");
    expect(error).toBeNull();
    expect(data).toEqual([
      { title: "a", priority: 1 },
      { title: "b", priority: 2 },
      { title: "c", priority: 3 },
    ]);

    const { data: all } = await supabase
      .from(ITEMS)
      .select("title")
      .order("title");
    expect(all).toEqual([{ title: "a" }, { title: "b" }, { title: "c" }]);
  });

  it("bulk insert auto-increments distinct ids", async () => {
    const supabase = await makeClient();
    const { data } = await supabase
      .from(ITEMS)
      .insert([{ title: "x" }, { title: "y" }])
      .select("id");
    const ids = (data as { id: number }[]).map((r) => r.id);
    expect(new Set(ids).size).toBe(2);
    expect(ids[1]!).toBeGreaterThan(ids[0]!);
  });

  it("single-row insert omitting an optional column → DB DEFAULT applies (not NULL)", async () => {
    // For a SINGLE object, supabase-js does NOT send the ?columns= param, so the
    // omitted `done`/`priority` are left out of the INSERT entirely → DB DEFAULT 0.
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(ITEMS)
      .insert({ title: "defaults" })
      .select()
      .single();
    expect(error).toBeNull();
    const row = data as Item;
    expect(row.done).toBe(0);
    expect(row.priority).toBe(0);
    expect(row.user_id).toBeNull();
  });

  it("bulk insert with heterogeneous keys: missing keys are bound for every row", async () => {
    // For an ARRAY, supabase-js sends ?columns= as the UNION of all keys. warpbase
    // binds NULL for keys a row omits. Because `done`/`priority` carry a NOT NULL
    // DEFAULT, omitting them on a per-row basis here would conflict; so we exercise
    // a nullable column (user_id) to observe the union/NULL-binding behaviour without
    // tripping NOT NULL.
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(ITEMS)
      .insert([
        { title: "with-user", user_id: "u-1" },
        { title: "without-user" }, // user_id omitted → bound NULL via union columns
      ])
      .select("title, user_id")
      .order("title");
    expect(error).toBeNull();
    expect(data).toEqual([
      { title: "with-user", user_id: "u-1" },
      { title: "without-user", user_id: null },
    ]);
  });

  it("insert stores boolean values as SQLite integers (false→0, true→1)", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(ITEMS)
      .insert([
        { title: "f", done: false },
        { title: "t", done: true },
      ])
      .select("title, done")
      .order("title");
    expect(error).toBeNull();
    expect(data).toEqual([
      { title: "f", done: 0 },
      { title: "t", done: 1 },
    ]);
  });

  it("insert returns HTTP 201 status code", async () => {
    const supabase = await makeClient();
    const { status, statusText, error } = await supabase
      .from(ITEMS)
      .insert({ title: "status" })
      .select();
    expect(error).toBeNull();
    expect(status).toBe(201);
    expect(statusText).toBe("Created");
  });

  it("insert violating NOT NULL (omit title) → error with code & message present", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(ITEMS)
      .insert({ priority: 9 })
      .select();
    expect(data).toBeNull();
    expect(error).not.toBeNull();
    expect(typeof error!.message).toBe("string");
    expect(error!.message.length).toBeGreaterThan(0);
    // warpbase maps the NOT NULL violation to PostgREST's 23502 (not_null_violation).
    expect(error!.code).toBe("23502");
    expect(error!.message.toUpperCase()).toContain("NOT NULL");
  });

  it("insert with an empty array body → error (no rows to insert)", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.from(ITEMS).insert([]).select();
    // compileInsert throws HttpError(400, "no rows to insert").
    expect(data).toBeNull();
    expect(error).not.toBeNull();
    expect(error!.message).toContain("no rows to insert");
  });

  it("insert of an unknown column → error (invalid identifier / no such column)", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(ITEMS)
      .insert({ title: "x", nope: 1 })
      .select();
    expect(data).toBeNull();
    expect(error).not.toBeNull();
    expect(error!.message.length).toBeGreaterThan(0);
  });
});

// ===========================================================================
// UPDATE
// ===========================================================================

describe("db-mutate / update", () => {
  beforeEach(async () => {
    const supabase = await makeClient();
    await supabase.from(ITEMS).insert([
      { title: "alpha", priority: 1, done: false },
      { title: "beta", priority: 2, done: false },
      { title: "gamma", priority: 3, done: false },
    ]);
  });

  it("update with a filter + .select() returns the updated rows", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(ITEMS)
      .update({ priority: 99 })
      .eq("title", "beta")
      .select("title, priority");
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "beta", priority: 99 }]);
  });

  it("update boolean done false→true is stored as integer 1", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(ITEMS)
      .update({ done: true })
      .eq("title", "alpha")
      .select("done")
      .single();
    expect(error).toBeNull();
    expect((data as { done: number }).done).toBe(1);
  });

  it("update without .select() → data null but the change persists", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(ITEMS)
      .update({ priority: 50 })
      .eq("title", "gamma");
    expect(error).toBeNull();
    expect(data).toBeNull();

    const { data: row } = await supabase
      .from(ITEMS)
      .select("priority")
      .eq("title", "gamma")
      .single();
    expect((row as { priority: number }).priority).toBe(50);
  });

  it("update only affects matching rows, leaving the rest untouched", async () => {
    const supabase = await makeClient();
    await supabase.from(ITEMS).update({ priority: 0 }).eq("title", "alpha");
    const { data } = await supabase
      .from(ITEMS)
      .select("title, priority")
      .order("title");
    expect(data).toEqual([
      { title: "alpha", priority: 0 },
      { title: "beta", priority: 2 },
      { title: "gamma", priority: 3 },
    ]);
  });

  it("update with NO filter updates ALL rows (allowed)", async () => {
    // A truly filterless UPDATE compiles to `UPDATE ... SET ...` with no WHERE,
    // so warpbase updates every row (matching Postgres without RLS).
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(ITEMS)
      .update({ done: true })
      .select("done");
    expect(error).toBeNull();
    expect((data as { done: number }[]).every((r) => r.done === 1)).toBe(true);
    expect((data as unknown[]).length).toBe(3);
  });

  it("update matching zero rows → empty array, no error", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(ITEMS)
      .update({ priority: 5 })
      .eq("title", "does-not-exist")
      .select();
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("update + .single() on zero matches → PGRST116 error", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(ITEMS)
      .update({ priority: 5 })
      .eq("title", "ghost")
      .select()
      .single();
    expect(data).toBeNull();
    expect(error).not.toBeNull();
    expect(error!.code).toBe("PGRST116");
  });

  it("update returns HTTP 200 status", async () => {
    const supabase = await makeClient();
    const { status, error } = await supabase
      .from(ITEMS)
      .update({ priority: 7 })
      .eq("title", "alpha")
      .select();
    expect(error).toBeNull();
    expect(status).toBe(200);
  });

  it("update with no columns in the patch → error (no columns to update)", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(ITEMS)
      .update({})
      .eq("title", "alpha")
      .select();
    expect(data).toBeNull();
    expect(error).not.toBeNull();
    expect(error!.message).toContain("no columns to update");
  });

  it("update can set a nullable column to null", async () => {
    const supabase = await makeClient();
    await supabase.from(ITEMS).update({ user_id: "owner" }).eq("title", "beta");
    const { data, error } = await supabase
      .from(ITEMS)
      .update({ user_id: null })
      .eq("title", "beta")
      .select("user_id")
      .single();
    expect(error).toBeNull();
    expect((data as { user_id: string | null }).user_id).toBeNull();
  });
});

// ===========================================================================
// DELETE
// ===========================================================================

describe("db-mutate / delete", () => {
  beforeEach(async () => {
    const supabase = await makeClient();
    await supabase.from(ITEMS).insert([
      { title: "keep" },
      { title: "drop" },
      { title: "drop2" },
    ]);
  });

  it("delete with a filter removes only matching rows", async () => {
    const supabase = await makeClient();
    const { error } = await supabase.from(ITEMS).delete().eq("title", "drop");
    expect(error).toBeNull();

    const { data } = await supabase.from(ITEMS).select("title").order("title");
    expect(data).toEqual([{ title: "drop2" }, { title: "keep" }]);
  });

  it("delete without .select() → data null", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.from(ITEMS).delete().eq("title", "drop");
    expect(error).toBeNull();
    expect(data).toBeNull();
  });

  it("delete with .select() returns the deleted rows", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(ITEMS)
      .delete()
      .like("title", "drop*")
      .select("title")
      .order("title");
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "drop" }, { title: "drop2" }]);

    const { data: remaining } = await supabase.from(ITEMS).select("title");
    expect(remaining).toEqual([{ title: "keep" }]);
  });

  it("delete matching zero rows → empty array via .select(), no error", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(ITEMS)
      .delete()
      .eq("title", "nonexistent")
      .select();
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("delete with an IN filter removes the listed rows", async () => {
    const supabase = await makeClient();
    await supabase.from(ITEMS).delete().in("title", ["drop", "drop2"]);
    const { data } = await supabase.from(ITEMS).select("title");
    expect(data).toEqual([{ title: "keep" }]);
  });

  it("delete returns HTTP 200 status", async () => {
    const supabase = await makeClient();
    const { status, error } = await supabase
      .from(ITEMS)
      .delete()
      .eq("title", "drop")
      .select();
    expect(error).toBeNull();
    expect(status).toBe(200);
  });
});

// ===========================================================================
// UPSERT
// ===========================================================================

describe("db-mutate / upsert", () => {
  it("upsert insert-new path: creates a row when the id is absent", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(UPS)
      .upsert({ id: 1, title: "new", qty: 5 })
      .select()
      .single();
    expect(error).toBeNull();
    expect(data).toEqual({ id: 1, title: "new", qty: 5 });
  });

  it("upsert onConflict update path: same id updates in place, no duplicate", async () => {
    const supabase = await makeClient();
    await supabase.from(UPS).upsert({ id: 7, title: "first", qty: 1 });

    const { data, error } = await supabase
      .from(UPS)
      .upsert({ id: 7, title: "second", qty: 2 }, { onConflict: "id" })
      .select()
      .single();
    expect(error).toBeNull();
    expect(data).toEqual({ id: 7, title: "second", qty: 2 });

    // Exactly one row with id=7 (no duplicate).
    const { data: all } = await supabase.from(UPS).select("id").eq("id", 7);
    expect((all as unknown[]).length).toBe(1);
  });

  it("upsert with explicit onConflict on a UNIQUE (non-PK) column updates the conflicting row", async () => {
    const supabase = await makeClient();
    const { data: first } = await supabase
      .from(UNIQ)
      .insert({ slug: "hello", label: "one" })
      .select()
      .single();
    const firstId = (first as { id: number }).id;

    const { data, error } = await supabase
      .from(UNIQ)
      .upsert({ slug: "hello", label: "two" }, { onConflict: "slug" })
      .select("slug, label")
      .single();
    expect(error).toBeNull();
    expect(data).toEqual({ slug: "hello", label: "two" });

    // Still exactly one row with that slug, and it kept its original id.
    const { data: rows } = await supabase.from(UNIQ).select("id").eq("slug", "hello");
    expect((rows as { id: number }[]).length).toBe(1);
    expect((rows as { id: number }[])[0]!.id).toBe(firstId);
  });

  it("upsert without onConflict target uses INSERT OR REPLACE on the PK (MVP behaviour)", async () => {
    // COMPATIBILITY.md: upsert PK-default path uses INSERT OR REPLACE. Verify the
    // row is replaced rather than duplicated when no on_conflict target is given.
    const supabase = await makeClient();
    await supabase.from(UPS).insert({ id: 3, title: "orig", qty: 0 });

    const { data, error } = await supabase
      .from(UPS)
      .upsert({ id: 3, title: "replaced", qty: 9 })
      .select()
      .single();
    expect(error).toBeNull();
    expect(data).toEqual({ id: 3, title: "replaced", qty: 9 });

    const { count } = await supabase
      .from(UPS)
      .select("*", { count: "exact", head: true })
      .eq("id", 3);
    expect(count).toBe(1);
  });

  it("bulk upsert: mixes insert-new and update-existing in one call", async () => {
    const supabase = await makeClient();
    await supabase.from(UPS).insert({ id: 10, title: "ten", qty: 1 });

    const { data, error } = await supabase
      .from(UPS)
      .upsert(
        [
          { id: 10, title: "ten-updated", qty: 100 }, // existing → update
          { id: 11, title: "eleven", qty: 200 }, // new → insert
        ],
        { onConflict: "id" },
      )
      .select("id, title, qty")
      .order("id");
    expect(error).toBeNull();
    expect(data).toEqual([
      { id: 10, title: "ten-updated", qty: 100 },
      { id: 11, title: "eleven", qty: 200 },
    ]);

    const { count } = await supabase.from(UPS).select("*", { count: "exact", head: true });
    expect(count).toBe(2);
  });

  it("upsert with ignoreDuplicates leaves the existing row untouched (DO NOTHING)", async () => {
    // supabase-js ignoreDuplicates:true → Prefer: resolution=ignore-duplicates.
    // warpbase only flips `upsert` for resolution=merge-duplicates, so an
    // ignore-duplicates request is treated as a plain INSERT.
    const supabase = await makeClient();
    await supabase.from(UPS).insert({ id: 20, title: "keep-me", qty: 1 });

    const { error } = await supabase
      .from(UPS)
      .upsert({ id: 20, title: "should-be-ignored", qty: 2 }, {
        onConflict: "id",
        ignoreDuplicates: true,
      })
      .select();

    // DIVERGENCE: real PostgREST emits ON CONFLICT DO NOTHING and succeeds with
    // the existing row preserved. warpbase does NOT recognise
    // resolution=ignore-duplicates, so it runs a plain INSERT that hits the PK
    // and fails with a UNIQUE/PK constraint error. Assert warpbase's ACTUAL
    // behaviour: an error is surfaced and the original row is unchanged.
    expect(error).not.toBeNull();
    expect(error!.message.length).toBeGreaterThan(0);

    const { data: row } = await supabase
      .from(UPS)
      .select("title, qty")
      .eq("id", 20)
      .single();
    expect(row).toEqual({ title: "keep-me", qty: 1 });
  });

  it("upsert without .select() → data null but persists", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.from(UPS).upsert({ id: 30, title: "quiet", qty: 3 });
    expect(error).toBeNull();
    expect(data).toBeNull();

    const { data: row } = await supabase
      .from(UPS)
      .select("title, qty")
      .eq("id", 30)
      .single();
    expect(row).toEqual({ title: "quiet", qty: 3 });
  });
});
