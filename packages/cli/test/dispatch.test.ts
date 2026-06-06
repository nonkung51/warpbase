// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Unit tests for the CLI argument routing — resolving a command name to its
// handler and parsing the --port flag. (Handlers themselves spawn wrangler and
// are exercised via the example flow, not here.)

import { describe, expect, it } from "vitest";
import { portFrom, resolveCommand } from "../src/warpbase";

describe("resolveCommand — top-level dispatch", () => {
  it("resolves every known command to a handler", () => {
    for (const cmd of ["init", "start", "stop", "status", "db", "migration", "gen", "deploy"]) {
      expect(typeof resolveCommand(cmd)).toBe("function");
    }
  });

  it("treats no command and help aliases as help", () => {
    for (const cmd of [undefined, "help", "--help", "-h"]) {
      expect(typeof resolveCommand(cmd)).toBe("function");
    }
  });

  it("returns null for an unknown command", () => {
    expect(resolveCommand("frobnicate")).toBeNull();
    expect(resolveCommand("")).toBeNull();
  });
});

describe("portFrom — --port parsing", () => {
  it("reads the value after --port", () => {
    expect(portFrom(["--port", "8788"])).toBe(8788);
    expect(portFrom(["start", "--port", "9000"])).toBe(9000);
  });

  it("returns undefined when --port is absent or has no value", () => {
    expect(portFrom([])).toBeUndefined();
    expect(portFrom(["start"])).toBeUndefined();
    expect(portFrom(["--port"])).toBeUndefined();
  });
});
