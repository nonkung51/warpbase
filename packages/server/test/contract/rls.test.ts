// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// M3 contract tests — the MVP definition of done. With an owner-based RLS policy,
// the real supabase-js client for user A must not see or mutate user B's rows.

import { beforeAll, describe, expect, it } from "vitest";
import { makeClient } from "../harness/supabase";
import { addPolicy, createTable, enableRls } from "../harness/seed";

const TABLE = "secured";

interface Identity {
  id: string;
  token: string;
}

async function signUp(email: string): Promise<Identity> {
  const anon = await makeClient();
  const { data, error } = await anon.auth.signUp({ email, password: "password-12345" });
  if (error) throw error;
  return { id: data.user!.id, token: data.session!.access_token };
}

beforeAll(async () => {
  await createTable(TABLE);
  await enableRls(TABLE);
  await addPolicy({
    table: TABLE,
    name: "owner_all",
    command: "ALL",
    roles: ["authenticated"],
    using: "user_id = auth.uid()",
    check: "user_id = auth.uid()",
  });
});

describe("M3 RLS — owner isolation via supabase-js", () => {
  it("isolates reads, blocks cross-user writes, and denies anon", async () => {
    const alice = await signUp("alice-rls@example.com");
    const bob = await signUp("bob-rls@example.com");
    const aClient = await makeClient(alice.token);
    const bClient = await makeClient(bob.token);

    // Each user inserts their own row.
    const aIns = await aClient.from(TABLE).insert({ title: "alice task", user_id: alice.id }).select().single();
    expect(aIns.error).toBeNull();
    const bIns = await bClient.from(TABLE).insert({ title: "bob task", user_id: bob.id }).select().single();
    expect(bIns.error).toBeNull();

    // Reads are isolated: each sees only their own row.
    const aRead = await aClient.from(TABLE).select("title, user_id");
    expect(aRead.error).toBeNull();
    expect(aRead.data).toEqual([{ title: "alice task", user_id: alice.id }]);

    const bRead = await bClient.from(TABLE).select("title, user_id");
    expect(bRead.data).toEqual([{ title: "bob task", user_id: bob.id }]);

    // Alice cannot update Bob's row — the WHERE predicate excludes it (0 rows).
    const crossUpdate = await aClient
      .from(TABLE)
      .update({ title: "hacked" })
      .eq("user_id", bob.id)
      .select();
    expect(crossUpdate.error).toBeNull();
    expect(crossUpdate.data).toEqual([]);

    // Bob's row is unchanged.
    const bobAfter = await bClient.from(TABLE).select("title").single();
    expect(bobAfter.data!.title).toBe("bob task");

    // Alice cannot insert a row owned by Bob — WITH CHECK rejects it.
    const forge = await aClient.from(TABLE).insert({ title: "forged", user_id: bob.id }).select();
    expect(forge.error).not.toBeNull();
    expect(forge.error!.code).toBe("42501");

    // Alice cannot delete Bob's row.
    await aClient.from(TABLE).delete().eq("user_id", bob.id);
    const bobStillThere = await bClient.from(TABLE).select("title");
    expect(bobStillThere.data).toEqual([{ title: "bob task" }]);

    // An anonymous client sees nothing (no policy grants the anon role).
    const anon = await makeClient();
    const anonRead = await anon.from(TABLE).select("title");
    expect(anonRead.data).toEqual([]);
  });
});
