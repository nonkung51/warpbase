// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Small UI helper. @clack's spinner animates by rewriting the line, which spams
// when stdout is not a TTY (CI, piped logs). Fall back to plain step/success
// lines in that case.

import * as p from "@clack/prompts";

export async function task<T>(startMsg: string, doneMsg: string, fn: () => Promise<T>): Promise<T> {
  if (process.stdout.isTTY) {
    const s = p.spinner();
    s.start(startMsg);
    try {
      const r = await fn();
      s.stop(doneMsg);
      return r;
    } catch (err) {
      s.stop(`${startMsg} — failed`);
      throw err;
    }
  }
  p.log.step(startMsg);
  const r = await fn();
  p.log.success(doneMsg);
  return r;
}
