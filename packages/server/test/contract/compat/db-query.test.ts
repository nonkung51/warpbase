// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// supabase-js DATABASE READ compatibility contract (area: query).
// Drives the real, unmodified @supabase/supabase-js client against the warpbase
// Worker (Miniflare). Every test proves drop-in compatibility for supabase.from(t)
// .select(...) — filters, ordering, pagination, projection, single/maybeSingle,
// count, empty results, and error shapes.
//
// HARD CONSTRAINTS honoured here:
//  - All tables are prefixed "cq_" (shared D1 across files).
//  - We own and reset only our tables in beforeAll/beforeEach.
//  - No RLS is enabled on our tables (no auth needed).

import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PostgrestError } from "@supabase/supabase-js";
import { makeClient } from "../../harness/supabase";
import { createTable, resetTable } from "../../harness/seed";

const TABLE = "cq_items";

// A deterministic fixture row set used by most read tests. `created_at` is left
// to the column default; we never assert on it except where noted.
interface SeedRow {
  title: string;
  done?: boolean;
  priority?: number | null;
  user_id?: string | null;
}

/** Insert a batch through the real client (exercises the write path too). */
async function seed(rows: SeedRow[]): Promise<void> {
  const supabase = await makeClient();
  const { error } = await supabase.from(TABLE).insert(rows as unknown as Record<string, unknown>[]);
  if (error) throw new Error(`seed failed: ${error.message}`);
}

beforeAll(async () => {
  await createTable(TABLE);
});

beforeEach(async () => {
  await resetTable(TABLE);
});

// ---------------------------------------------------------------------------
// Filters: eq, neq, gt, gte, lt, lte, like, ilike, in, is null, not-negation
// ---------------------------------------------------------------------------
describe("compat/query — filters", () => {
  beforeEach(async () => {
    await seed([
      { title: "alpha", priority: 1, user_id: "u1" },
      { title: "beta", priority: 2, user_id: "u2" },
      { title: "gamma", priority: 3, user_id: null },
      { title: "Alpha-Cap", priority: 5, user_id: "u1" },
    ]);
  });

  it("eq matches exactly one value", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.from(TABLE).select("title").eq("priority", 2);
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "beta" }]);
  });

  it("eq on a text column", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.from(TABLE).select("priority").eq("title", "gamma");
    expect(error).toBeNull();
    expect(data).toEqual([{ priority: 3 }]);
  });

  it("neq excludes the matching value", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("priority")
      .neq("priority", 2)
      .order("priority");
    expect(error).toBeNull();
    expect(data).toEqual([{ priority: 1 }, { priority: 3 }, { priority: 5 }]);
  });

  it("gt is strictly greater-than", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("priority")
      .gt("priority", 2)
      .order("priority");
    expect(error).toBeNull();
    expect(data).toEqual([{ priority: 3 }, { priority: 5 }]);
  });

  it("gte includes the boundary", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("priority")
      .gte("priority", 2)
      .order("priority");
    expect(error).toBeNull();
    expect(data).toEqual([{ priority: 2 }, { priority: 3 }, { priority: 5 }]);
  });

  it("lt is strictly less-than", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("priority")
      .lt("priority", 2)
      .order("priority");
    expect(error).toBeNull();
    expect(data).toEqual([{ priority: 1 }]);
  });

  it("lte includes the boundary", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("priority")
      .lte("priority", 2)
      .order("priority");
    expect(error).toBeNull();
    expect(data).toEqual([{ priority: 1 }, { priority: 2 }]);
  });

  it("like with a leading % wildcard", async () => {
    const supabase = await makeClient();
    // supabase-js translates the JS `%` into PostgREST's `*` wildcard on the wire.
    const { data, error } = await supabase
      .from(TABLE)
      .select("title")
      .like("title", "%lpha")
      .order("title");
    expect(error).toBeNull();
    // NOTE: warpbase maps both like and ilike to SQLite LIKE, which is
    // case-insensitive for ASCII — so "Alpha-Cap" does NOT match "%lpha"
    // (suffix), only "alpha" does. Case-insensitivity is asserted separately.
    expect(data).toEqual([{ title: "alpha" }]);
  });

  it("like is case-insensitive on warpbase (SQLite LIKE) — DIVERGENCE from Postgres", async () => {
    const supabase = await makeClient();
    // In real Postgres/PostgREST, `like` is case-SENSITIVE so "ALPHA%" would
    // match nothing here. warpbase's SQLite LIKE is case-insensitive, so the
    // lowercase "alpha" row matches. We assert warpbase's ACTUAL behavior.
    const { data, error } = await supabase
      .from(TABLE)
      .select("title")
      .like("title", "ALPHA%")
      .order("title");
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "Alpha-Cap" }, { title: "alpha" }]);
  });

  it("ilike is case-insensitive with % wildcards", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("title")
      .ilike("title", "%alpha%")
      .order("title");
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "Alpha-Cap" }, { title: "alpha" }]);
  });

  it("ilike with an exact (no-wildcard) pattern", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.from(TABLE).select("title").ilike("title", "GAMMA");
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "gamma" }]);
  });

  it("in([...]) matches any of the listed numbers", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("priority")
      .in("priority", [1, 3])
      .order("priority");
    expect(error).toBeNull();
    expect(data).toEqual([{ priority: 1 }, { priority: 3 }]);
  });

  it("in([...]) of strings", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("title")
      .in("title", ["alpha", "gamma"])
      .order("title");
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "alpha" }, { title: "gamma" }]);
  });

  it("in([]) (empty list) returns no rows", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.from(TABLE).select("title").in("priority", []);
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("is null matches rows with NULL user_id", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.from(TABLE).select("title").is("user_id", null);
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "gamma" }]);
  });

  it("not('user_id','is',null) negates an IS NULL", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("title")
      .not("user_id", "is", null)
      .order("title");
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "Alpha-Cap" }, { title: "alpha" }, { title: "beta" }]);
  });

  it("not('priority','eq',val) negates an equality", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("priority")
      .not("priority", "eq", 2)
      .order("priority");
    expect(error).toBeNull();
    // NOTE: SQLite's `NOT (col = ?)` excludes NULLs too; all our rows have a
    // non-null priority here so every non-2 row is returned.
    expect(data).toEqual([{ priority: 1 }, { priority: 3 }, { priority: 5 }]);
  });

  it("not('priority','in',[...]) negates an IN list", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("priority")
      .not("priority", "in", "(1,2)")
      .order("priority");
    expect(error).toBeNull();
    expect(data).toEqual([{ priority: 3 }, { priority: 5 }]);
  });

  it("chained filters AND together", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("title")
      .gte("priority", 2)
      .eq("user_id", "u1");
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "Alpha-Cap" }]);
  });

  it("a filter that matches nothing yields [] (not null)", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.from(TABLE).select("title").eq("priority", 999);
    expect(error).toBeNull();
    expect(data).toEqual([]);
    expect(data).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Booleans: stored as 1/0 in SQLite; filtered with JS booleans
// ---------------------------------------------------------------------------
describe("compat/query — boolean column (done stored as 1/0)", () => {
  beforeEach(async () => {
    await seed([
      { title: "done-1", done: true, priority: 1 },
      { title: "done-2", done: true, priority: 2 },
      { title: "open-1", done: false, priority: 3 },
    ]);
  });

  it(".eq('done', true) returns the truthy rows; values come back as 1", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("title, done")
      .eq("done", true)
      .order("title");
    expect(error).toBeNull();
    // DIVERGENCE: SQLite has no native boolean; warpbase stores/returns 1/0,
    // whereas Supabase/Postgres returns JS booleans true/false.
    expect(data).toEqual([
      { title: "done-1", done: 1 },
      { title: "done-2", done: 1 },
    ]);
  });

  it(".eq('done', false) returns the falsy rows", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.from(TABLE).select("title, done").eq("done", false);
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "open-1", done: 0 }]);
  });

  it(".is('done', true) filters on the boolean too", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("title")
      // supabase-js .is() accepts boolean | null; on a boolean column it
      // behaves like .eq(). warpbase coerces "true" → 1 in the parser.
      .is("done", true)
      .order("title");
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "done-1" }, { title: "done-2" }]);
  });

  it("count of done=true rows reflects the boolean filter", async () => {
    const supabase = await makeClient();
    const { count, error } = await supabase
      .from(TABLE)
      .select("*", { count: "exact", head: true })
      .eq("done", true);
    expect(error).toBeNull();
    expect(count).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Ordering: asc/desc, multiple .order(), nullsFirst
// ---------------------------------------------------------------------------
describe("compat/query — ordering", () => {
  it("orders ascending by default", async () => {
    await seed([
      { title: "c", priority: 3 },
      { title: "a", priority: 1 },
      { title: "b", priority: 2 },
    ]);
    const supabase = await makeClient();
    const { data, error } = await supabase.from(TABLE).select("priority").order("priority");
    expect(error).toBeNull();
    expect(data).toEqual([{ priority: 1 }, { priority: 2 }, { priority: 3 }]);
  });

  it("orders descending when ascending:false", async () => {
    await seed([
      { title: "a", priority: 1 },
      { title: "b", priority: 2 },
      { title: "c", priority: 3 },
    ]);
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("priority")
      .order("priority", { ascending: false });
    expect(error).toBeNull();
    expect(data).toEqual([{ priority: 3 }, { priority: 2 }, { priority: 1 }]);
  });

  it("applies multiple .order() calls in order (primary then tie-break)", async () => {
    await seed([
      { title: "b", priority: 1 },
      { title: "a", priority: 1 },
      { title: "c", priority: 2 },
    ]);
    const supabase = await makeClient();
    // Sort by priority ASC, then title ASC within the same priority.
    const { data, error } = await supabase
      .from(TABLE)
      .select("title, priority")
      .order("priority", { ascending: true })
      .order("title", { ascending: true });
    expect(error).toBeNull();
    expect(data).toEqual([
      { title: "a", priority: 1 },
      { title: "b", priority: 1 },
      { title: "c", priority: 2 },
    ]);
  });

  it("nullsFirst:true puts NULL priority rows first", async () => {
    await seed([
      { title: "p2", priority: 2 },
      { title: "pnull", priority: null },
      { title: "p1", priority: 1 },
    ]);
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("title, priority")
      .order("priority", { ascending: true, nullsFirst: true });
    expect(error).toBeNull();
    expect(data).toEqual([
      { title: "pnull", priority: null },
      { title: "p1", priority: 1 },
      { title: "p2", priority: 2 },
    ]);
  });

  it("nullsFirst:false puts NULL priority rows last", async () => {
    await seed([
      { title: "p2", priority: 2 },
      { title: "pnull", priority: null },
      { title: "p1", priority: 1 },
    ]);
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("title, priority")
      .order("priority", { ascending: true, nullsFirst: false });
    expect(error).toBeNull();
    expect(data).toEqual([
      { title: "p1", priority: 1 },
      { title: "p2", priority: 2 },
      { title: "pnull", priority: null },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Pagination: limit, range (Range header), offset behaviour
// ---------------------------------------------------------------------------
describe("compat/query — pagination", () => {
  beforeEach(async () => {
    await seed([
      { title: "t1", priority: 1 },
      { title: "t2", priority: 2 },
      { title: "t3", priority: 3 },
      { title: "t4", priority: 4 },
      { title: "t5", priority: 5 },
    ]);
  });

  it(".limit(n) caps the number of rows", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("priority")
      .order("priority")
      .limit(2);
    expect(error).toBeNull();
    expect(data).toEqual([{ priority: 1 }, { priority: 2 }]);
  });

  it(".limit(0) returns no rows", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.from(TABLE).select("priority").order("priority").limit(0);
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it(".range(from,to) returns the inclusive slice", async () => {
    const supabase = await makeClient();
    // range(1,3) → rows at indices 1,2,3 → 3 rows.
    const { data, error } = await supabase
      .from(TABLE)
      .select("priority")
      .order("priority")
      .range(1, 3);
    expect(error).toBeNull();
    expect(data).toEqual([{ priority: 2 }, { priority: 3 }, { priority: 4 }]);
  });

  it(".range(0,0) returns exactly one row (inclusive both ends)", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("priority")
      .order("priority")
      .range(0, 0);
    expect(error).toBeNull();
    expect(data).toEqual([{ priority: 1 }]);
  });

  it(".range past the end returns the remaining rows (clamped)", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("priority")
      .order("priority")
      .range(3, 100);
    expect(error).toBeNull();
    expect(data).toEqual([{ priority: 4 }, { priority: 5 }]);
  });

  it(".range with count='exact' reports the full total in Content-Range", async () => {
    const supabase = await makeClient();
    const { data, count, error } = await supabase
      .from(TABLE)
      .select("priority", { count: "exact" })
      .order("priority")
      .range(0, 1);
    expect(error).toBeNull();
    expect(data).toEqual([{ priority: 1 }, { priority: 2 }]);
    // The slice is 2 rows, but the count reflects the whole (unpaginated) set.
    expect(count).toBe(5);
  });
});

// ---------------------------------------------------------------------------
// Projection: specific columns and aliases (alias:col)
// ---------------------------------------------------------------------------
describe("compat/query — column projection & aliases", () => {
  beforeEach(async () => {
    await seed([{ title: "only", priority: 7, user_id: "owner" }]);
  });

  it("selects a single named column", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.from(TABLE).select("title").single();
    expect(error).toBeNull();
    expect(data).toEqual({ title: "only" });
  });

  it("selects multiple named columns", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.from(TABLE).select("title, priority").single();
    expect(error).toBeNull();
    expect(data).toEqual({ title: "only", priority: 7 });
  });

  it("select('*') returns the full row shape", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.from(TABLE).select("*").single();
    expect(error).toBeNull();
    const row = data as Record<string, unknown>;
    expect(row).toMatchObject({ title: "only", priority: 7, done: 0, user_id: "owner" });
    expect(typeof row.id).toBe("number");
    expect(typeof row.created_at).toBe("string");
  });

  it("aliases a column with alias:col", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("label:title, rank:priority")
      .single();
    expect(error).toBeNull();
    expect(data).toEqual({ label: "only", rank: 7 });
  });

  it("mixes plain and aliased columns", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.from(TABLE).select("title, owner:user_id").single();
    expect(error).toBeNull();
    expect(data).toEqual({ title: "only", owner: "owner" });
  });
});

// ---------------------------------------------------------------------------
// .single() / .maybeSingle()
// ---------------------------------------------------------------------------
describe("compat/query — single() / maybeSingle()", () => {
  it(".single() returns the object when exactly one row matches", async () => {
    await seed([{ title: "uno", priority: 1 }]);
    const supabase = await makeClient();
    const { data, error } = await supabase.from(TABLE).select("title").eq("priority", 1).single();
    expect(error).toBeNull();
    expect(data).toEqual({ title: "uno" });
  });

  it(".single() errors with PGRST116 when zero rows match", async () => {
    await seed([{ title: "uno", priority: 1 }]);
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("title")
      .eq("priority", 999)
      .single();
    expect(data).toBeNull();
    const e = error as PostgrestError | null;
    expect(e).not.toBeNull();
    expect(e!.code).toBe("PGRST116");
    expect(typeof e!.message).toBe("string");
  });

  it(".single() errors with PGRST116 when more than one row matches", async () => {
    await seed([
      { title: "dup", priority: 1 },
      { title: "dup", priority: 1 },
    ]);
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("title")
      .eq("priority", 1)
      .single();
    expect(data).toBeNull();
    const e = error as PostgrestError | null;
    expect(e).not.toBeNull();
    expect(e!.code).toBe("PGRST116");
    // warpbase reports the actual offending row count in details.
    expect(e!.details).toContain("2 rows");
  });

  it(".maybeSingle() returns null data and no error when zero rows match", async () => {
    await seed([{ title: "uno", priority: 1 }]);
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("title")
      .eq("priority", 999)
      .maybeSingle();
    expect(error).toBeNull();
    expect(data).toBeNull();
  });

  it(".maybeSingle() returns the object when exactly one row matches", async () => {
    await seed([{ title: "solo", priority: 4 }]);
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("title")
      .eq("priority", 4)
      .maybeSingle();
    expect(error).toBeNull();
    expect(data).toEqual({ title: "solo" });
  });

  it(".maybeSingle() errors with PGRST116 when more than one row matches", async () => {
    await seed([
      { title: "a", priority: 1 },
      { title: "b", priority: 1 },
    ]);
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("title")
      .eq("priority", 1)
      .maybeSingle();
    expect(data).toBeNull();
    const e = error as PostgrestError | null;
    expect(e).not.toBeNull();
    expect(e!.code).toBe("PGRST116");
  });
});

// ---------------------------------------------------------------------------
// Counts: exact, head, with filters
// ---------------------------------------------------------------------------
describe("compat/query — count", () => {
  beforeEach(async () => {
    await seed([
      { title: "c1", priority: 1, done: false },
      { title: "c2", priority: 2, done: true },
      { title: "c3", priority: 3, done: true },
    ]);
  });

  it("count exact + head:true returns the total and no rows", async () => {
    const supabase = await makeClient();
    const { data, count, error } = await supabase
      .from(TABLE)
      .select("*", { count: "exact", head: true });
    expect(error).toBeNull();
    expect(count).toBe(3);
    // head:true issues a HEAD request → no body rows.
    expect(data).toBeNull();
  });

  it("count exact without head returns both rows and total", async () => {
    const supabase = await makeClient();
    const { data, count, error } = await supabase
      .from(TABLE)
      .select("title", { count: "exact" })
      .order("title");
    expect(error).toBeNull();
    expect(count).toBe(3);
    expect(data).toEqual([{ title: "c1" }, { title: "c2" }, { title: "c3" }]);
  });

  it("count reflects an applied filter", async () => {
    const supabase = await makeClient();
    const { count, error } = await supabase
      .from(TABLE)
      .select("*", { count: "exact", head: true })
      .eq("done", true);
    expect(error).toBeNull();
    expect(count).toBe(2);
  });

  it("count is 0 (not null) when a filter matches nothing", async () => {
    const supabase = await makeClient();
    const { count, error } = await supabase
      .from(TABLE)
      .select("*", { count: "exact", head: true })
      .gt("priority", 1000);
    expect(error).toBeNull();
    expect(count).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Empty table / empty result set
// ---------------------------------------------------------------------------
describe("compat/query — empty results", () => {
  it("select on an empty table returns [] with no error", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.from(TABLE).select("*");
    expect(error).toBeNull();
    expect(data).toEqual([]);
    expect(Array.isArray(data)).toBe(true);
  });

  it("count exact on an empty table is 0", async () => {
    const supabase = await makeClient();
    const { count, error } = await supabase
      .from(TABLE)
      .select("*", { count: "exact", head: true });
    expect(error).toBeNull();
    expect(count).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Error shapes: non-existent column / non-existent table
// ---------------------------------------------------------------------------
describe("compat/query — error shapes", () => {
  beforeEach(async () => {
    await seed([{ title: "x", priority: 1 }]);
  });

  it("selecting a non-existent column returns an error", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.from(TABLE).select("does_not_exist");
    expect(data).toBeNull();
    const e = error as PostgrestError | null;
    expect(e).not.toBeNull();
    expect(typeof e!.message).toBe("string");
    // warpbase validates columns up front and returns PostgREST's 42703 (undefined_column).
    expect(e!.code).toBe("42703");
    expect(e!.message.toLowerCase()).toContain("does not exist");
  });

  it("filtering on a non-existent column returns an error", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.from(TABLE).select("title").eq("ghost_col", 1);
    expect(data).toBeNull();
    const e = error as PostgrestError | null;
    expect(e).not.toBeNull();
    // PostgREST's 42703 — and critically NOT a silent [] from SQLite's
    // double-quoted-identifier-as-string-literal quirk.
    expect(e!.code).toBe("42703");
  });

  it("querying a non-existent table returns an error", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.from("cq_no_such_table").select("*");
    expect(data).toBeNull();
    const e = error as PostgrestError | null;
    expect(e).not.toBeNull();
    // warpbase returns PostgREST's PGRST205 (undefined_table), 404.
    expect(e!.code).toBe("PGRST205");
    expect(e!.message.toLowerCase()).toContain("does not exist");
  });

  it("ordering by a non-existent column returns an error", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.from(TABLE).select("title").order("ghost_col");
    expect(data).toBeNull();
    const e = error as PostgrestError | null;
    expect(e).not.toBeNull();
    expect(e!.code).toBe("42703");
  });
});

// ---------------------------------------------------------------------------
// or() boolean logic on reads (top-level + negation interplay)
// ---------------------------------------------------------------------------
describe("compat/query — or() boolean logic", () => {
  beforeEach(async () => {
    await seed([
      { title: "a", priority: 1 },
      { title: "b", priority: 2 },
      { title: "c", priority: 3 },
      { title: "d", priority: 4 },
    ]);
  });

  it("or() of two equalities", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("priority")
      .or("priority.eq.1,priority.eq.4")
      .order("priority");
    expect(error).toBeNull();
    expect(data).toEqual([{ priority: 1 }, { priority: 4 }]);
  });

  it("or() combined (ANDed) with another top-level filter", async () => {
    const supabase = await makeClient();
    // (priority=1 OR priority=4) AND priority < 4  →  only priority=1
    const { data, error } = await supabase
      .from(TABLE)
      .select("priority")
      .or("priority.eq.1,priority.eq.4")
      .lt("priority", 4)
      .order("priority");
    expect(error).toBeNull();
    expect(data).toEqual([{ priority: 1 }]);
  });

  it("or() with a range expression", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("priority")
      .or("priority.lte.1,priority.gte.4")
      .order("priority");
    expect(error).toBeNull();
    expect(data).toEqual([{ priority: 1 }, { priority: 4 }]);
  });
});
