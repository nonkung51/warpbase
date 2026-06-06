// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as p from "@clack/prompts";
import pc from "picocolors";
import { LOCAL_JWT_SECRET } from "../keys";
import { serverDir } from "../paths";

const SEED = "seed.sql";

/** Ensure .dev.vars carries the fixed local JWT secret (so the emulator can sign). */
export function ensureDevVars(): void {
  const path = join(serverDir(), ".dev.vars");
  const line = `JWT_SECRET="${LOCAL_JWT_SECRET}"`;
  if (!existsSync(path)) {
    writeFileSync(path, line + "\n");
    return;
  }
  const content = readFileSync(path, "utf8");
  if (!/^\s*JWT_SECRET\s*=/m.test(content)) {
    appendFileSync(path, (content.endsWith("\n") ? "" : "\n") + line + "\n");
  }
}

/** Create an empty seed.sql if missing. */
function ensureSeed(): void {
  const path = join(serverDir(), SEED);
  if (existsSync(path)) return;
  writeFileSync(
    path,
    [
      "-- warpbase seed data — applied by `warpbase db reset`.",
      "-- Example:",
      "-- INSERT INTO todos (title, user_id) VALUES ('first task', 'some-user-id');",
      "",
    ].join("\n"),
  );
}

export function seedPath(): string | null {
  const path = join(serverDir(), SEED);
  return existsSync(path) ? path : null;
}

/** True if seed.sql contains real SQL (not just comments/whitespace). wrangler
 *  d1 execute --file errors on a statement-less file, so we skip those. */
export function seedHasStatements(path: string): boolean {
  const sql = readFileSync(path, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/--[^\n]*/g, "")
    .trim();
  return sql.length > 0;
}

export function init(): void {
  p.intro(pc.bgCyan(pc.black(" warpbase init ")));
  ensureDevVars();
  ensureSeed();
  p.log.success(`Ensured ${pc.cyan(".dev.vars")} has the local JWT secret`);
  p.log.success(`Ensured ${pc.cyan(SEED)} exists`);
  p.note(
    [
      `${pc.bold("warpbase start")}            start the local emulator`,
      `${pc.bold("warpbase migration new")} <n> create a migration`,
      `${pc.bold("warpbase db reset")}         re-apply migrations + seed`,
      `${pc.bold("warpbase deploy")}           deploy to Cloudflare`,
    ].join("\n"),
    "Next steps",
  );
  p.outro(pc.green("Project ready."));
}
