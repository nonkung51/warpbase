// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Unit tests for parsing resource ids/URLs out of wrangler's structured output
// file and its stdout.

import { describe, expect, it } from "vitest";
import { parseD1Id, parseOutputEntries, parseWorkerUrl } from "../src/output";

describe("parseD1Id", () => {
  it("parses a D1 id from the structured output file", () => {
    const file =
      '{"type":"wrangler-session","version":1}\n' +
      '{"type":"d1-create","database_id":"a1b2c3d4-1111-2222-3333-444455556666","name":"warpbase-db"}';
    expect(parseD1Id(file, "")).toBe("a1b2c3d4-1111-2222-3333-444455556666");
  });

  it("falls back to scraping the id from TOML stdout", () => {
    const stdout = [
      "✅ Successfully created DB 'warpbase-db'",
      "[[d1_databases]]",
      'binding = "DB"',
      'database_id = "0a9f8e7d-1234-4321-abcd-0123456789ab"',
    ].join("\n");
    expect(parseD1Id(null, stdout)).toBe("0a9f8e7d-1234-4321-abcd-0123456789ab");
  });

  it("returns null when no id is present", () => {
    expect(parseD1Id(null, "nothing here")).toBeNull();
  });
});

describe("parseWorkerUrl", () => {
  it("extracts a workers.dev deploy URL", () => {
    const out = "Published warpbase\n  https://warpbase.acme.workers.dev\nCurrent Version ID: x";
    expect(parseWorkerUrl(out)).toBe("https://warpbase.acme.workers.dev");
  });

  it("returns null when absent", () => {
    expect(parseWorkerUrl("no url")).toBeNull();
  });
});

describe("parseOutputEntries", () => {
  it("ignores malformed lines", () => {
    expect(parseOutputEntries('{"a":1}\nnot-json\n{"b":2}')).toEqual([{ a: 1 }, { b: 2 }]);
  });
});
