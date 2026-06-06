// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// M7 contract tests: drive supabase.functions.invoke against warpbase.

import { describe, expect, it } from "vitest";
import { makeClient } from "../harness/supabase";

describe.skip("M7 edge functions — via supabase.functions.invoke", () => {
  it("invokes a function with a JSON body", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.functions.invoke("hello", { body: { name: "Ada" } });
    expect(error).toBeNull();
    expect(data).toEqual({ message: "Hello Ada" });
  });

  it("echoes the request body", async () => {
    const supabase = await makeClient();
    const { data, error } = await supabase.functions.invoke("echo", { body: { a: 1, b: [2, 3] } });
    expect(error).toBeNull();
    expect(data).toEqual({ a: 1, b: [2, 3] });
  });

  it("returns an error for an unknown function", async () => {
    const supabase = await makeClient();
    const { error } = await supabase.functions.invoke("does-not-exist", { body: {} });
    expect(error).not.toBeNull();
  });
});
