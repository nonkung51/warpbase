# Changelog

All notable changes to warpbase are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/), and the project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed — trimmed to a lean MVP

warpbase's MVP is now focused on three things: **create a table with RLS**,
**email/password auth**, and a **local-dev CLI**. To keep the surface lean,
three feature areas were removed from the build:

- **Realtime** (`/realtime/v1`, the `ChannelDO` Durable Object, and the
  write-path change publishing) — removed.
- **Storage** (`/storage/v1`, the R2 binding, and the `storage_*` migration) —
  removed.
- **Edge Functions** (`/functions/v1` and the in-Worker registry) — removed.

The full PostgREST surface (filters, `or()`/`and()`, FK embeds, `/rpc`) and RLS
are **kept**. The Worker's only Cloudflare binding is now **D1** — the R2, KV,
and Durable Object bindings were dropped from `wrangler.jsonc` and from the
`warpbase deploy` provisioning flow.

The contract tests for the removed areas are **retained as `describe.skip`
specs** (not deleted), so they document the intended behavior for when those
features return. Suite now: **320 passing, 154 skipped**, `tsc` clean.

### Added — MVP (M0–M3)

- **M0 Foundations**: single Cloudflare Worker with a gateway router, CORS, and
  PostgREST/GoTrue-shaped error responses; D1 system-schema migrations
  (`auth_*`, `storage_*`, `rls_*`); HS256 JWT sign/verify on Web Crypto; and a
  Miniflare-based contract-test harness driving the real `@supabase/supabase-js`.
- **M1 Auth** (`/auth/v1`): `signup`, `token` (password + refresh_token grants),
  `user`, and `logout`. PBKDF2 password hashing and refresh-token rotation.
  Verified via `supabase.auth.{signUp, signInWithPassword, getUser, signOut}`.
- **M2 Database** (`/rest/v1`): a PostgREST-compatible query compiler for single
  tables — `select`/`insert`/`update`/`delete`, filters, ordering, pagination
  (`Range`/`Content-Range`), `Prefer` handling, exact counts, and `.single()`.
- **M3 Row-Level Security**: a standalone policy engine that compiles policy
  expressions to both a SQLite `WHERE` predicate and a JS row-validator, enforcing
  `USING`/`WITH CHECK`, permissive OR-combination, deny-by-default, and
  `service_role` bypass. The MVP definition-of-done test passes: user A cannot
  read or mutate user B's rows.
- `examples/todo-app` demonstrating the unmodified official client end to end.

### Added — M4–M7

- **M4 Realtime** (`/realtime/v1`): a Durable Object speaking the Phoenix Channels
  wire protocol (so `realtime-js` connects unmodified) — heartbeats, join/leave,
  `access_token`, **Broadcast**, basic **Presence**, and **Postgres Changes**
  emitted from the write path and **filtered per subscriber through the M3 RLS
  engine** (a user only receives rows they may read).
- **M5 Storage** (`/storage/v1`): buckets and objects backed by R2 (bytes) + D1
  (metadata) — upload (multipart + raw), download, list, remove, signed URLs,
  public URLs, with ownership-based access control.
- **M6 REST completeness**: `or()`/`and()` nested boolean logic, embedded
  resources / FK joins (many-to-one and one-to-many via schema introspection,
  RLS-aware), and `/rpc/{fn}` via a code-registered function registry.
- **M7 Edge Functions** (`/functions/v1`): `supabase.functions.invoke` dispatched
  to in-Worker functions with access to the caller's claims and bindings.

All milestones are covered by contract tests driving the real `@supabase/supabase-js`
client (41 tests total).

### Changed / Fixed — compatibility hardening

An exhaustive supabase-js compatibility sweep (~330 additional contract tests
across auth, db read/write, RLS, realtime, storage, functions, and HTTP
protocol) surfaced and fixed several divergences from Supabase:

- **Column projection on writes**: `.insert/.update/.delete().select('a,b')` now
  returns only the requested columns (previously returned all columns).
- **Atomic `WITH CHECK` on UPDATE**: an update that would violate a policy is now
  rejected *before* mutating, instead of changing the row then erroring (which
  could corrupt data).
- **Undefined column/table errors**: referencing an unknown column now returns
  PostgREST `400 / 42703` and an unknown table returns `404 / PGRST205`, instead
  of silently returning wrong data via SQLite's double-quoted-identifier quirk.
- **Constraint violations** map to PostgREST codes: NOT NULL → `23502`, UNIQUE →
  `23505`, FK → `23503`, CHECK → `23514`.
- **Storage**: the `/object/public/` route no longer serves objects from private
  buckets.
- **Realtime**: the write→DO publish and WebSocket upgrade now retry on transient
  Durable Object invalidation.

A second pass mined Supabase's own client test suites (postgrest-js, auth-js,
storage-js) and PocketBase's CRUD/filter tests for additional cases, and added
more Supabase API surface:

- **Auth**: `updateUser({ email, password, data })` (merges `user_metadata`),
  plus coverage for `setSession`/`getSession` and concurrent sessions.
- **Storage**: `copy`, `move`, `createSignedUrls` (plural), and `updateBucket`
  (public toggle).
- **Database**: `in()` now correctly parses quoted members containing commas.

The suite now stands at **474 tests** (456 passing, 18 skipped for documented
out-of-scope features) driving the real official client.

### Added — `warpbase` CLI (Supabase-CLI-style)

A unified CLI mirroring the Supabase developer loop:

- `warpbase init` — scaffold local config + `seed.sql`.
- `warpbase start` / `stop` / `status` — run the local emulator (`wrangler dev` /
  Miniflare) **detached**, with PID/port tracking; prints API URL + **fixed
  well-known local keys** (same every run, like Supabase).
- `warpbase migration new <name>` / `migration up` / `db reset` — manage the local D1.
- `warpbase gen types typescript` — introspect the local D1 schema and emit a
  Supabase-shaped `Database` type.
- `warpbase deploy [--dry-run]` — the deploy flow below, integrated as a subcommand.

The deploy CLI provisions the full warpbase stack on your Cloudflare account
(D1 + R2 + KV + Worker + Durable Object), generates the JWT secret and
anon/service keys, applies migrations, deploys, and prints connection details
for supabase-js. Resource IDs are read from wrangler's structured output file
(robust across versions). See [docs/self-hosting.md](docs/self-hosting.md).

### Changed — Monorepo + wrangler 4

- Restructured into a **Bun workspaces monorepo**: `packages/server` (the Worker),
  `packages/cli` (the `warpbase` CLI), and `examples/*` as consumer packages. Each
  package owns its dependencies and tsconfig (Workers vs Node runtimes), resolving
  the dual-runtime tension. Root scripts delegate into the packages.
- Upgraded **wrangler to v4** (its newer `workerd` fixes a fatal
  `setsockopt(TCP_NODELAY)` crash in `wrangler dev` on macOS 26 / Darwin 25). The
  test runner stays on `@cloudflare/vitest-pool-workers@0.8.19` (independent of the
  CLI's wrangler). 474 tests still pass.
- Added `warpbase db exec <file.sql>` to run a SQL file against the local D1
  (resolves paths from your cwd, runs in the server package).

[Unreleased]: https://github.com/warpbase/warpbase/commits/main
