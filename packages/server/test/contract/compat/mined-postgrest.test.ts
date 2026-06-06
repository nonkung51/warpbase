// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// ADDITIONAL supabase-js PostgREST compatibility cases mined from the upstream
// @supabase/postgrest-js test suite (test/filters.test.ts, test/basic.test.ts,
// test/transforms.test.ts on the `master` branch). These cover behaviours NOT
// already exercised by test/contract/compat/db-query.test.ts and db-mutate.test.ts:
//
//   - match({ ... })                      (object → multiple AND'd eq filters)
//   - or() with a nested and(...) group   (boolean tree, two levels deep)
//   - or() containing a not.* condition
//   - .filter() generic operator method   (eq / like / in / is)
//   - PostgREST-native `*` LIKE wildcard   (warpbase maps * → SQLite %)
//   - not('col','like', ...) negation
//   - in() with quoted string members + an embedded comma
//   - .range() count-exact status code     (warpbase returns 200, PostgREST 206)
//   - .maybeSingle() on a GET returns one object (Accept: application/json path)
//   - empty match({}) (no filters → all rows)
//
// Known gaps from upstream that warpbase does NOT support are recorded as
// it.skip(...) with a note naming the gap (see the parser's OPS allow-list in
// src/rest/parser/filters.ts and the modifier parser in
// src/rest/parser/modifiers.ts).
//
// HARD CONSTRAINTS honoured:
//   - Shared D1 across files: every table is prefixed "mpg_"; we own & reset only
//     our own tables. No RLS is enabled on them, so no auth is required.
//   - We assert warpbase's REAL behaviour (verified against src/), never a guess.

import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PostgrestError } from "@supabase/supabase-js";
import { makeClient } from "../../harness/supabase";
import { createTable, resetTable } from "../../harness/seed";

const TABLE = "mpg_items";

interface SeedRow {
  title: string;
  done?: boolean;
  priority?: number | null;
  user_id?: string | null;
}

async function seed(rows: SeedRow[]): Promise<void> {
  const supabase = await makeClient();
  const { error } = await supabase
    .from(TABLE)
    .insert(rows as unknown as Record<string, unknown>[]);
  if (error) throw new Error(`seed failed: ${error.message}`);
}

beforeAll(async () => {
  await createTable(TABLE);
});

beforeEach(async () => {
  await resetTable(TABLE);
});

// ===========================================================================
// match() — upstream filters.test.ts: "should be able to apply multiple
// filters at once". supabase-js expands the object into one `col=eq.val` param
// per key, AND'd together. (db-query.test.ts never exercises match().)
// ===========================================================================
describe("mined/postgrest — match()", () => {
  beforeEach(async () => {
    await seed([
      { title: "alpha", priority: 1, user_id: "u1" },
      { title: "alpha", priority: 2, user_id: "u2" },
      { title: "beta", priority: 1, user_id: "u1" },
    ]);
  });

  it("match() ANDs every key as an equality", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("title, priority, user_id")
      .match({ title: "alpha", user_id: "u1" });
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "alpha", priority: 1, user_id: "u1" }]);
  });

  it("match() on a numeric + text pair narrows to a single row", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("title, priority")
      .match({ title: "alpha", priority: 2 })
      .single();
    expect(error).toBeNull();
    expect(data).toEqual({ title: "alpha", priority: 2 });
  });

  it("match({}) (no keys) applies no filter → all rows", async () => {
    // supabase-js sends no filter params for an empty object; warpbase returns
    // the whole table.
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("title")
      .match({})
      .order("priority");
    expect(error).toBeNull();
    expect((data as unknown[]).length).toBe(3);
  });
});

// ===========================================================================
// or() with nested and() — upstream filters.test.ts: "should be able to use
// `or` with `and`". warpbase's logic parser (src/rest/parser/logic.ts) handles
// arbitrarily nested and()/or() trees. db-query.test.ts only tests flat or().
// ===========================================================================
describe("mined/postgrest — or() with nested and()", () => {
  beforeEach(async () => {
    await seed([
      { title: "a", priority: 1, done: false },
      { title: "b", priority: 2, done: true },
      { title: "c", priority: 3, done: false },
      { title: "d", priority: 4, done: true },
    ]);
  });

  it("or( and(p>=2, done=true), p=1 ) selects the union", async () => {
    const supabase = await makeClient();
    // (priority>=2 AND done=true) OR priority=1
    //   → rows: b (2,true), d (4,true), a (1) ; c (3,false) excluded.
    const { data, error } = await supabase
      .from(TABLE)
      .select("title")
      .or("and(priority.gte.2,done.eq.true),priority.eq.1")
      .order("title");
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "a" }, { title: "b" }, { title: "d" }]);
  });

  it("or() containing a not.* condition negates inside the disjunction", async () => {
    const supabase = await makeClient();
    // priority=1 OR NOT(done=false)  → a (p=1) and the done=true rows (b, d).
    const { data, error } = await supabase
      .from(TABLE)
      .select("title")
      .or("priority.eq.1,done.not.eq.false")
      .order("title");
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "a" }, { title: "b" }, { title: "d" }]);
  });

  it("nested and() inside or() ANDed with a top-level filter", async () => {
    const supabase = await makeClient();
    // ((p=1) OR (p=4)) AND p<4  → only a (p=1).
    const { data, error } = await supabase
      .from(TABLE)
      .select("title, priority")
      .or("and(priority.eq.1),and(priority.eq.4)")
      .lt("priority", 4)
      .order("title");
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "a", priority: 1 }]);
  });
});

// ===========================================================================
// .filter() — the generic operator method (upstream filters.test.ts exercises
// it for every op). db-query.test.ts only uses it once (an invalid op). Here we
// drive the supported ops through .filter() to prove the generic path matches
// the dedicated methods.
// ===========================================================================
describe("mined/postgrest — generic .filter()", () => {
  beforeEach(async () => {
    await seed([
      { title: "x", priority: 10, user_id: null },
      { title: "y", priority: 20, user_id: "owner" },
      { title: "z", priority: 30, user_id: "owner" },
    ]);
  });

  it("filter(col,'eq',val) behaves like eq()", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("title")
      .filter("priority", "eq", 20);
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "y" }]);
  });

  it("filter(col,'in','(...)') behaves like in()", async () => {
    const supabase = await makeClient();
    // supabase-js does NOT reformat the value for .filter(); the caller passes
    // the PostgREST literal "(10,30)" directly.
    const { data, error } = await supabase
      .from(TABLE)
      .select("priority")
      .filter("priority", "in", "(10,30)")
      .order("priority");
    expect(error).toBeNull();
    expect(data).toEqual([{ priority: 10 }, { priority: 30 }]);
  });

  it("filter(col,'is',null) behaves like is(col,null)", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("title")
      .filter("user_id", "is", null);
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "x" }]);
  });

  it("filter(col,'like','...') matches with a wildcard", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("title")
      .filter("user_id", "like", "own*");
    expect(error).toBeNull();
    expect((data as { title: string }[]).map((r) => r.title).sort()).toEqual(["y", "z"]);
  });
});

// ===========================================================================
// LIKE wildcard nuances. supabase-js sends the pattern VERBATIM, so both
// PostgREST-native `*` and SQL `%` reach warpbase. src/rest/compiler/dialect.ts
// maps `*` → `%`, then runs SQLite LIKE. db-query.test.ts only tested `%`.
// ===========================================================================
describe("mined/postgrest — LIKE wildcard handling", () => {
  beforeEach(async () => {
    await seed([
      { title: "alpha", priority: 1 },
      { title: "Alpha-Cap", priority: 2 },
      { title: "beta", priority: 3 },
    ]);
  });

  it("like with PostgREST-native '*' wildcard (warpbase maps * → %)", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("title")
      .like("title", "*lph*")
      .order("title");
    expect(error).toBeNull();
    // SQLite LIKE is case-insensitive for ASCII, so both alpha rows match.
    expect(data).toEqual([{ title: "Alpha-Cap" }, { title: "alpha" }]);
  });

  it("not('title','like', '*lph*') negates a wildcard match", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("title")
      .not("title", "like", "*lph*");
    expect(error).toBeNull();
    // NOT (LIKE '%lph%') leaves only "beta".
    expect(data).toEqual([{ title: "beta" }]);
  });

  it("like underscore '_' is the single-char SQLite wildcard", async () => {
    const supabase = await makeClient();
    // "bet_" matches "beta" (one trailing char). DIVERGENCE NOTE: in real
    // PostgREST `_` is also a single-char wildcard, so this agrees.
    const { data, error } = await supabase.from(TABLE).select("title").like("title", "bet_");
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "beta" }]);
  });
});

// ===========================================================================
// in() edge cases — upstream filters.test.ts checks quoted members and members
// containing commas. supabase-js wraps any member containing reserved chars in
// double quotes; warpbase's parseInList strips those quotes.
// ===========================================================================
describe("mined/postgrest — in() value encoding", () => {
  it("in() with a member that contains a comma (quoted on the wire)", async () => {
    await seed([
      { title: "a,b", priority: 1 },
      { title: "plain", priority: 2 },
      { title: "c", priority: 3 },
    ]);
    const supabase = await makeClient();
    // supabase-js double-quotes "a,b" so the comma is not a list separator.
    const { data, error } = await supabase
      .from(TABLE)
      .select("title")
      .in("title", ["a,b", "c"])
      .order("title");
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "a,b" }, { title: "c" }]);
  });

  // GAP (documented): supabase-js sends 'null'/'true' UNQUOTED in in.(...), and
  // warpbase coerces unquoted null/true/false to SQL NULL/1/0 — which is what
  // makes the common boolean-column filter `.eq('done', true)` work. Matching
  // Postgres for a TEXT column literally equal to 'null'/'true' would require
  // type-aware coercion (introspecting the column's declared type). Known limitation.
  it.skip("in() members that look like reserved tokens (needs type-aware coercion)", async () => {
    await seed([
      { title: "null", priority: 1 },
      { title: "true", priority: 2 },
      { title: "real", priority: 3 },
    ]);
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("title")
      .in("title", ["null", "true"])
      .order("title");
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "null" }, { title: "true" }]);
  });
});

// ===========================================================================
// range() pagination + count semantics, and the count-exact status code.
// Upstream basic.test.ts asserts PostgREST returns 206 (Partial Content) for a
// counted partial range; warpbase always returns 200. We assert warpbase's REAL
// status while still proving the slice + count are correct.
// ===========================================================================
describe("mined/postgrest — range() + count status", () => {
  beforeEach(async () => {
    await seed([
      { title: "r1", priority: 1 },
      { title: "r2", priority: 2 },
      { title: "r3", priority: 3 },
      { title: "r4", priority: 4 },
      { title: "r5", priority: 5 },
    ]);
  });

  it("range() with count='exact' returns the slice, the full total, and status 200", async () => {
    const supabase = await makeClient();
    const { data, count, status, error } = await supabase
      .from(TABLE)
      .select("priority", { count: "exact" })
      .order("priority")
      .range(1, 2);
    expect(error).toBeNull();
    expect(data).toEqual([{ priority: 2 }, { priority: 3 }]);
    expect(count).toBe(5);
    // DIVERGENCE: real PostgREST replies 206 for a partial counted range;
    // warpbase replies 200 (src/rest/response.ts never sets 206).
    expect(status).toBe(200);
  });

  it("range() entirely past the end yields [] (not an error)", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("priority")
      .order("priority")
      .range(50, 60);
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });
});

// ===========================================================================
// maybeSingle() on a GET. supabase-js sends `Accept: application/json` (NOT the
// pgrst.object header) for maybeSingle on reads and resolves the single object
// CLIENT-side. We prove the happy path (exactly one row) returns the object.
// ===========================================================================
describe("mined/postgrest — maybeSingle() GET path", () => {
  it("maybeSingle() returns the lone object for a one-row match", async () => {
    await seed([
      { title: "only", priority: 42 },
      { title: "other", priority: 7 },
    ]);
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("title, priority")
      .eq("priority", 42)
      .maybeSingle();
    expect(error).toBeNull();
    expect(Array.isArray(data)).toBe(false);
    expect(data).toEqual({ title: "only", priority: 42 });
  });

  it("single() count-exact still returns the object plus the count", async () => {
    await seed([{ title: "uno", priority: 1 }]);
    const supabase = await makeClient();
    const { data, count, error } = await supabase
      .from(TABLE)
      .select("title", { count: "exact" })
      .eq("priority", 1)
      .single();
    expect(error).toBeNull();
    expect(data).toEqual({ title: "uno" });
    expect(count).toBe(1);
  });
});

// ===========================================================================
// .csv() — supabase-js sets `Accept: text/csv` and returns the body as a raw
// string. warpbase ignores the Accept header and always emits JSON, so the
// returned string is the JSON array text. We assert warpbase's ACTUAL behaviour
// rather than a real CSV document.
// ===========================================================================
describe("mined/postgrest — .csv() (warpbase divergence)", () => {
  it("csv() returns a string body (JSON, not CSV, on warpbase)", async () => {
    await seed([
      { title: "c1", priority: 1 },
      { title: "c2", priority: 2 },
    ]);
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(TABLE)
      .select("title, priority")
      .order("priority")
      .csv();
    expect(error).toBeNull();
    // DIVERGENCE: warpbase has no text/csv renderer (src/rest/response.ts always
    // serialises JSON), so .csv() yields the JSON array as a string. We assert
    // the body is a string that round-trips back to the expected rows.
    expect(typeof data).toBe("string");
    const parsed = JSON.parse(data as unknown as string) as { title: string; priority: number }[];
    expect(parsed).toEqual([
      { title: "c1", priority: 1 },
      { title: "c2", priority: 2 },
    ]);
  });
});

// ===========================================================================
// KNOWN GAPS — upstream operators/modifiers warpbase does not implement.
// Each is skipped (so the suite stays green) with the parser allow-list cited.
// ===========================================================================
describe("mined/postgrest — known gaps (skipped)", () => {
  // src/rest/parser/filters.ts OPS = {eq,neq,gt,gte,lt,lte,like,ilike,in,is}.
  // `cs` (contains) is not in the set → parser throws HttpError(400) before
  // touching SQLite. (And SQLite has no array/jsonb containment operator.)
  it.skip("contains() (cs) — array/json/range containment is unsupported (parser rejects `cs`)", async () => {
    const supabase = await makeClient();
    await supabase.from(TABLE).select("title").contains("title", ["x"]);
  });

  // `cd` (containedBy) — same allow-list gap as cs.
  it.skip("containedBy() (cd) — unsupported operator (parser rejects `cd`)", async () => {
    const supabase = await makeClient();
    await supabase.from(TABLE).select("title").containedBy("title", ["x"]);
  });

  // `ov` (overlaps) — unsupported; no array/range type in SQLite.
  it.skip("overlaps() (ov) — unsupported operator (parser rejects `ov`)", async () => {
    const supabase = await makeClient();
    await supabase.from(TABLE).select("title").overlaps("title", ["x"]);
  });

  // Range operators send sr/nxl/sl/nxr/adj — none are in the OPS allow-list, and
  // SQLite has no range type.
  it.skip("rangeGt()/rangeLt()/rangeAdjacent() — range types unsupported (parser rejects sr/sl/adj)", async () => {
    const supabase = await makeClient();
    await supabase.from(TABLE).select("title").rangeGt("priority", "[1,5)");
  });

  // textSearch() sends an `fts` operator (optionally pl/ph/w prefixed). Not in
  // the allow-list; COMPATIBILITY.md lists full-text search as ❌.
  it.skip("textSearch() (fts) — full-text search is unsupported (COMPATIBILITY.md: ❌)", async () => {
    const supabase = await makeClient();
    await supabase.from(TABLE).select("title").textSearch("title", "alpha");
  });

  // likeAllOf/likeAnyOf send `like(all)` / `like(any)` operators, which are not
  // the plain `like` the parser accepts → HttpError(400).
  it.skip("likeAllOf()/likeAnyOf() — `like(all)`/`like(any)` operators unsupported", async () => {
    const supabase = await makeClient();
    await supabase.from(TABLE).select("title").likeAllOf("title", ["*a*", "*b*"]);
  });

  // explain() sets `Accept: application/vnd.pgrst.plan+...`. warpbase ignores it
  // and returns ordinary JSON rows, so there is no query plan to assert. The
  // PostgREST behaviour (a Plan object / text plan) is unsupported.
  it.skip("explain() — query-plan negotiation unsupported (no pgrst.plan renderer)", async () => {
    const supabase = await makeClient();
    await (supabase.from(TABLE).select("*") as unknown as { explain: () => Promise<unknown> }).explain();
  });

  // order({ referencedTable }) emits a `<table>.order=` param. warpbase only
  // reads the top-level `order` param (src/rest/parser/index.ts), so ordering of
  // an embedded relation is silently ignored. Embedded-resource ordering is the
  // gap; the feature would otherwise need FK-join order support.
  it.skip("order(col,{ referencedTable }) — embedded-relation ordering is ignored", async () => {
    const supabase = await makeClient();
    await supabase
      .from(TABLE)
      .select("title")
      .order("title", { referencedTable: "mpg_other", ascending: true });
  });
});
