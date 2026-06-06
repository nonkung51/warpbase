#!/usr/bin/env bun
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// warpbase deploy — an interactive CLI/TUI that provisions the warpbase stack
// (D1 + Worker) on the user's Cloudflare account, generates the JWT secret and
// anon/service keys, applies migrations, deploys, and prints the connection
// details for supabase-js.
//
//   bun run cli/index.ts            # interactive
//   bun run cli/index.ts --dry-run  # generate config + keys, no Cloudflare calls
//   bun run cli/index.ts --yes      # accept defaults, no prompts

import { existsSync, copyFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as p from "@clack/prompts";
import pc from "picocolors";
import { buildWranglerConfig, serializeConfig } from "./config";
import { generateApiKeys, generateSecret } from "./keys";
import { repoRoot, serverDir } from "./paths";
import {
  applyMigrations,
  createD1,
  deploy,
  putSecret,
  whoami,
} from "./wrangler";

const argv = new Set(process.argv.slice(2));
const DRY_RUN = argv.has("--dry-run");
const YES = argv.has("--yes");

function sanitize(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/^-+|-+$/g, "") || "warpbase";
}

function bail(message: string): never {
  p.cancel(message);
  process.exit(1);
}

/** Verify Cloudflare auth (skipped on a dry run). */
async function checkAuth(): Promise<void> {
  if (DRY_RUN) {
    p.log.warn(pc.yellow("Dry run — no Cloudflare resources will be created."));
    return;
  }
  const s = p.spinner();
  s.start("Checking Cloudflare authentication");
  const auth = await whoami();
  if (!auth.loggedIn) {
    s.stop("Not authenticated");
    bail("You're not logged in to Cloudflare. Run `wrangler login` and try again.");
  }
  s.stop("Authenticated with Cloudflare");
}

/** Prompt for a project name (defaults to "warpbase" under --yes). */
async function chooseProject(): Promise<string> {
  if (YES) return "warpbase";
  const answer = await p.text({
    message: "Project name (used to name your Worker and resources)",
    placeholder: "warpbase",
    defaultValue: "warpbase",
    validate: (v) => (v && !/^[a-z0-9][a-z0-9-]*$/i.test(v) ? "letters, numbers, dashes only" : undefined),
  });
  if (p.isCancel(answer)) bail("Cancelled.");
  return sanitize((answer as string) || "warpbase");
}

/** Confirm the plan before touching Cloudflare (skipped under --yes/--dry-run). */
async function confirmPlan(project: string, dbName: string): Promise<void> {
  if (YES || DRY_RUN) return;
  const ok = await p.confirm({ message: `Create Worker "${pc.cyan(project)}" with D1 "${dbName}"?` });
  if (p.isCancel(ok) || !ok) bail("Cancelled.");
}

/** Create the D1 database, returning its id (a placeholder on a dry run). */
async function provisionD1(dbName: string): Promise<string> {
  if (DRY_RUN) return "00000000-0000-0000-0000-000000000000";
  try {
    const s = p.spinner();
    s.start(`Creating D1 database "${dbName}"`);
    const id = await createD1(dbName);
    s.stop(`D1 database created (${pc.dim(id)})`);
    return id;
  } catch (err) {
    bail(`Provisioning failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Render the wrangler config with the provisioned id (or a backup on a real run). */
function writeConfig(project: string, dbName: string, d1Id: string): void {
  const config = buildWranglerConfig({ name: project, d1DatabaseName: dbName, d1DatabaseId: d1Id });
  const configPath = join(serverDir(), DRY_RUN ? "wrangler.generated.jsonc" : "wrangler.jsonc");
  if (!DRY_RUN && existsSync(configPath)) copyFileSync(configPath, configPath + ".bak");
  writeFileSync(configPath, serializeConfig(config));
  p.log.success(`Wrote ${pc.cyan(configPath)}${DRY_RUN ? "" : " (backup at wrangler.jsonc.bak)"}`);
}

/** Apply migrations, deploy the Worker, set the JWT secret; returns the URL. */
async function migrateAndDeploy(dbName: string, secret: string): Promise<string | null> {
  try {
    p.log.step("Applying database migrations (remote)…");
    await applyMigrations(dbName);

    p.log.step("Deploying the warpbase Worker…");
    const url = await deploy();

    const s = p.spinner();
    s.start("Setting the JWT secret");
    await putSecret("JWT_SECRET", secret);
    s.stop("JWT secret set");
    return url;
  } catch (err) {
    bail(`Deploy step failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function main(): Promise<void> {
  console.clear();
  p.intro(pc.bgCyan(pc.black(" warpbase deploy ")));
  p.note(
    "Provisions D1 and the warpbase Worker on your Cloudflare account,\n" +
      "then prints your project URL + anon/service keys for @supabase/supabase-js.",
    "What this does",
  );

  await checkAuth();
  const project = await chooseProject();
  const dbName = `${project}-db`;
  await confirmPlan(project, dbName);

  const secret = generateSecret();
  const { anonKey, serviceRoleKey } = await generateApiKeys(secret);

  const d1Id = await provisionD1(dbName);
  writeConfig(project, dbName, d1Id);

  if (DRY_RUN) {
    finish(project, null, anonKey, serviceRoleKey, secret);
    return;
  }

  const url = await migrateAndDeploy(dbName, secret);
  finish(project, url, anonKey, serviceRoleKey, secret);
}

function finish(
  project: string,
  url: string | null,
  anonKey: string,
  serviceRoleKey: string,
  secret: string,
): void {
  const projectUrl = url ?? `https://${project}.<your-subdomain>.workers.dev`;

  const envFile = ".env.warpbase";
  writeFileSync(
    join(repoRoot(), envFile),
    [
      `WARPBASE_URL=${projectUrl}`,
      `WARPBASE_ANON_KEY=${anonKey}`,
      `WARPBASE_SERVICE_ROLE_KEY=${serviceRoleKey}`,
      `# Keep JWT_SECRET private — it is already set as a Worker secret.`,
      `JWT_SECRET=${secret}`,
      "",
    ].join("\n"),
  );

  p.note(
    [
      `${pc.bold("URL")}          ${projectUrl}`,
      `${pc.bold("anon key")}     ${pc.dim(anonKey)}`,
      `${pc.bold("service key")}  ${pc.dim(serviceRoleKey)}`,
      "",
      pc.dim("Saved to .env.warpbase (contains secrets — do not commit)."),
    ].join("\n"),
    "Your warpbase project",
  );

  p.note(
    [
      `import { createClient } from "@supabase/supabase-js";`,
      ``,
      `const supabase = createClient(`,
      `  "${projectUrl}",`,
      `  "${anonKey.slice(0, 24)}…",`,
      `);`,
    ].join("\n"),
    "Use it with supabase-js",
  );

  p.outro(pc.green(url ? "warpbase is live 🚀" : "Dry run complete — config + keys generated."));
}

main().catch((err) => {
  p.log.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
