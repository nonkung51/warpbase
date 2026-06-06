// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Thin wrapper around the wrangler CLI. Each command runs with
// WRANGLER_OUTPUT_FILE_DIRECTORY set so we can read structured result entries
// (robust across wrangler versions), and falls back to scraping stdout.

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseD1Id, parseWorkerUrl } from "./output";
import { cliDir, repoRoot, serverDir } from "./paths";

export function resolveWrangler(): { cmd: string; pre: string[] } {
  // Bun gives each workspace package its own node_modules/.bin, so check the
  // server and CLI packages (and the root) before falling back to npx.
  for (const base of [serverDir(), cliDir(), repoRoot()]) {
    const bin = join(base, "node_modules", ".bin", "wrangler");
    if (existsSync(bin)) return { cmd: bin, pre: [] };
  }
  return { cmd: "npx", pre: ["--yes", "wrangler"] };
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  /** Concatenated contents of any wrangler output files produced. */
  outputFile: string | null;
}

export interface RunOptions {
  /** Piped to the command's stdin (e.g. a secret value). */
  input?: string;
  /** Stream stdout/stderr to the console as it arrives. */
  echo?: boolean;
}

/** Run a wrangler command, capturing stdout/stderr and the structured output file. */
function runWrangler(args: string[], opts: RunOptions = {}): Promise<RunResult> {
  const { cmd, pre } = resolveWrangler();
  const outDir = mkdtempSync(join(tmpdir(), "warpbase-wrangler-"));

  return new Promise((resolve) => {
    const child = spawn(cmd, [...pre, ...args], {
      cwd: serverDir(), // wrangler.jsonc + migrations live in the server package
      env: { ...process.env, WRANGLER_OUTPUT_FILE_DIRECTORY: outDir, CI: "true" },
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d; if (opts.echo) process.stdout.write(d); });
    child.stderr.on("data", (d) => { stderr += d; if (opts.echo) process.stderr.write(d); });

    if (opts.input !== undefined) {
      child.stdin.write(opts.input);
      child.stdin.end();
    } else {
      child.stdin.end();
    }

    child.on("close", (code) => {
      let outputFile: string | null = null;
      try {
        const files = readdirSync(outDir).filter((f) => f.endsWith(".json"));
        outputFile = files.map((f) => readFileSync(join(outDir, f), "utf8")).join("\n");
      } catch {
        /* ignore */
      }
      try { rmSync(outDir, { recursive: true, force: true }); } catch { /* ignore */ }
      resolve({ code: code ?? 1, stdout, stderr, outputFile });
    });

    child.on("error", () => {
      resolve({ code: 127, stdout, stderr: stderr + "\nfailed to spawn wrangler", outputFile: null });
    });
  });
}

class WranglerError extends Error {
  constructor(message: string, public result: RunResult) {
    super(message);
  }
}

function ensureOk(label: string, r: RunResult): RunResult {
  if (r.code !== 0) throw new WranglerError(`${label} failed (exit ${r.code})\n${r.stderr || r.stdout}`, r);
  return r;
}

/** Is the user authenticated with Cloudflare? */
export async function whoami(): Promise<{ loggedIn: boolean; detail: string }> {
  const r = await runWrangler(["whoami"]);
  const text = r.stdout + r.stderr;
  const loggedIn = r.code === 0 && !/not authenticated|you are not logged in/i.test(text);
  return { loggedIn, detail: text.trim() };
}

export async function createD1(name: string): Promise<string> {
  const r = ensureOk("d1 create", await runWrangler(["d1", "create", name]));
  const id = parseD1Id(r.outputFile, r.stdout);
  if (!id) throw new WranglerError("could not determine D1 database id from wrangler output", r);
  return id;
}

export async function applyMigrations(database: string): Promise<void> {
  ensureOk("d1 migrations apply", await runWrangler(["d1", "migrations", "apply", database, "--remote"], { echo: true }));
}

export async function putSecret(key: string, value: string): Promise<void> {
  ensureOk(`secret put ${key}`, await runWrangler(["secret", "put", key], { input: value }));
}

export async function deploy(): Promise<string | null> {
  const r = ensureOk("deploy", await runWrangler(["deploy"], { echo: true }));
  return parseWorkerUrl(r.stdout + r.stderr);
}

// ---- Local development (no Cloudflare account needed) ----------------------

const DB = "warpbase"; // database_name in wrangler.jsonc

/** Apply migrations to the LOCAL D1 (Miniflare-backed). */
export async function applyMigrationsLocal(): Promise<void> {
  ensureOk("d1 migrations apply --local", await runWrangler(["d1", "migrations", "apply", DB, "--local"]));
}

/** Create a new numbered migration file via wrangler. Returns its path. */
export async function migrationCreate(name: string): Promise<string> {
  const r = ensureOk("d1 migrations create", await runWrangler(["d1", "migrations", "create", DB, name]));
  const m = /(migrations[/\\][^\s]+\.sql)/.exec(r.stdout + r.stderr);
  return m ? m[1]! : "";
}

/** Run SQL against the LOCAL D1 and return the result rows. */
export async function d1QueryLocal<T = Record<string, unknown>>(sql: string): Promise<T[]> {
  const r = ensureOk("d1 execute --local", await runWrangler(["d1", "execute", DB, "--local", "--json", "--command", sql]));
  try {
    const parsed = JSON.parse(r.stdout) as Array<{ results?: T[] }>;
    return parsed[0]?.results ?? [];
  } catch {
    return [];
  }
}

/** Execute a SQL file against the LOCAL D1 (e.g. seed.sql). */
export async function d1ExecuteFileLocal(file: string): Promise<void> {
  ensureOk("d1 execute --file --local", await runWrangler(["d1", "execute", DB, "--local", "--file", file]));
}
