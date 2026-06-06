// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// M1 contract tests: drive the real supabase-js auth client against warpbase.

import { describe, expect, it } from "vitest";
import { makeClient } from "../harness/supabase";

describe("M1 auth — via supabase-js", () => {
  it("signs up a user and returns a session", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.auth.signUp({
      email: "alice@example.com",
      password: "correct-horse-battery",
    });
    expect(error).toBeNull();
    expect(data.user?.email).toBe("alice@example.com");
    expect(data.session?.access_token).toBeTruthy();
    expect(data.session?.refresh_token).toBeTruthy();
  });

  it("rejects duplicate signups", async () => {
    const supabase = await makeClient();
    await supabase.auth.signUp({ email: "dup@example.com", password: "password123" });
    const { error } = await supabase.auth.signUp({
      email: "dup@example.com",
      password: "password123",
    });
    expect(error).not.toBeNull();
  });

  it("signs in with a correct password and rejects a wrong one", async () => {
    const supabase = await makeClient();
    await supabase.auth.signUp({ email: "bob@example.com", password: "s3cret-pass" });

    const ok = await supabase.auth.signInWithPassword({
      email: "bob@example.com",
      password: "s3cret-pass",
    });
    expect(ok.error).toBeNull();
    expect(ok.data.session?.access_token).toBeTruthy();

    const bad = await supabase.auth.signInWithPassword({
      email: "bob@example.com",
      password: "wrong",
    });
    expect(bad.error).not.toBeNull();
  });

  it("returns the current user from the access token", async () => {
    const anon = await makeClient();
    const { data: signUp } = await anon.auth.signUp({
      email: "carol@example.com",
      password: "another-pass-1",
    });
    const token = signUp.session!.access_token;

    const authed = await makeClient(token);
    const { data, error } = await authed.auth.getUser(token);
    expect(error).toBeNull();
    expect(data.user?.email).toBe("carol@example.com");
  });
});
