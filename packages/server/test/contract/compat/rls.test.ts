// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Contract tests for Row-Level Security, driving the real @supabase/supabase-js
// client against the warpbase Worker. These prove warpbase's RLS engine mirrors
// Postgres RLS semantics (deny-by-default, OR-combined permissive policies,
// USING vs WITH CHECK, service_role bypass, per-command/per-role policies).
//
// Area prefix: "crls_"  •  Email tag: "-crls@example.com"
// All tables/users/topics namespaced so this file cannot clobber sibling files.

import { env } from "cloudflare:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { serviceKey, signUp } from "../../harness/auth";
import { addPolicy, createTable, enableRls } from "../../harness/seed";
import { makeClient } from "../../harness/supabase";

// ---------------------------------------------------------------------------
// Tables (all prefixed crls_)
// ---------------------------------------------------------------------------
const T_OWNED = "crls_owned"; // ALL policy: user_id = auth.uid()
const T_MULTI = "crls_multi"; // two permissive SELECT policies (OR)
const T_CMD = "crls_cmd"; //   SELECT-only policy (no INSERT policy)
const T_PUBLIC = "crls_public"; // SELECT policy for role 'anon' using true
const T_DENY = "crls_deny"; //  RLS enabled, no policies (deny-by-default)
const T_ROLECHK = "crls_rolechk"; // policy keyed on auth.role()

// ---------------------------------------------------------------------------
// Identities — emails MUST end with the area tag.
// ---------------------------------------------------------------------------
let userA: { id: string; token: string };
let userB: { id: string; token: string };

let anon: SupabaseClient; // role 'anon', no Authorization user token
let svc: SupabaseClient; // role 'service_role' (RLS bypass)
let asA: SupabaseClient; // authenticated as user A
let asB: SupabaseClient; // authenticated as user B

/** Raw seed helper: insert a row directly via D1, bypassing RLS entirely. */
async function seedRow(
  table: string,
  cols: { title: string; user_id?: string | null; done?: number; priority?: number },
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO ${table} (title, user_id, done, priority) VALUES (?, ?, ?, ?)`,
  )
    .bind(cols.title, cols.user_id ?? null, cols.done ?? 0, cols.priority ?? 0)
    .run();
}

async function clearTable(table: string): Promise<void> {
  await env.DB.prepare(`DELETE FROM ${table}`).run();
}

/** Count rows in a table directly (bypasses RLS) — for verifying write effects. */
async function rawCount(table: string, where = "", binds: unknown[] = []): Promise<number> {
  const sql = `SELECT COUNT(*) AS n FROM ${table}${where ? ` WHERE ${where}` : ""}`;
  const stmt = env.DB.prepare(sql);
  const row = await (binds.length ? stmt.bind(...binds) : stmt).first<{ n: number }>();
  return Number(row?.n ?? 0);
}

beforeAll(async () => {
  // Fresh identities.
  userA = await signUp(`alice-crls@example.com`);
  userB = await signUp(`bob-crls@example.com`);

  anon = await makeClient();
  svc = await makeClient(await serviceKey());
  asA = await makeClient(userA.token);
  asB = await makeClient(userB.token);

  // --- crls_owned: ALL policy, owner = auth.uid() ---------------------------
  await createTable(T_OWNED);
  await clearTable(T_OWNED);
  await enableRls(T_OWNED);
  await addPolicy({
    table: T_OWNED,
    name: "crls_owned_all",
    command: "ALL",
    roles: ["authenticated"],
    using: "user_id = auth.uid()",
    check: "user_id = auth.uid()",
  });
  await seedRow(T_OWNED, { title: "A-one", user_id: userA.id });
  await seedRow(T_OWNED, { title: "A-two", user_id: userA.id });
  await seedRow(T_OWNED, { title: "B-one", user_id: userB.id });

  // --- crls_multi: two permissive SELECT policies, OR-combined --------------
  await createTable(T_MULTI);
  await clearTable(T_MULTI);
  await enableRls(T_MULTI);
  await addPolicy({
    table: T_MULTI,
    name: "crls_multi_own",
    command: "SELECT",
    roles: ["authenticated"],
    using: "user_id = auth.uid()",
  });
  await addPolicy({
    table: T_MULTI,
    name: "crls_multi_public",
    command: "SELECT",
    roles: ["authenticated"],
    using: "title = 'public'",
  });
  await seedRow(T_MULTI, { title: "A-private", user_id: userA.id });
  await seedRow(T_MULTI, { title: "public", user_id: userB.id }); // owned by B, but public
  await seedRow(T_MULTI, { title: "B-private", user_id: userB.id });

  // --- crls_cmd: SELECT-only policy (no INSERT/UPDATE/DELETE policy) --------
  await createTable(T_CMD);
  await clearTable(T_CMD);
  await enableRls(T_CMD);
  await addPolicy({
    table: T_CMD,
    name: "crls_cmd_select",
    command: "SELECT",
    roles: ["authenticated"],
    using: "user_id = auth.uid()",
  });
  await seedRow(T_CMD, { title: "A-readable", user_id: userA.id });

  // --- crls_public: SELECT policy for role 'anon' using true ----------------
  await createTable(T_PUBLIC);
  await clearTable(T_PUBLIC);
  await enableRls(T_PUBLIC);
  await addPolicy({
    table: T_PUBLIC,
    name: "crls_public_anon_read",
    command: "SELECT",
    roles: ["anon"],
    using: "true",
  });
  await seedRow(T_PUBLIC, { title: "anyone-can-read", user_id: userA.id });
  await seedRow(T_PUBLIC, { title: "also-readable", user_id: userB.id });

  // --- crls_deny: RLS enabled, NO policies (deny-by-default) ----------------
  await createTable(T_DENY);
  await clearTable(T_DENY);
  await enableRls(T_DENY);
  await seedRow(T_DENY, { title: "hidden-1", user_id: userA.id });
  await seedRow(T_DENY, { title: "hidden-2", user_id: userB.id });

  // --- crls_rolechk: policy keyed on auth.role() ----------------------------
  await createTable(T_ROLECHK);
  await clearTable(T_ROLECHK);
  await enableRls(T_ROLECHK);
  await addPolicy({
    table: T_ROLECHK,
    name: "crls_rolechk_authed",
    command: "SELECT",
    roles: ["authenticated"],
    using: "auth.role() = 'authenticated'",
  });
  await seedRow(T_ROLECHK, { title: "role-gated", user_id: userA.id });
});

// ===========================================================================
// crls_owned — owner ALL policy with auth.uid()
// ===========================================================================
describe("crls_owned: owner ALL policy (user_id = auth.uid())", () => {
  it("user A sees only their own rows", async () => {
    const { data, error } = await asA.from(T_OWNED).select("*").order("id");
    expect(error).toBeNull();
    expect(data).toHaveLength(2);
    expect((data as { user_id: string }[]).every((r) => r.user_id === userA.id)).toBe(true);
    expect((data as { title: string }[]).map((r) => r.title)).toEqual(["A-one", "A-two"]);
  });

  it("user B sees only their own rows", async () => {
    const { data, error } = await asB.from(T_OWNED).select("title, user_id");
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    expect((data as { title: string }[])[0]!.title).toBe("B-one");
  });

  it("anon (no user token) sees no rows — policy roles are ['authenticated']", async () => {
    const { data, error } = await anon.from(T_OWNED).select("*");
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("service_role bypasses RLS and sees ALL rows", async () => {
    const { data, error } = await svc.from(T_OWNED).select("*").order("id");
    expect(error).toBeNull();
    expect(data).toHaveLength(3); // 2 of A + 1 of B
  });

  it("user A can filter their own rows and still gets a subset", async () => {
    const { data, error } = await asA.from(T_OWNED).select("*").eq("title", "A-one");
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    expect((data as { title: string }[])[0]!.title).toBe("A-one");
  });

  it("user A cannot reach B's row even by filtering on it (RLS ANDs the predicate)", async () => {
    const { data, error } = await asA.from(T_OWNED).select("*").eq("title", "B-one");
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("user A can insert a row owned by themselves (WITH CHECK passes)", async () => {
    const { data, error } = await asA
      .from(T_OWNED)
      .insert({ title: "A-new", user_id: userA.id })
      .select();
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    expect((data as { user_id: string }[])[0]!.user_id).toBe(userA.id);
    // cleanup so other assertions on counts stay stable
    await svc.from(T_OWNED).delete().eq("title", "A-new");
  });

  it("user A cannot insert a row owned by B (WITH CHECK fails → 42501)", async () => {
    const before = await rawCount(T_OWNED);
    const { data, error } = await asA
      .from(T_OWNED)
      .insert({ title: "A-forging-B", user_id: userB.id })
      .select();
    expect(data).toBeNull();
    expect(error).not.toBeNull();
    expect(error!.code).toBe("42501");
    expect(error!.message).toMatch(/row-level security/i);
    // compensating delete must have removed any inserted row
    expect(await rawCount(T_OWNED)).toBe(before);
    expect(await rawCount(T_OWNED, "title = ?", ["A-forging-B"])).toBe(0);
  });

  it("user A cannot update B's row — 0 rows affected, no error", async () => {
    const { data, error } = await asA
      .from(T_OWNED)
      .update({ title: "hijacked" })
      .eq("user_id", userB.id)
      .select();
    expect(error).toBeNull();
    expect(data).toEqual([]); // USING filtered B's rows out → nothing updated
    // B's row is untouched
    expect(await rawCount(T_OWNED, "title = ? AND user_id = ?", ["B-one", userB.id])).toBe(1);
  });

  it("user A updating their OWN row to give it to B is blocked by WITH CHECK (42501)", async () => {
    const { data, error } = await asA
      .from(T_OWNED)
      .update({ user_id: userB.id })
      .eq("title", "A-one")
      .select();
    expect(data).toBeNull();
    expect(error).not.toBeNull();
    expect(error!.code).toBe("42501");
    // A-one still belongs to A
    expect(await rawCount(T_OWNED, "title = ? AND user_id = ?", ["A-one", userA.id])).toBe(1);
  });

  it("user A can update their own row when CHECK still passes", async () => {
    const { data, error } = await asA
      .from(T_OWNED)
      .update({ done: 1 })
      .eq("title", "A-two")
      .select();
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    expect((data as { done: number }[])[0]!.done).toBe(1);
    await svc.from(T_OWNED).update({ done: 0 }).eq("title", "A-two"); // restore
  });

  it("user A cannot delete B's row — 0 rows affected, no error", async () => {
    const { data, error } = await asA
      .from(T_OWNED)
      .delete()
      .eq("user_id", userB.id)
      .select();
    expect(error).toBeNull();
    expect(data).toEqual([]);
    expect(await rawCount(T_OWNED, "user_id = ?", [userB.id])).toBe(1); // B still there
  });

  it("service_role can write freely, ignoring the owner policy", async () => {
    const ins = await svc.from(T_OWNED).insert({ title: "svc-row", user_id: "ghost-user" }).select();
    expect(ins.error).toBeNull();
    expect(ins.data).toHaveLength(1);
    expect((ins.data as { user_id: string }[])[0]!.user_id).toBe("ghost-user");
    const del = await svc.from(T_OWNED).delete().eq("title", "svc-row").select();
    expect(del.error).toBeNull();
    expect(del.data).toHaveLength(1);
  });
});

// ===========================================================================
// crls_multi — multiple permissive SELECT policies combine with OR
// ===========================================================================
describe("crls_multi: permissive policies combine with OR", () => {
  it("user A sees own rows OR the public row", async () => {
    const { data, error } = await asA.from(T_MULTI).select("title").order("id");
    expect(error).toBeNull();
    const titles = (data as { title: string }[]).map((r) => r.title).sort();
    expect(titles).toEqual(["A-private", "public"]); // own + public, NOT B-private
  });

  it("user B sees own rows (including the public one, which B owns)", async () => {
    const { data, error } = await asB.from(T_MULTI).select("title").order("id");
    expect(error).toBeNull();
    const titles = (data as { title: string }[]).map((r) => r.title).sort();
    expect(titles).toEqual(["B-private", "public"]);
  });

  it("the public row is visible to a non-owner via the second policy", async () => {
    const { data, error } = await asA.from(T_MULTI).select("*").eq("title", "public");
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    expect((data as { user_id: string }[])[0]!.user_id).toBe(userB.id); // owned by B
  });

  it("anon sees nothing (both policies are role 'authenticated')", async () => {
    const { data, error } = await anon.from(T_MULTI).select("*");
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("service_role sees all three rows", async () => {
    const { data, error } = await svc.from(T_MULTI).select("*");
    expect(error).toBeNull();
    expect(data).toHaveLength(3);
  });
});

// ===========================================================================
// crls_cmd — command-specific policy (SELECT only, no INSERT policy)
// ===========================================================================
describe("crls_cmd: SELECT-only policy denies writes", () => {
  it("read of a matching row is allowed", async () => {
    const { data, error } = await asA.from(T_CMD).select("*");
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    expect((data as { title: string }[])[0]!.title).toBe("A-readable");
  });

  it("insert is DENIED — no INSERT policy means deny-by-default (42501)", async () => {
    const before = await rawCount(T_CMD);
    const { data, error } = await asA
      .from(T_CMD)
      .insert({ title: "cmd-insert", user_id: userA.id })
      .select();
    expect(data).toBeNull();
    expect(error).not.toBeNull();
    expect(error!.code).toBe("42501");
    expect(await rawCount(T_CMD)).toBe(before); // nothing persisted
  });

  it("update is denied effectively — no UPDATE policy → USING denies all rows (0 affected)", async () => {
    // With no UPDATE policy, combineUsing([]) => '0', so the WHERE never matches.
    const { data, error } = await asA
      .from(T_CMD)
      .update({ done: 1 })
      .eq("title", "A-readable")
      .select();
    expect(error).toBeNull();
    expect(data).toEqual([]); // 0 rows affected
    expect(await rawCount(T_CMD, "title = ? AND done = 0", ["A-readable"])).toBe(1);
  });

  it("delete is denied effectively — no DELETE policy → 0 rows affected", async () => {
    const before = await rawCount(T_CMD);
    const { data, error } = await asA.from(T_CMD).delete().eq("title", "A-readable").select();
    expect(error).toBeNull();
    expect(data).toEqual([]);
    expect(await rawCount(T_CMD)).toBe(before); // row survives
  });
});

// ===========================================================================
// crls_public — policy granted to the 'anon' role
// ===========================================================================
describe("crls_public: anon role can read via roles:['anon']", () => {
  it("anon CAN read all rows (policy roles ['anon'], using true)", async () => {
    const { data, error } = await anon.from(T_PUBLIC).select("*");
    expect(error).toBeNull();
    expect(data).toHaveLength(2);
  });

  it("authenticated user A does NOT match the anon-only policy → sees nothing", async () => {
    // warpbase requires the policy's role list to include the caller's role.
    // 'authenticated' is not in ['anon'], so A is denied-by-default here.
    const { data, error } = await asA.from(T_PUBLIC).select("*");
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("anon insert is denied — there is no INSERT policy for anon (42501)", async () => {
    const before = await rawCount(T_PUBLIC);
    const { data, error } = await anon
      .from(T_PUBLIC)
      .insert({ title: "anon-write", user_id: null })
      .select();
    expect(data).toBeNull();
    expect(error).not.toBeNull();
    expect(error!.code).toBe("42501");
    expect(await rawCount(T_PUBLIC)).toBe(before);
  });

  it("service_role still bypasses and sees everything", async () => {
    const { data, error } = await svc.from(T_PUBLIC).select("*");
    expect(error).toBeNull();
    expect(data).toHaveLength(2);
  });
});

// ===========================================================================
// crls_deny — RLS on, no policies → deny-by-default
// ===========================================================================
describe("crls_deny: deny-by-default (RLS on, zero policies)", () => {
  it("authenticated read returns [] (no SELECT policy)", async () => {
    const { data, error } = await asA.from(T_DENY).select("*");
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("the other authenticated user also sees [] ", async () => {
    const { data, error } = await asB.from(T_DENY).select("*");
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("anon read returns []", async () => {
    const { data, error } = await anon.from(T_DENY).select("*");
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("insert is denied (42501) and nothing is written", async () => {
    const before = await rawCount(T_DENY);
    const { data, error } = await asA
      .from(T_DENY)
      .insert({ title: "deny-insert", user_id: userA.id })
      .select();
    expect(data).toBeNull();
    expect(error).not.toBeNull();
    expect(error!.code).toBe("42501");
    expect(await rawCount(T_DENY)).toBe(before);
  });

  it("update affects 0 rows (USING denies all)", async () => {
    const { data, error } = await asA.from(T_DENY).update({ done: 1 }).neq("title", "").select();
    expect(error).toBeNull();
    expect(data).toEqual([]);
    expect(await rawCount(T_DENY, "done = 1")).toBe(0);
  });

  it("delete affects 0 rows (USING denies all)", async () => {
    const before = await rawCount(T_DENY);
    const { data, error } = await asA.from(T_DENY).delete().neq("title", "").select();
    expect(error).toBeNull();
    expect(data).toEqual([]);
    expect(await rawCount(T_DENY)).toBe(before);
  });

  it("service_role bypasses deny-by-default and reads everything", async () => {
    const { data, error } = await svc.from(T_DENY).select("*");
    expect(error).toBeNull();
    expect(data).toHaveLength(2);
  });

  it("service_role can insert and delete on a deny-by-default table", async () => {
    const ins = await svc.from(T_DENY).insert({ title: "svc-deny", user_id: null }).select();
    expect(ins.error).toBeNull();
    expect(ins.data).toHaveLength(1);
    const del = await svc.from(T_DENY).delete().eq("title", "svc-deny").select();
    expect(del.error).toBeNull();
    expect(del.data).toHaveLength(1);
  });
});

// ===========================================================================
// crls_rolechk — auth.role() expression
// ===========================================================================
describe("crls_rolechk: auth.role() predicate", () => {
  it("authenticated user matches auth.role() = 'authenticated' and reads the row", async () => {
    const { data, error } = await asA.from(T_ROLECHK).select("*");
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    expect((data as { title: string }[])[0]!.title).toBe("role-gated");
  });

  it("anon is denied (not in the policy's role list and would fail the predicate)", async () => {
    const { data, error } = await anon.from(T_ROLECHK).select("*");
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });
});

// ===========================================================================
// count + RLS — exact count reflects the RLS-filtered set
// ===========================================================================
describe("RLS interacts correctly with count=exact", () => {
  it("count for user A reflects only A's visible rows in crls_owned", async () => {
    const { count, error } = await asA
      .from(T_OWNED)
      .select("*", { count: "exact", head: true });
    expect(error).toBeNull();
    expect(count).toBe(2);
  });

  it("count for service_role reflects all rows in crls_owned", async () => {
    const { count, error } = await svc
      .from(T_OWNED)
      .select("*", { count: "exact", head: true });
    expect(error).toBeNull();
    expect(count).toBe(3);
  });

  it("count for anon on a deny-by-default table is 0", async () => {
    const { count, error } = await anon
      .from(T_DENY)
      .select("*", { count: "exact", head: true });
    expect(error).toBeNull();
    expect(count).toBe(0);
  });
});

// ===========================================================================
// .single() / .maybeSingle() under RLS — invisible rows behave as not-found
// ===========================================================================
describe(".single()/.maybeSingle() under RLS", () => {
  it("A selecting B's row with .single() returns PGRST116 (no rows visible)", async () => {
    const { data, error } = await asA.from(T_OWNED).select("*").eq("title", "B-one").single();
    expect(data).toBeNull();
    expect(error).not.toBeNull();
    expect(error!.code).toBe("PGRST116");
  });

  it("A selecting B's row with .maybeSingle() returns null data and no error", async () => {
    const { data, error } = await asA
      .from(T_OWNED)
      .select("*")
      .eq("title", "B-one")
      .maybeSingle();
    expect(error).toBeNull();
    expect(data).toBeNull();
  });

  it("A selecting their own row with .single() succeeds", async () => {
    const { data, error } = await asA.from(T_OWNED).select("title").eq("title", "A-one").single();
    expect(error).toBeNull();
    expect((data as { title: string }).title).toBe("A-one");
  });
});

// ===========================================================================
// Cross-user isolation summary — A and B never leak into each other
// ===========================================================================
describe("cross-user isolation", () => {
  it("A and B observe disjoint row sets on crls_owned (no overlap)", async () => {
    const a = await asA.from(T_OWNED).select("id");
    const b = await asB.from(T_OWNED).select("id");
    expect(a.error).toBeNull();
    expect(b.error).toBeNull();
    const aIds = new Set((a.data as { id: number }[]).map((r) => r.id));
    const bIds = (b.data as { id: number }[]).map((r) => r.id);
    expect(bIds.some((id) => aIds.has(id))).toBe(false);
  });

  it("B cannot delete A's rows (USING filters them out)", async () => {
    const before = await rawCount(T_OWNED, "user_id = ?", [userA.id]);
    const { data, error } = await asB.from(T_OWNED).delete().eq("user_id", userA.id).select();
    expect(error).toBeNull();
    expect(data).toEqual([]);
    expect(await rawCount(T_OWNED, "user_id = ?", [userA.id])).toBe(before);
  });
});
