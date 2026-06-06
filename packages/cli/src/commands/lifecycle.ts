// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// start / stop / status — manage the background local emulator (wrangler dev /
// Miniflare). `start` runs detached, like `supabase start`.

import { spawn } from "node:child_process";
import { openSync, readFileSync } from "node:fs";
import * as p from "@clack/prompts";
import pc from "picocolors";
import { localApiKeys, LOCAL_JWT_SECRET } from "../keys";
import { applyMigrationsLocal, resolveWrangler } from "../wrangler";
import { clearState, isAlive, logPath, readState, writeState } from "../state";
import { serverDir } from "../paths";
import { task } from "../ui";
import { ensureDevVars } from "./init";

const DEFAULT_PORT = 8787;

/** Poll /health on both IPv4 and `localhost` — on macOS `localhost` can resolve
 *  to IPv6 (::1) while wrangler dev binds 127.0.0.1, so try both. */
export async function waitForHealth(port: number, timeoutMs: number, alive?: () => boolean): Promise<boolean> {
  const hosts = ["127.0.0.1", "localhost"];
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (alive && !alive()) return false; // process exited — stop waiting
    for (const h of hosts) {
      try {
        const res = await fetch(`http://${h}:${port}/health`);
        if (res.ok) return true;
      } catch {
        /* not up yet */
      }
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

function tailLog(lines = 18): string {
  try {
    return readFileSync(logPath(), "utf8").trimEnd().split("\n").slice(-lines).join("\n");
  } catch {
    return "(no log output)";
  }
}

async function printStatus(url: string, running: boolean): Promise<void> {
  const { anonKey, serviceRoleKey } = await localApiKeys();
  p.note(
    [
      `${pc.bold("        API URL")}  ${url}`,
      `${pc.bold("         DB URL")}  local D1 (Miniflare) — .wrangler/state`,
      `${pc.bold("      Studio URL")}  ${pc.dim("not available (warpbase has no Studio UI yet)")}`,
      `${pc.bold("       anon key")}  ${anonKey}`,
      `${pc.bold("service_role key")}  ${serviceRoleKey}`,
      `${pc.bold("      JWT secret")}  ${LOCAL_JWT_SECRET}`,
    ].join("\n"),
    running ? pc.green("warpbase is running") : "warpbase",
  );
  p.note(
    [
      `import { createClient } from "@supabase/supabase-js";`,
      ``,
      `const supabase = createClient("${url}", "<anon key above>");`,
    ].join("\n"),
    "Connect with supabase-js",
  );
}

// Spawns `wrangler dev` detached and polls for health — integration glue
// validated by the example flow (warpbase start → example → stop), not unit
// tests. The pure polling logic it calls (waitForHealth) is unit-tested.
export async function start(opts: { port?: number } = {}): Promise<void> {
  const port = opts.port ?? DEFAULT_PORT;
  p.intro(pc.bgCyan(pc.black(" warpbase start ")));

  const existing = readState();
  if (existing && isAlive(existing.pid)) {
    p.log.warn(`Already running (pid ${existing.pid}).`);
    await printStatus(existing.url, true);
    p.outro(pc.green("Already up."));
    return;
  }

  ensureDevVars();

  try {
    await task("Applying migrations to local D1", "Migrations applied", () => applyMigrationsLocal());
  } catch (err) {
    p.log.error(err instanceof Error ? err.message : String(err));
    return;
  }

  // Spawn wrangler dev detached so it survives this command, logging to a file.
  const log = openSync(logPath(), "a");
  const { cmd, pre } = resolveWrangler();
  const child = spawn(cmd, [...pre, "dev", "--port", String(port)], {
    cwd: serverDir(), // run wrangler dev where wrangler.jsonc lives
    detached: true,
    stdio: ["ignore", log, log],
    env: { ...process.env },
  });
  child.unref();

  const url = `http://localhost:${port}`;
  writeState({ pid: child.pid!, port, url, startedAt: new Date().toISOString() });

  const ready = await task(
    "Starting the warpbase emulator",
    "Emulator process started",
    () => waitForHealth(port, 60000, () => isAlive(child.pid!)),
  );
  if (!ready) {
    const exited = !isAlive(child.pid!);
    p.log.error(
      `${exited ? "wrangler dev exited" : "Emulator did not become healthy"}. Recent log:\n` +
        pc.dim(tailLog()) +
        `\n\nCommon fixes: free port ${port} (\`lsof -i :${port}\`) or retry with \`warpbase start --port 8788\`.`,
    );
    if (exited) clearState();
    return;
  }
  p.log.success(`Emulator ready (pid ${child.pid})`);

  await printStatus(url, true);
  p.outro(pc.green("warpbase started 🚀  (stop it with `warpbase stop`)"));
}

export function stop(): void {
  const st = readState();
  if (!st || !isAlive(st.pid)) {
    clearState();
    p.log.info("warpbase is not running.");
    return;
  }
  // The detached child leads its own process group; kill the whole group so the
  // workerd children go down too.
  try {
    process.kill(-st.pid, "SIGTERM");
  } catch {
    try {
      process.kill(st.pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
  clearState();
  p.log.success("Stopped the warpbase emulator.");
}

export async function status(): Promise<void> {
  const st = readState();
  if (!st || !isAlive(st.pid)) {
    if (st) clearState();
    p.log.info("warpbase is not running. Start it with `warpbase start`.");
    return;
  }
  const healthy = await waitForHealth(st.port, 3000);
  await printStatus(st.url, healthy);
}
