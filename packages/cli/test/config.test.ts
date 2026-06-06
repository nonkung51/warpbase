// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Unit tests for the deploy wrangler-config templating.

import { describe, expect, it } from "vitest";
import { buildWranglerConfig, serializeConfig } from "../src/config";

describe("buildWranglerConfig", () => {
  it("embeds the provisioned resource ids", () => {
    const cfg = buildWranglerConfig({
      name: "myapp",
      d1DatabaseName: "myapp-db",
      d1DatabaseId: "id-123",
    });
    expect(cfg.name).toBe("myapp");
    expect((cfg.d1_databases as any)[0].database_id).toBe("id-123");
    // MVP surface: D1 is the only provisioned binding (no R2/KV/Durable Objects).
    expect(cfg.r2_buckets).toBeUndefined();
    expect(cfg.kv_namespaces).toBeUndefined();
    expect(cfg.durable_objects).toBeUndefined();
  });

  it("serializes to valid JSON", () => {
    const cfg = buildWranglerConfig({ name: "x", d1DatabaseName: "x-db", d1DatabaseId: "a" });
    expect(() => JSON.parse(serializeConfig(cfg))).not.toThrow();
  });
});
