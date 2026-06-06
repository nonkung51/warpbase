// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// M6 contract tests: or() logic, embedded resources (FK joins), and rpc().

import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { makeClient } from "../harness/supabase";
import { createTable, resetTable } from "../harness/seed";

beforeAll(async () => {
  await createTable("items");
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS authors (id TEXT PRIMARY KEY, name TEXT)").run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS books (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       title TEXT,
       author_id TEXT REFERENCES authors(id)
     )`,
  ).run();
});

describe("M6 — or() boolean logic", () => {
  it("matches an OR of conditions", async () => {
    await resetTable("items");
    const supabase = await makeClient();
    await supabase.from("items").insert([
      { title: "a", priority: 1 },
      { title: "b", priority: 2 },
      { title: "c", priority: 3 },
    ]);
    const { data, error } = await supabase
      .from("items")
      .select("title")
      .or("priority.eq.1,priority.eq.3")
      .order("title");
    expect(error).toBeNull();
    expect(data).toEqual([{ title: "a" }, { title: "c" }]);
  });
});

describe("M6 — embedded resources (FK joins)", () => {
  beforeAll(async () => {
    await env.DB.prepare("DELETE FROM books").run();
    await env.DB.prepare("DELETE FROM authors").run();
    await env.DB.prepare("INSERT INTO authors (id, name) VALUES ('a1','Ada'),('a2','Alan')").run();
    await env.DB.prepare(
      "INSERT INTO books (title, author_id) VALUES ('B1','a1'),('B2','a1'),('B3','a2')",
    ).run();
  });

  it("embeds a many-to-one parent (book → author)", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from("books")
      .select("title, author:authors(name)")
      .order("title");
    expect(error).toBeNull();
    expect(data).toEqual([
      { title: "B1", author: { name: "Ada" } },
      { title: "B2", author: { name: "Ada" } },
      { title: "B3", author: { name: "Alan" } },
    ]);
  });

  it("embeds a one-to-many child (author → books)", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase
      .from("authors")
      .select("name, books(title)")
      .eq("id", "a1")
      .single();
    expect(error).toBeNull();
    expect(data!.name).toBe("Ada");
    expect((data!.books as { title: string }[]).map((b) => b.title).sort()).toEqual(["B1", "B2"]);
  });
});

describe("M6 — rpc() is unsupported (SQLite has no SQL functions)", () => {
  it("any rpc call returns PostgREST's PGRST202 'function not found'", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.rpc("add", { a: 2, b: 3 });
    expect(data).toBeNull();
    expect(error).not.toBeNull();
    // Indistinguishable from a Supabase project that never declared the function.
    expect(error!.code).toBe("PGRST202");
  });
});
