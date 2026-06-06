// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Tracks the background local emulator (PID/port/url) so `start`/`status`/`stop`
// can manage it, like the Supabase CLI.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { serverDir } from "./paths";

const DIR = ".warpbase";

export interface DevState {
  pid: number;
  port: number;
  url: string;
  startedAt: string;
}

function warpDir(): string {
  return join(serverDir(), DIR);
}

function ensureDir(): void {
  if (!existsSync(warpDir())) mkdirSync(warpDir(), { recursive: true });
}

function statePath(): string {
  return join(warpDir(), "state.json");
}

export function logPath(): string {
  ensureDir();
  return join(warpDir(), "dev.log");
}

export function readState(): DevState | null {
  try {
    return JSON.parse(readFileSync(statePath(), "utf8")) as DevState;
  } catch {
    return null;
  }
}

export function writeState(s: DevState): void {
  ensureDir();
  writeFileSync(statePath(), JSON.stringify(s, null, 2) + "\n");
}

export function clearState(): void {
  try {
    rmSync(statePath());
  } catch {
    /* ignore */
  }
}

/** Is a process with this pid still alive? */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
