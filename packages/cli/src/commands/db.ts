// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// migration new/up and db reset against the LOCAL D1.

import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import * as p from "@clack/prompts";
import pc from "picocolors";
import { applyMigrationsLocal, d1ExecuteFileLocal, migrationCreate } from "../wrangler";
import { isAlive, readState } from "../state";
import { serverDir } from "../paths";
import { task } from "../ui";
import { seedHasStatements, seedPath } from "./init";

export async function migrationNew(name: string | undefined): Promise<void> {
  if (!name) {
    p.log.error("Usage: warpbase migration new <name>");
    return;
  }
  const path = await migrationCreate(name);
  p.log.success(`Created ${pc.cyan(path || "migration")}`);
}

export async function migrationUp(): Promise<void> {
  await task("Applying migrations to local D1", "Migrations applied", () => applyMigrationsLocal());
}

/** Run a .sql file against the local D1 (resolved from the caller's cwd). */
export async function dbExec(file: string | undefined): Promise<void> {
  if (!file) {
    p.log.error("Usage: warpbase db exec <file.sql>");
    return;
  }
  const abs = resolve(process.cwd(), file);
  await task(`Executing ${file}`, "Executed", () => d1ExecuteFileLocal(abs));
}

// Wipes local D1 state and re-runs migrations + seed via the wrangler subprocess.
// Integration glue exercised by `warpbase start` + the example flow.
export async function dbReset(): Promise<void> {
  const st = readState();
  if (st && isAlive(st.pid)) {
    p.log.warn("Stop the emulator first so the database file is unlocked: `warpbase stop`.");
    return;
  }
  p.intro(pc.bgCyan(pc.black(" warpbase db reset ")));

  // Wipe the local D1 state; migrations recreate it fresh.
  try {
    rmSync(join(serverDir(), ".wrangler", "state", "v3", "d1"), { recursive: true, force: true });
  } catch {
    /* nothing to remove */
  }

  await task("Re-applying migrations", "Migrations applied", () => applyMigrationsLocal());

  const seed = seedPath();
  if (seed && seedHasStatements(seed)) {
    await task("Loading seed.sql", "Seed loaded", () => d1ExecuteFileLocal(seed));
  } else if (seed) {
    p.log.info("seed.sql has no statements yet — skipping.");
  }
  p.outro(pc.green("Local database reset."));
}
