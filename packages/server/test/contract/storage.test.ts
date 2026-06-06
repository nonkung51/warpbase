// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// M5 storage tests: drive the real supabase.storage client against warpbase
// (R2-backed bytes, D1 metadata).

import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { makeClient } from "../harness/supabase";

async function authedClient(email: string) {
  const anon = await makeClient();
  const { data } = await anon.auth.signUp({ email, password: "password-12345" });
  return makeClient(data.session!.access_token);
}

describe.skip("M5 storage — via supabase.storage", () => {
  it("creates a bucket and lists it", async () => {
    const supabase = await authedClient("storage-a@example.com");
    const { error } = await supabase.storage.createBucket("avatars", { public: true });
    expect(error).toBeNull();
    const { data } = await supabase.storage.listBuckets();
    expect(data!.map((b) => b.id)).toContain("avatars");
  });

  it("uploads, downloads, lists, and removes an object", async () => {
    const supabase = await authedClient("storage-b@example.com");
    await supabase.storage.createBucket("docs", { public: true });

    const body = new Blob(["hello warpbase"], { type: "text/plain" });
    const up = await supabase.storage.from("docs").upload("greeting.txt", body);
    expect(up.error).toBeNull();

    const dl = await supabase.storage.from("docs").download("greeting.txt");
    expect(dl.error).toBeNull();
    expect(await dl.data!.text()).toBe("hello warpbase");

    const list = await supabase.storage.from("docs").list();
    expect(list.data!.map((o) => o.name)).toContain("greeting.txt");

    const rm = await supabase.storage.from("docs").remove(["greeting.txt"]);
    expect(rm.error).toBeNull();
    const after = await supabase.storage.from("docs").download("greeting.txt");
    expect(after.error).not.toBeNull();
  });

  it("serves a working signed URL for a private object", async () => {
    const supabase = await authedClient("storage-c@example.com");
    await supabase.storage.createBucket("private", { public: false });
    await supabase.storage.from("private").upload("secret.txt", new Blob(["classified"]));

    const { data, error } = await supabase.storage.from("private").createSignedUrl("secret.txt", 60);
    expect(error).toBeNull();
    expect(data!.signedUrl).toContain("token=");

    const res = await SELF.fetch(data!.signedUrl);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("classified");
  });

  it("blocks anonymous download from a private bucket", async () => {
    const owner = await authedClient("storage-d@example.com");
    await owner.storage.createBucket("vault", { public: false });
    await owner.storage.from("vault").upload("note.txt", new Blob(["psst"]));

    const anon = await makeClient();
    const { error } = await anon.storage.from("vault").download("note.txt");
    expect(error).not.toBeNull();
  });
});
