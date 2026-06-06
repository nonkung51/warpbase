// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors

import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("M0 smoke", () => {
  it("serves a health response", async () => {
    const res = await SELF.fetch("https://warpbase.test/health");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { name: string; status: string };
    expect(body.name).toBe("warpbase");
    expect(body.status).toBe("ok");
  });

  it("404s unknown routes with a PostgREST-shaped error", async () => {
    const res = await SELF.fetch("https://warpbase.test/nope");
    expect(res.status).toBe(404);
    const body = (await res.json()) as { code: string; message: string };
    expect(body.code).toBe("PGRST404");
  });
});
