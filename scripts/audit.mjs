// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// The fallow quality gate. CRAP (the complexity-vs-coverage metric) is only
// meaningful with real coverage data, so this runs both test suites with
// Istanbul coverage, merges the two reports, and feeds them to `fallow health`.
// Then it runs dead-code + duplication. Any finding fails the build.
//
//   bun run audit

import { execSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const run = (cmd, cwd = root) => execSync(cmd, { stdio: "inherit", cwd });

// 1. Run both suites with coverage (server in workerd, CLI in node).
run("bun run test:coverage", join(root, "packages/server"));
run("bun run test:coverage", join(root, "packages/cli"));

// 2. Merge the two Istanbul reports (disjoint file sets → a plain object merge).
const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const merged = {
  ...read(join(root, "packages/server/coverage/coverage-final.json")),
  ...read(join(root, "packages/cli/coverage/coverage-final.json")),
};
mkdirSync(join(root, "coverage"), { recursive: true });
const coveragePath = join(root, "coverage/coverage-final.json");
writeFileSync(coveragePath, JSON.stringify(merged));

// 3. Run the three analyses; health gets the real coverage so CRAP is accurate.
run("npx --yes fallow dead-code");
run("npx --yes fallow dupes");
run(`npx --yes fallow health --coverage ${coveragePath}`);

console.log("\n✓ audit clean — dead-code, duplication, and coverage-informed health all pass.");
