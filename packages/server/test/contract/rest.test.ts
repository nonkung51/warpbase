// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// M2 contract tests: drive the real supabase-js postgrest client against warpbase.

import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { makeClient } from "../harness/supabase";
import { createTable, resetTable } from "../harness/seed";

beforeAll(() => createTable("todos"));
beforeEach(() => resetTable("todos"));

describe("M2 rest — via supabase-js", () => {
  it("inserts and returns the row with .select()", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from("todos")
      .insert({ title: "buy milk", priority: 2 })
      .select()
      .single();
    expect(error).toBeNull();
    expect(data).toMatchObject({ title: "buy milk", priority: 2, done: 0 });
    expect(data!.id).toBeGreaterThan(0);
  });

  it("insert without .select() returns no data but succeeds", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.from("todos").insert({ title: "no return" });
    expect(error).toBeNull();
    expect(data).toBeNull();
  });

  it("filters, orders, and limits", async () => {
    const supabase = await makeClient();
    await supabase.from("todos").insert([
      { title: "a", priority: 1 },
      { title: "b", priority: 3 },
      { title: "c", priority: 2 },
    ]);

    const { data, error } = await supabase
      .from("todos")
      .select("title, priority")
      .gte("priority", 2)
      .order("priority", { ascending: false });

    expect(error).toBeNull();
    expect(data).toEqual([
      { title: "b", priority: 3 },
      { title: "c", priority: 2 },
    ]);
  });

  it("supports in, eq and limit", async () => {
    const supabase = await makeClient();
    await supabase.from("todos").insert([
      { title: "x", priority: 1 },
      { title: "y", priority: 2 },
      { title: "z", priority: 3 },
    ]);
    const { data } = await supabase
      .from("todos")
      .select("title")
      .in("priority", [1, 3])
      .order("title")
      .limit(1);
    expect(data).toEqual([{ title: "x" }]);
  });

  it("updates matching rows", async () => {
    const supabase = await makeClient();
    await supabase.from("todos").insert({ title: "wip", done: false });
    const { data, error } = await supabase
      .from("todos")
      .update({ done: true })
      .eq("title", "wip")
      .select()
      .single();
    expect(error).toBeNull();
    expect(data!.done).toBe(1);
  });

  it("deletes matching rows", async () => {
    const supabase = await makeClient();
    await supabase.from("todos").insert([{ title: "keep" }, { title: "drop" }]);
    await supabase.from("todos").delete().eq("title", "drop");
    const { data } = await supabase.from("todos").select("title");
    expect(data).toEqual([{ title: "keep" }]);
  });

  it("returns an exact count", async () => {
    const supabase = await makeClient();
    await supabase.from("todos").insert([{ title: "1" }, { title: "2" }, { title: "3" }]);
    const { count, error } = await supabase
      .from("todos")
      .select("*", { count: "exact", head: true });
    expect(error).toBeNull();
    expect(count).toBe(3);
  });
});
