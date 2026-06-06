// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// supabase-js compatibility CONTRACT tests for STORAGE (`supabase.storage`,
// R2-backed bytes + D1 metadata). Every assertion drives the real, unmodified
// @supabase/storage-js client (bundled in @supabase/supabase-js) against the
// warpbase Worker running inside Miniflare.
//
// Shared-state rules for this file:
//   * bucket names are prefixed "cs-"
//   * signup emails end with "-cstorage@example.com"
//   * we clean up our own buckets in beforeAll so reruns are deterministic.

import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { serviceKey, signUp } from "../../harness/auth";
import { makeClient } from "../../harness/supabase";

// All bucket ids this file might create — dropped before the run so the suite
// is deterministic on reruns against a shared D1 (isolatedStorage:false).
const BUCKETS = [
  "cs-pub",
  "cs-priv",
  "cs-list",
  "cs-empty",
  "cs-del",
  "cs-ct",
  "cs-dup",
  "cs-update",
  "cs-rm",
  "cs-signed",
  "cs-cross",
  "cs-getbucket",
  "cs-publicurl",
  "cs-missing",
  "cs-anon",
] as const;

/** Drop every cs-* bucket + its objects from D1. (Storage/R2 is shelved in the
 *  MVP, so there are no R2 bytes to purge — only the D1 metadata rows.) */
async function nukeBuckets(): Promise<void> {
  for (const b of BUCKETS) {
    await env.DB.prepare("DELETE FROM storage_objects WHERE bucket_id = ?")
      .bind(b)
      .run();
    await env.DB.prepare("DELETE FROM storage_buckets WHERE id = ?")
      .bind(b)
      .run();
  }
}

// One owner identity is enough for most cases; a second proves cross-user access.
let owner: { id: string; token: string };
let other: { id: string; token: string };
let svc: string;

beforeAll(async () => {
  await nukeBuckets();
  owner = await signUp(`owner-cstorage@example.com`);
  other = await signUp(`other-cstorage@example.com`);
  svc = await serviceKey();
});

describe.skip("storage compat — buckets", () => {
  it("createBucket (public) returns { name } and no error", async () => {
    const sb = await makeClient(owner.token);
    const { data, error } = await sb.storage.createBucket("cs-pub", {
      public: true,
    });
    expect(error).toBeNull();
    expect(data).toEqual({ name: "cs-pub" });
  });

  it("createBucket (private) returns { name } and no error", async () => {
    const sb = await makeClient(owner.token);
    const { data, error } = await sb.storage.createBucket("cs-priv", {
      public: false,
    });
    expect(error).toBeNull();
    expect(data?.name).toBe("cs-priv");
  });

  it("getBucket reports the public flag for a public bucket", async () => {
    const sb = await makeClient(owner.token);
    const { data, error } = await sb.storage.getBucket("cs-pub");
    expect(error).toBeNull();
    expect(data?.id).toBe("cs-pub");
    expect(data?.name).toBe("cs-pub");
    expect(data?.public).toBe(true);
  });

  it("getBucket reports public:false for a private bucket", async () => {
    const sb = await makeClient(owner.token);
    const { data, error } = await sb.storage.getBucket("cs-priv");
    expect(error).toBeNull();
    expect(data?.public).toBe(false);
  });

  it("getBucket on a missing bucket returns a StorageApiError", async () => {
    const sb = await makeClient(owner.token);
    const { data, error } = await sb.storage.getBucket("cs-getbucket-nope");
    expect(data).toBeNull();
    expect(error).not.toBeNull();
    // warpbase returns 404 "Bucket not found"; storage-js surfaces the message.
    expect(error?.message).toMatch(/not found/i);
  });

  it("listBuckets includes created buckets with their public flag", async () => {
    const sb = await makeClient(owner.token);
    const { data, error } = await sb.storage.listBuckets();
    expect(error).toBeNull();
    const byId = new Map((data ?? []).map((b) => [b.id, b]));
    expect(byId.has("cs-pub")).toBe(true);
    expect(byId.has("cs-priv")).toBe(true);
    expect(byId.get("cs-pub")?.public).toBe(true);
    expect(byId.get("cs-priv")?.public).toBe(false);
  });

  it("createBucket twice for the same id returns an error", async () => {
    const sb = await makeClient(owner.token);
    await sb.storage.createBucket("cs-dup", { public: true });
    const { data, error } = await sb.storage.createBucket("cs-dup", {
      public: true,
    });
    // DIVERGENCE: warpbase lets the UNIQUE constraint bubble up as a generic
    // 500 PGRST500 rather than Supabase's 400 "Duplicate"/"already exists".
    // We only assert that it IS surfaced as an error (drop-in clients branch on
    // `error` being truthy).
    expect(data).toBeNull();
    expect(error).not.toBeNull();
  });

  it("deleteBucket removes the bucket from listBuckets", async () => {
    const sb = await makeClient(owner.token);
    await sb.storage.createBucket("cs-del", { public: true });
    const { error: delErr } = await sb.storage.deleteBucket("cs-del");
    expect(delErr).toBeNull();
    const { data } = await sb.storage.listBuckets();
    expect((data ?? []).map((b) => b.id)).not.toContain("cs-del");
    // getBucket on the now-deleted bucket should error.
    const { error: getErr } = await sb.storage.getBucket("cs-del");
    expect(getErr).not.toBeNull();
  });

  it("emptyBucket removes all objects but keeps the bucket", async () => {
    const sb = await makeClient(owner.token);
    await sb.storage.createBucket("cs-empty", { public: true });
    const from = sb.storage.from("cs-empty");
    await from.upload("a.txt", new Blob(["a"], { type: "text/plain" }));
    await from.upload("b.txt", new Blob(["b"], { type: "text/plain" }));

    const before = await from.list();
    expect((before.data ?? []).length).toBe(2);

    const { error } = await sb.storage.emptyBucket("cs-empty");
    expect(error).toBeNull();

    const after = await from.list();
    expect(after.error).toBeNull();
    expect((after.data ?? []).length).toBe(0);

    // The bucket itself still exists.
    const { error: getErr } = await sb.storage.getBucket("cs-empty");
    expect(getErr).toBeNull();
  });
});

describe.skip("storage compat — upload / download / content-type", () => {
  it("upload a Blob then download → text round-trips", async () => {
    const sb = await makeClient(owner.token);
    await sb.storage.createBucket("cs-ct", { public: true });
    const from = sb.storage.from("cs-ct");

    const up = await from.upload(
      "hello.txt",
      new Blob(["hello warpbase"], { type: "text/plain" }),
    );
    expect(up.error).toBeNull();
    // storage-js maps the server's { Id, Key } to { id, fullPath } + path.
    expect(up.data?.path).toBe("hello.txt");
    expect(up.data?.fullPath).toBe("cs-ct/hello.txt");
    expect(typeof up.data?.id).toBe("string");

    const dl = await from.download("hello.txt");
    expect(dl.error).toBeNull();
    expect(await dl.data!.text()).toBe("hello warpbase");
  });

  it("content-type is preserved on download (blob.type)", async () => {
    const sb = await makeClient(owner.token);
    const from = sb.storage.from("cs-ct");
    await from.upload(
      "data.json",
      new Blob([JSON.stringify({ ok: 1 })], { type: "application/json" }),
      { upsert: true },
    );
    const dl = await from.download("data.json");
    expect(dl.error).toBeNull();
    // The Blob's type comes from the response Content-Type header.
    expect(dl.data!.type).toContain("application/json");
  });

  it("content-type is preserved on a raw fetch of a public object", async () => {
    const sb = await makeClient(owner.token);
    const from = sb.storage.from("cs-ct");
    await from.upload("pic.bin", new Blob([new Uint8Array([1, 2, 3, 4])], {
      type: "image/png",
    }), { upsert: true });

    const { data } = sb.storage.from("cs-ct").getPublicUrl("pic.bin");
    const res = await SELF.fetch(data.publicUrl);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("image/png");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(Array.from(bytes)).toEqual([1, 2, 3, 4]);
  });

  it("binary bytes survive an upload/download round-trip", async () => {
    const sb = await makeClient(owner.token);
    const from = sb.storage.from("cs-ct");
    const payload = new Uint8Array([0, 255, 128, 7, 42, 0, 9]);
    await from.upload("raw.bin", new Blob([payload], {
      type: "application/octet-stream",
    }), { upsert: true });
    const dl = await from.download("raw.bin");
    expect(dl.error).toBeNull();
    const got = new Uint8Array(await dl.data!.arrayBuffer());
    expect(Array.from(got)).toEqual(Array.from(payload));
  });

  it("download a non-existent object → error", async () => {
    const sb = await makeClient(owner.token);
    const from = sb.storage.from("cs-ct");
    const { data, error } = await from.download("does-not-exist.txt");
    expect(data).toBeNull();
    expect(error).not.toBeNull();
    expect(error?.message).toMatch(/not found/i);
  });

  it("download from a non-existent bucket → error", async () => {
    const sb = await makeClient(owner.token);
    const { data, error } = await sb.storage
      .from("cs-missing")
      .download("x.txt");
    expect(data).toBeNull();
    expect(error).not.toBeNull();
  });
});

describe.skip("storage compat — upsert / update semantics", () => {
  it("duplicate upload without upsert → error", async () => {
    const sb = await makeClient(owner.token);
    await sb.storage.createBucket("cs-dup", { public: true }).catch(() => {});
    const from = sb.storage.from("cs-dup");
    const first = await from.upload("dup.txt", new Blob(["one"]));
    expect(first.error).toBeNull();

    const second = await from.upload("dup.txt", new Blob(["two"]));
    expect(second.data).toBeNull();
    expect(second.error).not.toBeNull();
    // warpbase: 409 "The resource already exists".
    expect(second.error?.message).toMatch(/already exists/i);
  });

  it("upload with { upsert: true } overwrites the existing object", async () => {
    const sb = await makeClient(owner.token);
    const from = sb.storage.from("cs-dup");
    const { error } = await from.upload(
      "dup.txt",
      new Blob(["overwritten"], { type: "text/plain" }),
      { upsert: true },
    );
    expect(error).toBeNull();
    const dl = await from.download("dup.txt");
    expect(await dl.data!.text()).toBe("overwritten");
  });

  it("update() (PUT) overwrites an existing object", async () => {
    const sb = await makeClient(owner.token);
    await sb.storage.createBucket("cs-update", { public: true });
    const from = sb.storage.from("cs-update");
    await from.upload("u.txt", new Blob(["v1"], { type: "text/plain" }));

    const { data, error } = await from.update(
      "u.txt",
      new Blob(["v2"], { type: "text/plain" }),
    );
    expect(error).toBeNull();
    expect(data?.path).toBe("u.txt");

    const dl = await from.download("u.txt");
    expect(await dl.data!.text()).toBe("v2");
  });

  it("update() on a brand-new path also creates it (warpbase upserts)", async () => {
    const sb = await makeClient(owner.token);
    const from = sb.storage.from("cs-update");
    // update() sends PUT, which warpbase treats as an upsert; there is no prior
    // object here, so it inserts. (Supabase's update() on a missing key 404s —
    // recorded as a divergence in suspectedGaps.)
    const { error } = await from.update(
      "fresh-via-update.txt",
      new Blob(["created"], { type: "text/plain" }),
    );
    expect(error).toBeNull();
    const dl = await from.download("fresh-via-update.txt");
    expect(await dl.data!.text()).toBe("created");
  });
});

describe.skip("storage compat — list", () => {
  beforeAll(async () => {
    const sb = await makeClient(owner.token);
    await sb.storage.createBucket("cs-list", { public: true });
    const from = sb.storage.from("cs-list");
    // Names chosen so a prefix filters a strict subset.
    await from.upload("alpha.txt", new Blob(["a"]), { upsert: true });
    await from.upload("alpine.txt", new Blob(["a"]), { upsert: true });
    await from.upload("beta.txt", new Blob(["b"]), { upsert: true });
  });

  it("list() with no prefix returns every object", async () => {
    const sb = await makeClient(owner.token);
    const { data, error } = await sb.storage.from("cs-list").list();
    expect(error).toBeNull();
    const names = (data ?? []).map((o) => o.name).sort();
    expect(names).toEqual(["alpha.txt", "alpine.txt", "beta.txt"]);
  });

  it("list() entries expose name/id/metadata", async () => {
    const sb = await makeClient(owner.token);
    const { data } = await sb.storage.from("cs-list").list();
    const entry = (data ?? []).find((o) => o.name === "alpha.txt");
    expect(entry).toBeTruthy();
    expect(typeof entry?.id).toBe("string");
    // metadata carries the size/mimetype warpbase stored.
    expect((entry?.metadata as Record<string, unknown>)?.size).toBeDefined();
  });

  it("list(prefix) filters to matching names", async () => {
    const sb = await makeClient(owner.token);
    // DIVERGENCE: warpbase treats the path arg as a raw LIKE-prefix on the full
    // object name (no folder semantics), so "alp" matches alpha.txt/alpine.txt.
    // Supabase would treat "alp" as a folder and return [] here. We assert
    // warpbase's actual prefix-match behavior.
    const { data, error } = await sb.storage.from("cs-list").list("alp");
    expect(error).toBeNull();
    const names = (data ?? []).map((o) => o.name).sort();
    expect(names).toEqual(["alpha.txt", "alpine.txt"]);
  });

  it("list with limit caps the number of rows", async () => {
    const sb = await makeClient(owner.token);
    const { data, error } = await sb.storage
      .from("cs-list")
      .list("", { limit: 1 });
    expect(error).toBeNull();
    expect((data ?? []).length).toBe(1);
  });

  it("list with offset paginates", async () => {
    const sb = await makeClient(owner.token);
    const page1 = await sb.storage
      .from("cs-list")
      .list("", { limit: 2, offset: 0 });
    const page2 = await sb.storage
      .from("cs-list")
      .list("", { limit: 2, offset: 2 });
    expect((page1.data ?? []).length).toBe(2);
    expect((page2.data ?? []).length).toBe(1);
    const all = [
      ...(page1.data ?? []).map((o) => o.name),
      ...(page2.data ?? []).map((o) => o.name),
    ].sort();
    expect(all).toEqual(["alpha.txt", "alpine.txt", "beta.txt"]);
  });

  it("list of an empty bucket returns []", async () => {
    const sb = await makeClient(owner.token);
    await sb.storage.createBucket("cs-anon", { public: true });
    const { data, error } = await sb.storage.from("cs-anon").list();
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });
});

describe.skip("storage compat — remove", () => {
  beforeAll(async () => {
    const sb = await makeClient(owner.token);
    await sb.storage.createBucket("cs-rm", { public: true });
    const from = sb.storage.from("cs-rm");
    await from.upload("one.txt", new Blob(["1"]), { upsert: true });
    await from.upload("two.txt", new Blob(["2"]), { upsert: true });
    await from.upload("three.txt", new Blob(["3"]), { upsert: true });
  });

  it("remove a single object (array of one path)", async () => {
    const sb = await makeClient(owner.token);
    const from = sb.storage.from("cs-rm");
    const { data, error } = await from.remove(["one.txt"]);
    expect(error).toBeNull();
    // Server returns the removed rows; client surfaces them.
    expect((data ?? []).map((r) => r.name)).toContain("one.txt");
    const dl = await from.download("one.txt");
    expect(dl.error).not.toBeNull();
  });

  it("remove multiple objects at once", async () => {
    const sb = await makeClient(owner.token);
    const from = sb.storage.from("cs-rm");
    const { data, error } = await from.remove(["two.txt", "three.txt"]);
    expect(error).toBeNull();
    expect((data ?? []).map((r) => r.name).sort()).toEqual([
      "three.txt",
      "two.txt",
    ]);
    const list = await from.list();
    expect((list.data ?? []).length).toBe(0);
  });

  it("remove of a non-existent path is a no-op (empty result, no error)", async () => {
    const sb = await makeClient(owner.token);
    const from = sb.storage.from("cs-rm");
    const { data, error } = await from.remove(["ghost.txt"]);
    // warpbase skips unknown paths and returns []; Supabase behaves similarly.
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });
});

describe.skip("storage compat — public URL", () => {
  it("getPublicUrl returns a string containing /object/public/", async () => {
    const sb = await makeClient(owner.token);
    await sb.storage.createBucket("cs-publicurl", { public: true });
    await sb.storage
      .from("cs-publicurl")
      .upload("p.txt", new Blob(["pubbytes"], { type: "text/plain" }), {
        upsert: true,
      });

    const { data } = sb.storage.from("cs-publicurl").getPublicUrl("p.txt");
    expect(typeof data.publicUrl).toBe("string");
    expect(data.publicUrl).toContain("/object/public/");
    expect(data.publicUrl).toContain("cs-publicurl/p.txt");
  });

  it("the public URL actually serves the bytes", async () => {
    const sb = await makeClient(owner.token);
    const { data } = sb.storage.from("cs-publicurl").getPublicUrl("p.txt");
    const res = await SELF.fetch(data.publicUrl);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("pubbytes");
  });
});

describe.skip("storage compat — signed URL", () => {
  beforeAll(async () => {
    const sb = await makeClient(owner.token);
    await sb.storage.createBucket("cs-signed", { public: false });
    await sb.storage
      .from("cs-signed")
      .upload("secret.txt", new Blob(["classified"], { type: "text/plain" }), {
        upsert: true,
      });
  });

  it("createSignedUrl returns a signedUrl containing token=", async () => {
    const sb = await makeClient(owner.token);
    const { data, error } = await sb.storage
      .from("cs-signed")
      .createSignedUrl("secret.txt", 60);
    expect(error).toBeNull();
    expect(typeof data?.signedUrl).toBe("string");
    expect(data!.signedUrl).toContain("token=");
    expect(data!.signedUrl).toContain("/object/sign/");
  });

  it("fetching the signed URL returns 200 with the bytes", async () => {
    const sb = await makeClient(owner.token);
    const { data } = await sb.storage
      .from("cs-signed")
      .createSignedUrl("secret.txt", 60);
    const res = await SELF.fetch(data!.signedUrl);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("classified");
  });

  it("a signed URL with a tampered token is rejected", async () => {
    const sb = await makeClient(owner.token);
    const { data } = await sb.storage
      .from("cs-signed")
      .createSignedUrl("secret.txt", 60);
    const tampered = data!.signedUrl.replace(/token=.*/, "token=not-a-jwt");
    const res = await SELF.fetch(tampered);
    expect(res.status).toBe(401);
  });

  it("createSignedUrl for a non-existent bucket errors", async () => {
    const sb = await makeClient(owner.token);
    const { data, error } = await sb.storage
      .from("cs-missing")
      .createSignedUrl("x.txt", 60);
    expect(data).toBeNull();
    expect(error).not.toBeNull();
  });
});

describe.skip("storage compat — private bucket access control", () => {
  beforeAll(async () => {
    const sb = await makeClient(owner.token);
    await sb.storage.createBucket("cs-priv", { public: false }).catch(() => {});
    await sb.storage
      .from("cs-priv")
      .upload("note.txt", new Blob(["psst"], { type: "text/plain" }), {
        upsert: true,
      });
  });

  it("anon download from a private bucket → error", async () => {
    const anon = await makeClient(); // no user token → role 'anon', no userId
    const { data, error } = await anon.storage
      .from("cs-priv")
      .download("note.txt");
    expect(data).toBeNull();
    expect(error).not.toBeNull();
  });

  it("owner download from a private bucket → ok", async () => {
    const sb = await makeClient(owner.token);
    const { data, error } = await sb.storage
      .from("cs-priv")
      .download("note.txt");
    expect(error).toBeNull();
    expect(await data!.text()).toBe("psst");
  });

  it("a signed URL grants access to the private object", async () => {
    const sb = await makeClient(owner.token);
    const { data, error } = await sb.storage
      .from("cs-priv")
      .createSignedUrl("note.txt", 60);
    expect(error).toBeNull();
    const res = await SELF.fetch(data!.signedUrl);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("psst");
  });

  it("raw anon fetch of the private /object route is unauthorized (401)", async () => {
    // Hitting the non-public object route with no credentials must be blocked.
    const res = await SELF.fetch(
      "https://warpbase.test/storage/v1/object/cs-priv/note.txt",
    );
    expect(res.status).toBe(401);
  });

  it("a DIFFERENT authenticated user can still download (ownership not enforced on read)", async () => {
    // DIVERGENCE: warpbase only checks that the caller is authenticated, not
    // that they OWN the object. Supabase would deny this under per-object RLS.
    const stranger = await makeClient(other.token);
    const { data, error } = await stranger.storage
      .from("cs-priv")
      .download("note.txt");
    expect(error).toBeNull();
    expect(await data!.text()).toBe("psst");
  });

  it("a different user cannot remove another user's object (403)", async () => {
    const sb = await makeClient(owner.token);
    await sb.storage.createBucket("cs-cross", { public: false });
    await sb.storage
      .from("cs-cross")
      .upload("mine.txt", new Blob(["mine"]), { upsert: true });

    const stranger = await makeClient(other.token);
    const { data, error } = await stranger.storage
      .from("cs-cross")
      .remove(["mine.txt"]);
    // warpbase: owner mismatch → 403 Forbidden.
    expect(data).toBeNull();
    expect(error).not.toBeNull();
    // The object should still be downloadable by the owner afterwards.
    const dl = await sb.storage.from("cs-cross").download("mine.txt");
    expect(dl.error).toBeNull();
  });
});

describe.skip("storage compat — upload requires auth", () => {
  it("anon upload is rejected (uploads require a user)", async () => {
    const sb = await makeClient(owner.token);
    await sb.storage.createBucket("cs-anon", { public: true }).catch(() => {});

    const anon = await makeClient();
    const { data, error } = await anon.storage
      .from("cs-anon")
      .upload("nope.txt", new Blob(["x"]));
    expect(data).toBeNull();
    expect(error).not.toBeNull();
  });

  it("service_role can upload and download", async () => {
    const sb = await makeClient(svc);
    await sb.storage.createBucket("cs-anon", { public: true }).catch(() => {});
    const from = sb.storage.from("cs-anon");
    const up = await from.upload(
      "svc.txt",
      new Blob(["service"], { type: "text/plain" }),
      { upsert: true },
    );
    expect(up.error).toBeNull();
    const dl = await from.download("svc.txt");
    expect(await dl.data!.text()).toBe("service");
  });
});
