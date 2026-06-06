# Contributing to warpbase

Thanks for your interest in warpbase! This project reimplements the Supabase API surface on the Cloudflare stack, and the single most valuable kind of contribution is **closing compatibility gaps** — making more of the official `supabase-js` client work against warpbase.

Please also read our [Code of Conduct](./CODE_OF_CONDUCT.md) and, for anything security-related, [SECURITY.md](./SECURITY.md).

## Table of contents

- [Ground rules](#ground-rules)
- [Development setup](#development-setup)
- [Running the project](#running-the-project)
- [Testing — the contract tests are the spec](#testing--the-contract-tests-are-the-spec)
- [Project layout](#project-layout)
- [Pull request checklist](#pull-request-checklist)
- [Commit & branch conventions](#commit--branch-conventions)
- [License of contributions](#license-of-contributions)

## Ground rules

There is **one architectural invariant** you must not break:

> **Every client read and write funnels through the `rest/` layer. Clients never touch D1 directly.**

This is what makes Row-Level Security and Realtime correct (D1 has no WAL, so the write path is the only place we can capture changes, and the query compiler is the only place we can inject RLS predicates). If a change appears to require bypassing `rest/`, open a discussion first — it almost certainly needs a different approach. See [ARCHITECTURE.md](./ARCHITECTURE.md) for the why.

## Development setup

Prerequisites:

- **Bun** — our package manager and script runner ([install](https://bun.sh)). Version pinned in [`.bun-version`](./.bun-version).
- A Cloudflare account is **not** required for local development; everything runs in [Miniflare](https://github.com/cloudflare/workers-sdk).

> **Note:** Bun manages dependencies and runs scripts, but `wrangler` and `vitest` execute under Node via their shebangs. The Worker itself runs in `workerd` (Miniflare), not Bun. Use `bun run test` (Vitest), **not** `bun test` — our Miniflare contract harness depends on the Vitest integration.

```bash
git clone https://github.com/warpbase/warpbase.git
cd warpbase
bun install
cp .dev.vars.example .dev.vars   # local secrets (JWT_SECRET, etc.)
```

## Running the project

```bash
bun run dev          # wrangler dev — run the Worker locally with D1/R2/DO bindings
bun run migrate      # apply migrations/*.sql to the local D1 database
bun run typecheck    # tsc --noEmit
bun run lint         # eslint + prettier check
```

## Testing — the contract tests are the spec

warpbase has two test layers:

1. **Unit tests** (`test/unit/`) — pure functions with **no emulator**: the query parser, the SQL compiler, and the RLS rewriter. Assert on the produced AST / SQL string. Fast.
2. **Contract tests** (`test/contract/`) — boot a **Miniflare** instance with all bindings and drive the **real, unmodified `@supabase/supabase-js`** against it over loopback HTTP. These prove compatibility.

```bash
bun run test              # everything
bun run test:unit         # just the pure-function tests
bun run test:contract     # just the Miniflare + supabase-js tests
```

**If you are adding or fixing a behavior, add a contract test** that exercises it through `supabase-js`. A feature isn't "compatible" until the official client can use it. The shared harness lives in `test/harness/` (`miniflare.ts`, `supabase.ts`, `seed.ts`).

## Project layout

This is a **Bun workspaces monorepo**. See [ARCHITECTURE.md](./ARCHITECTURE.md) for the full picture. Briefly:

```
packages/
  server/                  the warpbase Worker (the backend) — @warpbase/server
    src/
      gateway/   front door: routing, CORS, JWT middleware
      auth/      GoTrue-compatible endpoints      (/auth/v1/*)
      rest/      PostgREST reimplementation        (/rest/v1/*)  ← the spine
      rls/       standalone policy engine          (shared by rest/ and realtime/)
      realtime/  Durable Object + Phoenix protocol (/realtime/v1)
      storage/   R2-backed Storage API             (/storage/v1/*)
      functions/ Edge Functions registry           (/functions/v1/*)
      shared/    jwt, schema introspection, db helpers, types
    migrations/  test/  wrangler.jsonc  vitest.config.ts
  cli/                     the `warpbase` CLI (init/start/stop/db/gen/deploy)
    src/
examples/todo-app/         a consumer app using @supabase/supabase-js
```

Root scripts delegate into the packages (`bun run test`, `bun run typecheck`,
`bun run warpbase <cmd>`), so you usually run everything from the repo root.

## Pull request checklist

Before opening a PR, please confirm:

- [ ] A **contract test** (via `supabase-js`) covers the new/changed behavior.
- [ ] [`COMPATIBILITY.md`](./COMPATIBILITY.md) is updated if support status changed (✅ / 🚧 / ❌).
- [ ] `bun run test`, `bun run typecheck`, and `bun run lint` all pass.
- [ ] The `rest/` funnel invariant is respected (see [Ground rules](#ground-rules)).
- [ ] New source files carry the SPDX header (below).
- [ ] Docs / `CHANGELOG.md` updated where relevant.

The [pull request template](./.github/PULL_REQUEST_TEMPLATE.md) restates this.

## Commit & branch conventions

- Branch from `main`; name branches like `feat/auth-refresh-token` or `fix/rls-in-operator`.
- We use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`). This drives the changelog and release tooling.

## License of contributions

warpbase is licensed under [Apache-2.0](./LICENSE). By contributing, you agree your contributions are licensed under the same terms. Please add this SPDX header to the top of new source files:

```ts
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
```
