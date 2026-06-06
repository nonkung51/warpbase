// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Unit tests for the health-polling loop. The spawn/detach orchestration in
// `start`/`stop` is exercised via the example flow; here we cover the pure
// polling logic (timeout + the "process died" early-exit).

import { describe, expect, it } from "vitest";
import { waitForHealth } from "../src/commands/lifecycle";

describe("waitForHealth", () => {
  it("returns false once the timeout elapses with nothing listening", async () => {
    // Port 59999 has no server; every fetch fails, so we time out → false.
    const ok = await waitForHealth(59999, 250);
    expect(ok).toBe(false);
  });

  it("bails out immediately when the process is no longer alive", async () => {
    // alive() reports the child exited → don't keep polling the full timeout.
    const started = Date.now();
    const ok = await waitForHealth(59999, 10_000, () => false);
    expect(ok).toBe(false);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
