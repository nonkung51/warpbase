#!/usr/bin/env bun
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// The warpbase CLI — a Supabase-CLI-style developer workflow for warpbase.
//
//   warpbase init                     scaffold local config + seed.sql
//   warpbase start [--port N]         start the local emulator (detached)
//   warpbase stop                     stop the emulator
//   warpbase status                   show the emulator + local keys
//   warpbase db reset                 wipe local D1, re-apply migrations + seed
//   warpbase migration new <name>     create a migration
//   warpbase migration up             apply migrations to local D1
//   warpbase gen types typescript     emit a Supabase-shaped Database type
//   warpbase deploy [--dry-run]       provision + deploy to Cloudflare

import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pc from "picocolors";
import { init } from "./commands/init";
import { start, status, stop } from "./commands/lifecycle";
import { dbExec, dbReset, migrationNew, migrationUp } from "./commands/db";
import { genTypes } from "./commands/gentypes";

export function portFrom(args: string[]): number | undefined {
  const i = args.indexOf("--port");
  if (i !== -1 && args[i + 1]) return Number(args[i + 1]);
  return undefined;
}

function help(): void {
  console.log(`
${pc.bgCyan(pc.black(" warpbase "))} — a Supabase-compatible BaaS on Cloudflare

${pc.bold("Usage:")} warpbase <command>

  ${pc.cyan("init")}                      scaffold local config + seed.sql
  ${pc.cyan("start")} [--port N]          start the local emulator (detached)
  ${pc.cyan("stop")}                      stop the emulator
  ${pc.cyan("status")}                    show the emulator + local keys
  ${pc.cyan("db reset")}                  wipe local D1, re-apply migrations + seed
  ${pc.cyan("db exec")} <file.sql>        run a .sql file against the local D1
  ${pc.cyan("migration new")} <name>      create a migration
  ${pc.cyan("migration up")}              apply migrations to local D1
  ${pc.cyan("gen types typescript")} [f]  emit a Supabase-shaped Database type
  ${pc.cyan("deploy")} [--dry-run]        provision + deploy to Cloudflare
`);
}

function deploy(args: string[]): void {
  // Reuse the standalone deploy CLI flow.
  const here = fileURLToPath(new URL(".", import.meta.url));
  const r = spawnSync("bun", ["run", join(here, "index.ts"), ...args], { stdio: "inherit" });
  process.exit(r.status ?? 0);
}

type Handler = (sub: string | undefined, rest: string[]) => unknown;

/** Command table — `warpbase <cmd>` maps to a handler; subcommand routing lives
 *  inside each handler so the top-level dispatch stays a flat lookup. */
const COMMANDS: Record<string, Handler> = {
  init: () => init(),
  start: (sub, rest) => start({ port: portFrom([sub, ...rest].filter(Boolean) as string[]) }),
  stop: () => stop(),
  status: () => status(),
  db: (sub, rest) => (sub === "reset" ? dbReset() : sub === "exec" ? dbExec(rest[0]) : help()),
  migration: (sub, rest) => (sub === "new" ? migrationNew(rest[0]) : sub === "up" ? migrationUp() : help()),
  gen: (sub, rest) => (sub === "types" && rest[0] === "typescript" ? genTypes(rest[1]) : help()),
  deploy: (sub, rest) => deploy([sub, ...rest].filter(Boolean) as string[]),
  help: () => help(),
  "--help": () => help(),
  "-h": () => help(),
};

/** Resolve a command name to its handler (exported for routing tests). */
export function resolveCommand(cmd: string | undefined): Handler | null {
  return COMMANDS[cmd ?? "help"] ?? null;
}

async function main(): Promise<void> {
  const [cmd, sub, ...rest] = process.argv.slice(2);
  const handler = resolveCommand(cmd);
  if (!handler) {
    console.error(pc.red(`Unknown command: ${cmd}`));
    help();
    process.exit(1);
  }
  await handler(sub, rest);
}

// Only dispatch when executed as the CLI entry (Bun sets import.meta.main); when
// imported by tests this stays false, so the routing helpers can be exercised
// without running a command.
if ((import.meta as ImportMeta & { main?: boolean }).main) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.stack ?? err.message : String(err));
    process.exit(1);
  });
}
