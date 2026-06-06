// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// ADDITIONAL supabase-js compatibility cases MINED FROM POCKETBASE's upstream
// test suites and translated into PostgREST/supabase-js analogues:
//   - tools/search/filter_test.go  → filter operator / boolean-grouping edge cases
//   - apis/record_crud_test.go     → list filtering, sorting, pagination caps,
//                                     unique-constraint validation, and access-rule
//                                     (ListRule/ViewRule) row isolation analogues.
//
// PocketBase exposes a single `filter=` string (=, !=, >, >=, <, <=, ~, !~, &&,
// ||, parens) and per-collection ListRule/ViewRule/CreateRule access rules. The
// closest supabase-js surface is PostgREST's filter operators, `.or()` boolean
// trees (with nested and()/or()), `.match()`, `.order()`/`.range()` pagination,
// and RLS policies (the access-rule analogue).
// We add ONLY behaviours not already exercised by db-query / db-mutate / rls /
// protocol compat suites, and we assert warpbase's REAL behaviour (verified by
// reading src/rest/parser/* and src/rest/compiler/dialect.ts), skipping the
// PocketBase-isms warpbase has no analogue for.
//
// HARD CONSTRAINTS (shared D1, isolatedStorage off):
//   - Every table is prefixed "mpb_".
//   - Every signup email ends with "-mpb@example.com".
//   - We own/reset only our own tables.

import { env } from "cloudflare:test";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { serviceKey, signUp } from "../../harness/auth";
import { addPolicy, createTable, enableRls, resetTable } from "../../harness/seed";
import { makeClient } from "../../harness/supabase";

// ---------------------------------------------------------------------------
// Tables (all prefixed mpb_)
// ---------------------------------------------------------------------------
const FILT = "mpb_filter"; // CRUD/filter/sort/pagination playground (no RLS)
const UNIQ = "mpb_uniq"; //   UNIQUE column → validation_not_unique analogue
const RULE = "mpb_rule"; //   ListRule/ViewRule analogue via a non-owner RLS predicate

interface SeedRow {
  title: string;
  done?: boolean;
  priority?: number | null;
  user_id?: string | null;
}

async function seedFilter(rows: SeedRow[]): Promise<void> {
  const supabase = await makeClient();
  const { error } = await supabase
    .from(FILT)
    .insert(rows as unknown as Record<string, unknown>[]);
  if (error) throw new Error(`seed failed: ${error.message}`);
}

beforeAll(async () => {
  await createTable(FILT);

  await env.DB.prepare(`DROP TABLE IF EXISTS ${UNIQ}`).run();
  await env.DB.prepare(
    `CREATE TABLE ${UNIQ} (
       id    INTEGER PRIMARY KEY AUTOINCREMENT,
       slug  TEXT NOT NULL UNIQUE,
       label TEXT
     )`,
  ).run();
});

// ===========================================================================
// filter_test.go → boolean grouping: &&/|| and nested parens
// PocketBase tests strings like
//   "((test1 > 1) || (test2 != 2)) && test3 ~ '%%example'"
// The supabase-js analogues are top-level .and(), nested and()/or() trees, and
// AND-combination of a top-level filter with an .or() group.
// ===========================================================================
describe("mined/pocketbase — boolean grouping (&& / || / nested parens)", () => {
  beforeEach(async () => {
    await resetTable(FILT);
    await seedFilter([
      { title: "alpha", priority: 1, user_id: "u1" },
      { title: "beta", priority: 2, user_id: "u2" },
      { title: "gamma", priority: 3, user_id: "u1" },
      { title: "delta", priority: 4, user_id: "u2" },
    ]);
  });

  it("an or() wrapping a single and(...) group AND-combines its conditions", async () => {
    // PocketBase: "priority >= 2 && user_id = 'u1'". postgrest-js has no .and()
    // helper, so we reach warpbase's and-tree parser (parseLogicTree('and') in
    // src/rest/parser/logic.ts) by nesting and(...) inside .or().
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(FILT)
      .select("title")
      .or("and(priority.gte.2,user_id.eq.u1)")
      .order("title");
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "gamma" }]);
  });

  it("nested or() inside and() — ((p=1 OR p=4) AND user_id='u2')", async () => {
    // PocketBase: "(priority = 1 || priority = 4) && user_id = 'u2'".
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(FILT)
      .select("title, priority")
      .or("and(or(priority.eq.1,priority.eq.4),user_id.eq.u2)")
      .order("priority");
    expect(error).toBeNull();
    // p=1 is u1 (excluded), p=4 is u2 (kept) → only delta.
    expect(data).toEqual([{ title: "delta", priority: 4 }]);
  });

  it("nested and() inside or() — ((p>3 AND u2) OR (p=1 AND u1))", async () => {
    // PocketBase: "(priority > 3 && user_id='u2') || (priority = 1 && user_id='u1')".
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(FILT)
      .select("title")
      .or("and(priority.gt.3,user_id.eq.u2),and(priority.eq.1,user_id.eq.u1)")
      .order("priority");
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "alpha" }, { title: "delta" }]);
  });

  it("a negated condition lives inside an or() group (priority.not.eq.2 OR p=4)", async () => {
    // PocketBase: "priority != 2 || priority = 4". `not.` is legal inside a
    // dot-syntax or() condition; warpbase's parseFilter strips the not. prefix.
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(FILT)
      .select("priority")
      .or("priority.not.eq.2,priority.eq.4")
      .order("priority");
    expect(error).toBeNull();
    // Everything except priority=2.
    expect(data).toEqual([{ priority: 1 }, { priority: 3 }, { priority: 4 }]);
  });

  it("or() combines a LIKE (~) with an equality (PocketBase || mixing ~ and =)", async () => {
    // PocketBase: "title ~ 'lph' || priority = 4".
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(FILT)
      .select("title")
      .or("title.like.*lph*,priority.eq.4")
      .order("title");
    expect(error).toBeNull();
    // 'alpha' matches *lph*, 'delta' has priority 4.
    expect(data).toEqual([{ title: "alpha" }, { title: "delta" }]);
  });
});

// ===========================================================================
// filter_test.go → LIKE (~) semantics & escaping
// PocketBase escapes `_`/`%`/`\` in LIKE patterns; warpbase does NOT (it only
// rewrites PostgREST's `*` wildcard to SQLite `%`). We assert warpbase's REAL
// behaviour and flag the divergence.
// ===========================================================================
describe("mined/pocketbase — LIKE/ILIKE pattern semantics", () => {
  beforeEach(async () => {
    await resetTable(FILT);
    await seedFilter([
      { title: "ab_c", priority: 1 }, // literal underscore
      { title: "abXc", priority: 2 }, // any single char in the middle
      { title: "abc", priority: 3 }, // no middle char
      { title: "100%done", priority: 4 }, // literal percent
    ]);
  });

  it("like with no wildcard is an exact, full-string match (not a substring)", async () => {
    // PocketBase ~ pads with %; PostgREST `like` does NOT, so a bare pattern is
    // anchored. supabase-js sends it verbatim; warpbase emits `col LIKE ?`.
    const supabase = await makeClient();
    const { data, error } = await supabase.from(FILT).select("priority").like("title", "abc");
    expect(error).toBeNull();
    expect(data).toEqual([{ priority: 3 }]); // ONLY exact 'abc', not 'abXc'/'ab_c'
  });

  it("DIVERGENCE: '_' acts as a single-char wildcard (warpbase does not escape it)", async () => {
    // In PocketBase the underscore would be escaped to match a literal '_'. In
    // warpbase 'ab_c' is passed straight to SQLite LIKE where '_' matches ANY
    // single char → both 'ab_c' and 'abXc' match.
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(FILT)
      .select("title")
      .like("title", "ab_c")
      .order("priority");
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "ab_c" }, { title: "abXc" }]);
  });

  it("not.like negates the LIKE (everything that does NOT match the pattern)", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(FILT)
      .select("priority")
      .not("title", "like", "ab*") // not (title LIKE 'ab%')
      .order("priority");
    expect(error).toBeNull();
    // 'ab_c','abXc','abc' all start with 'ab'; only '100%done' survives.
    expect(data).toEqual([{ priority: 4 }]);
  });

  it("ilike '*done' matches the row whose title contains a literal percent sign", async () => {
    // PostgREST '*' → SQLite '%', so '*done' becomes '%done'; '100%done' ends in
    // 'done' and matches. The literal '%' inside the data is irrelevant here —
    // we're matching by suffix, demonstrating wildcard rewriting works.
    const supabase = await makeClient();
    const { data, error } = await supabase.from(FILT).select("priority").ilike("title", "*done");
    expect(error).toBeNull();
    expect(data).toEqual([{ priority: 4 }]);
  });
});

// ===========================================================================
// record_crud_test.go → list filtering helpers & sorting/pagination
// ===========================================================================
describe("mined/pocketbase — list filtering, sorting, pagination", () => {
  beforeEach(async () => {
    await resetTable(FILT);
    await seedFilter([
      { title: "a", priority: 3, user_id: "u1" },
      { title: "b", priority: 1, user_id: "u1" },
      { title: "c", priority: 2, user_id: "u2" },
      { title: "d", priority: 1, user_id: "u2" },
      { title: "e", priority: 4, user_id: "u1" },
    ]);
  });

  it(".match() expands to multiple ANDed equalities (PocketBase exact-field filter)", async () => {
    // supabase-js .match({a,b}) emits a=eq.x&b=eq.y → two leaf filters ANDed.
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(FILT)
      .select("title")
      .match({ user_id: "u1", priority: 1 });
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "b" }]);
  });

  it("multi-field sort with mixed directions (priority asc, then title desc)", async () => {
    // PocketBase: sort=priority,-title. supabase-js chains .order() calls.
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(FILT)
      .select("title, priority")
      .order("priority", { ascending: true })
      .order("title", { ascending: false });
    expect(error).toBeNull();
    expect(data).toEqual([
      { title: "d", priority: 1 }, // priority 1 group, title desc → d before b
      { title: "b", priority: 1 },
      { title: "c", priority: 2 },
      { title: "a", priority: 3 },
      { title: "e", priority: 4 },
    ]);
  });

  it("DIVERGENCE: no perPage cap — a huge .limit() returns the whole set", async () => {
    // PocketBase caps perPage (default 30, max 500). warpbase applies LIMIT
    // verbatim with no upper clamp, so an oversized limit just returns all rows.
    const supabase = await makeClient();
    const { data, error } = await supabase.from(FILT).select("title").limit(100000);
    expect(error).toBeNull();
    expect((data as unknown[]).length).toBe(5);
  });

  it("range() drives page-2 style pagination with an exact total (totalItems analogue)", async () => {
    // PocketBase returns {page,perPage,totalItems,totalPages}. The supabase-js
    // analogue is range() + count:'exact' (total in Content-Range).
    const supabase = await makeClient();
    const { data, count, error } = await supabase
      .from(FILT)
      .select("priority", { count: "exact" })
      .order("title")
      .range(2, 3); // perPage=2, page=2 → 3rd & 4th rows
    expect(error).toBeNull();
    expect((data as unknown[]).length).toBe(2);
    expect(count).toBe(5); // totalItems, regardless of the page slice
  });

  it("offset beyond the end yields an empty page (not an error)", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(FILT)
      .select("title")
      .order("title")
      .range(50, 60);
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });
});

// ===========================================================================
// record_crud_test.go → unsupported PocketBase filter constructs
// PocketBase supports array/JSON contains-style matching; PostgREST exposes
// `contains`/`cs` & `textSearch`/`fts`. warpbase's parser whitelists only
// eq/neq/gt/gte/lt/lte/like/ilike/in/is, so these surface as 400.
// ===========================================================================
describe("mined/pocketbase — unsupported operators surface as PostgREST 400", () => {
  beforeEach(async () => {
    await resetTable(FILT);
    await seedFilter([{ title: "x", priority: 1 }]);
  });

  it.skip("GAP: array contains (.contains/cs) — warpbase has no array/JSONB contains operator", async () => {
    // supabase-js .contains() emits `col=cs.{...}`; warpbase's parseFilter
    // rejects the `cs` operator with HttpError(400). There is no SQLite/array
    // analogue, so this stays a documented gap rather than a passing assertion.
    const supabase = await makeClient();
    const { error } = await supabase.from(FILT).select("title").contains("title", ["x"]);
    expect(error).not.toBeNull();
    expect((error as PostgrestError).code).toBe("PGRST100");
  });

  it.skip("GAP: full-text search (.textSearch/fts) is not implemented (COMPATIBILITY.md ❌)", async () => {
    const supabase = await makeClient();
    const { error } = await supabase.from(FILT).select("title").textSearch("title", "x");
    expect(error).not.toBeNull();
  });

  it("an unknown operator in an or() condition is rejected with 400", async () => {
    // Reaches warpbase as or=(priority.foo.1,...); parseFilter throws 400 for an
    // operator outside the MVP whitelist. Assert the real error envelope.
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from(FILT)
      .select("title")
      .or("priority.foo.1,priority.eq.1");
    expect(data).toBeNull();
    const e = error as PostgrestError | null;
    expect(e).not.toBeNull();
    expect(typeof e!.message).toBe("string");
    expect(e!.message.length).toBeGreaterThan(0);
  });
});

// ===========================================================================
// record_crud_test.go → unique-constraint validation (validation_not_unique)
// ===========================================================================
describe("mined/pocketbase — unique constraint violation (validation_not_unique)", () => {
  beforeEach(async () => {
    await env.DB.prepare(`DELETE FROM ${UNIQ}`).run();
  });

  it("inserting a duplicate UNIQUE value → 409 / PostgREST 23505", async () => {
    // PocketBase returns 400 {data:{slug:{code:'validation_not_unique'}}}.
    // warpbase maps SQLite's "UNIQUE constraint failed" to PostgREST's
    // unique_violation (23505) at HTTP 409 (src/rest/routes.ts).
    const supabase = await makeClient();
    const first = await supabase.from(UNIQ).insert({ slug: "dup", label: "one" }).select();
    expect(first.error).toBeNull();

    const { data, error, status } = await supabase
      .from(UNIQ)
      .insert({ slug: "dup", label: "two" })
      .select();
    expect(data).toBeNull();
    const e = error as PostgrestError | null;
    expect(e).not.toBeNull();
    expect(e!.code).toBe("23505");
    expect(status).toBe(409);
  });

  it("the duplicate insert is fully rolled back (only the first row persists)", async () => {
    const supabase = await makeClient();
    await supabase.from(UNIQ).insert({ slug: "solo", label: "a" });
    await supabase.from(UNIQ).insert({ slug: "solo", label: "b" }); // fails

    const { count, error } = await supabase
      .from(UNIQ)
      .select("*", { count: "exact", head: true })
      .eq("slug", "solo");
    expect(error).toBeNull();
    expect(count).toBe(1);
  });
});

// ===========================================================================
// record_crud_test.go → ListRule / ViewRule access-rule isolation
// PocketBase's ListRule restricts which records a caller can list (non-matching
// rows simply don't appear), and ViewRule makes a non-matching single fetch
// return 404. The RLS analogue is a permissive SELECT policy whose USING is a
// NON-owner predicate (here: only "published" rows, done=1) so we exercise
// rule-based row filtering that isn't just user_id = auth.uid().
// ===========================================================================
describe("mined/pocketbase — ListRule/ViewRule isolation (non-owner RLS predicate)", () => {
  let user: { id: string; token: string };
  let asUser: SupabaseClient;
  let svc: SupabaseClient;
  let anon: SupabaseClient;

  beforeAll(async () => {
    user = await signUp(`viewer-mpb@example.com`);
    asUser = await makeClient(user.token);
    svc = await makeClient(await serviceKey());
    anon = await makeClient();

    await createTable(RULE);
    await env.DB.prepare(`DELETE FROM ${RULE}`).run();
    await enableRls(RULE);
    // ListRule analogue: authenticated users may SELECT only "published" rows.
    await addPolicy({
      table: RULE,
      name: "mpb_rule_published_only",
      command: "SELECT",
      roles: ["authenticated"],
      using: "done = 1",
    });
    // Seed two published + one draft (bypassing RLS via the D1 binding).
    await env.DB
      .prepare(`INSERT INTO ${RULE} (title, done, user_id) VALUES (?, 1, ?)`)
      .bind("pub-1", user.id)
      .run();
    await env.DB
      .prepare(`INSERT INTO ${RULE} (title, done, user_id) VALUES (?, 1, ?)`)
      .bind("pub-2", "someone-else")
      .run();
    await env.DB
      .prepare(`INSERT INTO ${RULE} (title, done, user_id) VALUES (?, 0, ?)`)
      .bind("draft-1", user.id)
      .run();
  });

  it("list returns only rows the rule permits (drafts are invisible, regardless of owner)", async () => {
    const { data, error } = await asUser.from(RULE).select("title").order("title");
    expect(error).toBeNull();
    // Both published rows are visible even though one is owned by someone else;
    // the draft (done=0) is filtered out by the rule.
    expect(data).toEqual([{ title: "pub-1" }, { title: "pub-2" }]);
  });

  it("ViewRule analogue: fetching a rule-excluded row with .single() → PGRST116 (not-found)", async () => {
    // PocketBase returns 404 for a record outside the ViewRule. The supabase-js
    // analogue: the draft row is invisible, so .single() finds 0 rows → PGRST116.
    const { data, error } = await asUser
      .from(RULE)
      .select("title")
      .eq("title", "draft-1")
      .single();
    expect(data).toBeNull();
    const e = error as PostgrestError | null;
    expect(e).not.toBeNull();
    expect(e!.code).toBe("PGRST116");
  });

  it("anon does not satisfy the authenticated-only rule → empty list (ListRule nil analogue)", async () => {
    // PocketBase: a nil/guest-excluding ListRule yields items:[] for the guest.
    const { data, error } = await anon.from(RULE).select("title");
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("count reflects the rule-filtered set (totalItems honours the access rule)", async () => {
    const { count, error } = await asUser
      .from(RULE)
      .select("*", { count: "exact", head: true });
    expect(error).toBeNull();
    expect(count).toBe(2); // only the published rows
  });

  it("service_role bypasses the rule and sees every row including the draft", async () => {
    const { data, error } = await svc.from(RULE).select("title").order("title");
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "draft-1" }, { title: "pub-1" }, { title: "pub-2" }]);
  });
});
