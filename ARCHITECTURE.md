# Architecture

This is the engineering guide. Read it before touching the query compiler or the
RLS engine — both rely on invariants that are easy to break by accident.

## What warpbase is

warpbase is a **Supabase-compatible Backend-as-a-Service that runs entirely on
the Cloudflare stack**. The goal is wire compatibility: an unmodified
`@supabase/supabase-js` client points at a warpbase Worker and its Auth + data
calls just work. Where Supabase is Postgres + GoTrue + PostgREST + Kong, warpbase
re-implements that same contract on **Cloudflare Workers + D1 (SQLite)**.

The whole backend is **one Worker** (`packages/server`). There is no Postgres, no
Kong, no separate GoTrue process — those roles become modules inside the Worker,
and Postgres becomes D1. That substitution is the source of every hard problem
below (SQLite has no RLS, no SQL functions, a different dialect, no `LISTEN`).

> **Reimplementation, not reuse.** warpbase does **not** run GoTrue, PostgREST, or
> Kong. None of them fit the target: GoTrue and Kong are long-running server
> processes (Go) and PostgREST is a Haskell server — Cloudflare Workers can host
> none of them — and all three are wired to Postgres, not D1. So each is
> **reimplemented in TypeScript to match its wire contract** (routes, token/JSON
> shapes, error codes) closely enough that an unmodified `supabase-js` can't tell
> the difference. The cost of that choice: anything Supabase gets "for free" from
> those services we must build ourselves — most notably **OAuth / social login**,
> which GoTrue implements per provider (see the Auth section).

```mermaid
flowchart LR
  client["@supabase/supabase-js<br/>(unmodified client)"]

  subgraph worker["warpbase Worker — one Cloudflare Worker"]
    direction TB
    gw["gateway<br/>router + auth-middleware"]
    auth["auth/<br/>(GoTrue-compatible)"]
    rest["rest/<br/>(PostgREST-compatible)"]
    rls["rls/<br/>(Row-Level Security)"]
    gw --> auth
    gw --> rest
    rest --> rls
  end

  db[("D1 / SQLite<br/>via DB binding")]

  client -- "/auth/v1/*, /rest/v1/*<br/>HTTPS + JWT" --> gw
  auth --> db
  rest --> db
  rls --> db
```

## What we're using

| Concern | Supabase uses | warpbase uses |
| --- | --- | --- |
| Compute | containers | **Cloudflare Workers** (one Worker, `src/index.ts`) |
| Database | Postgres | **D1** (SQLite) via the `DB` binding |
| API gateway | Kong | `gateway/router.ts` (path-prefix dispatch) |
| Auth | GoTrue (Go) | `auth/` (TS, GoTrue-compatible endpoints) |
| Data API | PostgREST (Haskell) | `rest/` (PostgREST parser + SQLite compiler) |
| Row-level security | Postgres RLS | `rls/` (policy DSL → SQLite predicate + JS validator) |
| Crypto (JWT/hash) | native libs | **Web Crypto** (`crypto.subtle`) — runs in Workers *and* tests |
| Runtime / tooling | — | **Bun** workspaces; **wrangler** for dev/deploy/migrations |
| Tests | — | **vitest** + `@cloudflare/vitest-pool-workers` (Miniflare) |

No JWT/crypto/ORM dependencies in the server — only `@cloudflare/workers-types`
and (dev-only) the real `@supabase/supabase-js` to drive contract tests. The CLI
(`packages/cli`) adds `@clack/prompts` + `picocolors` for its TUI.

Config lives in `packages/server/wrangler.jsonc`: the `DB` D1 binding, the
`migrations_dir`, and the `JWT_ISS` / `JWT_EXP_SECONDS` vars. `JWT_SECRET` is a
Worker *secret*, set out of band (the CLI sets it on deploy).

## The one rule

> **Every client read and write funnels through the `rest/` layer. Clients never
> touch D1 directly.**

It is what makes the rest of the design correct:

- **RLS** can only be enforced where SQL is generated — the `rest/` compiler.
- There is exactly **one** place a JWT is verified (`gateway/auth-middleware`),
  and exactly one secret all services trust.

> **MVP scope.** warpbase currently ships **Auth** (email/password + JWT
> sessions), the **PostgREST data API** (incl. `or()`/`and()` and FK embeds),
> **RLS**, and the local-dev **CLI**. **OAuth / social login**, **RPC (SQL
> functions)**, Realtime, Storage, and Edge Functions are intentionally *out* of
> the MVP — most have `describe.skip` contract specs for when we implement them.

## Repository layout

A Bun workspaces monorepo:

- **`packages/server`** — the Worker (the backend). All code below lives under
  `packages/server/src/`; schema lives under `packages/server/migrations/`.
- **`packages/cli`** — the `warpbase` CLI/TUI that provisions and deploys the
  stack to a user's Cloudflare account (and `warpbase` dev commands).
- **`examples/`** — consumer apps (`todo-app`) that exercise the contract.

## Request lifecycle

```text
Request
  └─ src/index.ts            build per-request context (verify JWT once)
       └─ gateway/router     dispatch by path prefix (/auth, /rest, …)
            ├─ auth/          GoTrue endpoints
            └─ rest/          parse → resolve RLS → compile → run on D1 → format
                   └─ rls/    policy → SQLite predicate (+ JS row validator)
```

## File-by-file map

Each entry lists what the file does and how it wires to the others
(→ = imports from, ← = imported by). The dependency direction is strict:
`gateway` and `rest`/`auth`/`rls` depend on `shared`; nothing in `shared`
depends back up.

```mermaid
flowchart TD
  index["index.ts"]

  subgraph gateway["gateway/"]
    router["router"]
    authmw["auth-middleware"]
    cors["cors"]
    errors["errors"]
  end

  subgraph auth["auth/"]
    aroutes["routes"]
    atokens["tokens"]
    ausers["users"]
    apassword["password"]
  end

  subgraph rest["rest/"]
    rroutes["routes"]
    parser["parser/*"]
    validate["validate"]
    compiler["compiler/* (incl. dialect)"]
    embed["embed"]
    response["response"]
    rpc["rpc"]
  end

  subgraph rls["rls/"]
    engine["engine"]
    expr["expr"]
    pstore["policy-store"]
  end

  subgraph shared["shared/"]
    db["db"]
    jwt["jwt"]
    util["util"]
    introspect["introspect"]
    types["types"]
  end

  index --> authmw
  index --> router
  authmw --> jwt
  router --> aroutes
  router --> rroutes
  router --> cors
  router --> errors

  aroutes --> atokens
  aroutes --> ausers
  aroutes --> apassword
  aroutes --> db
  atokens --> jwt
  atokens --> ausers
  ausers --> db
  apassword --> util

  rroutes --> parser
  rroutes --> validate
  rroutes --> engine
  rroutes --> compiler
  rroutes --> embed
  rroutes --> response
  rroutes --> rpc
  rroutes --> db
  validate --> introspect
  embed --> engine
  embed --> introspect
  embed --> compiler
  embed --> db
  response --> cors

  engine --> expr
  engine --> pstore
  engine --> compiler
  expr --> compiler
  pstore --> db

  jwt --> util
  introspect --> db

  linkStyle default stroke:#888
```

> The two **bold** edges in prose above — `rest/embed → rls/engine` and
> `rls/engine`/`rls/expr → compiler/dialect` — are the only edges that cross
> *back* between the `rest` and `rls` subgraphs. They stay acyclic because
> `compiler/dialect` is a dependency-free leaf both layers sit on.

### Entry + gateway (`src/`, `src/gateway/`)

- **`index.ts`** — the Worker's `fetch` handler. Two lines of real work: build the
  context, then route. → `gateway/auth-middleware`, `gateway/router`.
- **`gateway/auth-middleware.ts`** — `buildContext()`: extracts the bearer token
  (`Authorization`, falling back to `apikey`), verifies it **exactly once**, and
  produces the `AppContext` (`claims`, `role`, `userId`). An invalid token →
  anonymous; routes decide if that's allowed. → `shared/jwt`, `shared/types`.
  ← `index.ts`.
- **`gateway/router.ts`** — the Kong-equivalent. Handles `OPTIONS` preflight and
  `/health`, dispatches `/auth/v1/*` → `handleAuth` and `/rest/v1/*` →
  `handleRest`, and is the single `try/catch` boundary that turns a thrown
  `HttpError` (or any error) into a shaped response. → `auth/routes`,
  `rest/routes`, `gateway/cors`, `gateway/errors`. ← `index.ts`.
- **`gateway/cors.ts`** — permissive CORS headers + the preflight response.
  Imported almost everywhere a `Response` is built. ← `router`, `errors`,
  `rest/response`, `rest/rpc`, `auth/routes`.
- **`gateway/errors.ts`** — the error vocabulary. `HttpError` (thrown anywhere,
  caught in `router`), plus `postgrestError()` (PostgREST shape: `code/details/
  hint/message`) and `authError()` (GoTrue shape: `code/error_code/msg`) so
  supabase-js parses failures correctly. → `gateway/cors`. ← nearly every module.

### Shared spine (`src/shared/`)

Reused beyond a single request (a future Realtime layer would reuse them per
subscriber), so they are deliberately **not** nested inside `rest/`.

- **`shared/types.ts`** — the core interfaces: `Env` (the `DB` binding + JWT
  config), `Claims`, and `AppContext`. Pure types; imported by almost everything.
- **`shared/db.ts`** — the only place D1 is touched: `query` / `queryOne` /
  `execute`, thin wrappers over `env.DB.prepare(...).bind(...)`. → `shared/types`.
  ← `rest/*`, `rls/policy-store`, `auth/*`, `shared/introspect`.
- **`shared/jwt.ts`** — HS256 sign/verify on Web Crypto, no dependency.
  `signJWT` (auth issues tokens) and `verifyJWT` (the gateway checks them).
  → `shared/types`, `shared/util`. ← `gateway/auth-middleware`, `auth/tokens`.
- **`shared/util.ts`** — primitives with no deps: `uuid()`, `nowISO()`, base64url
  codecs, `randomToken()`. The base64url codec is the shared encoding behind JWTs,
  PBKDF2 hashes, and refresh tokens. ← `shared/jwt`, `auth/password`, `auth/*`.
- **`shared/introspect.ts`** — schema introspection over SQLite `PRAGMA`s, with
  per-isolate caches. `getColumns()` powers `rest/validate`; `getForeignKeys()`
  powers the FK graph behind embeds. → `shared/db`. ← `rest/validate`, `rest/embed`.

### Data API (`src/rest/`)

The PostgREST-compatible layer under `/rest/v1`. Pipeline: **parse → validate →
resolve RLS → compile → run → format**.

- **`rest/routes.ts`** — the orchestrator. Dispatches by HTTP method to
  read/insert/update/remove, calls `rlsFor()` for every operation, runs the
  compiled SQL via `shared/db`, and maps raw SQLite constraint errors
  (`UNIQUE`, `NOT NULL`, …) to PostgREST error codes. Also holds the WITH CHECK
  enforcement logic (see RLS below) and the `compensate()` rollback for inserts.
  → `parser`, `validate`, `rls/engine`, `compiler/*`, `embed`, `response`, `rpc`,
  `shared/db`, `gateway/errors`. ← `gateway/router`.
- **`rest/types.ts`** — `QueryAST`, the contract between parser and compiler
  (`table`, `select`, `where` tree, `embeds`, `order`, paging, `returning`,
  `count`, upsert fields). Imported across the whole `rest/` layer.
- **`rest/parser/`** — URL → `QueryAST`. **Untrusted input enters here.**
  - `index.ts` — top-level: derives the table, walks every query param, assembles
    the `where` tree, paging, `on_conflict`/`columns`. → all sibling parsers.
  - `filters.ts` — `col=op.value` → `Filter` (eq/neq/gt/.../in/is, `not.`,
    quoted-value and `in.(...)` splitting). ← `index`, `logic`.
  - `logic.ts` — the `or=(...)`/`and=(...)` boolean trees, recursively. Exports
    `splitTop()` (paren-aware comma split) reused by the select parser.
  - `select.ts` — the `select` param: columns, `alias:col`, and one level of
    `alias:table(cols)` embeds. → `logic` (`splitTop`).
  - `modifiers.ts` — `order`/`limit`/`offset` and the `Prefer`/`Range`/`Accept`
    headers (return=, count=, resolution=, `.single()` detection).
- **`rest/compiler/`** — `QueryAST` → SQLite SQL. **Values are always bound;
  identifiers are validated then quoted.** RLS predicates are injected here.
  - `dialect.ts` — the low-level primitives: `quoteIdent()` (validate-then-quote),
    `bindValue()` (JS→D1 coercion: bool→0/1, object→JSON), `likePattern()`
    (`*`→`%`), and `compilePredicates()`, the WHERE builder that ANDs the filter
    tree with extra RLS predicates. The single chokepoint for SQL-injection
    safety. ← `compiler/select`, `compiler/mutate`, `rest/embed`, **and `rls/`**.
  - `select.ts` — `SELECT`/`COUNT` with ORDER BY + LIMIT/OFFSET. → `dialect`.
  - `mutate.ts` — `INSERT` (+ upsert/`ON CONFLICT`), `UPDATE`, `DELETE`, each
    `RETURNING *`. → `dialect`.
- **`rest/validate.ts`** — pre-flight check that the table and every referenced
  column exist. Critical on SQLite, where a quoted identifier that isn't a real
  column is silently treated as a **string literal** (wrong data instead of an
  error). → `shared/introspect`.
- **`rest/embed.ts`** — resolves FK embeds: finds the relationship via the FK
  graph, fetches related rows in one `IN (...)` query per embed **with the target
  table's RLS applied**, stitches them onto base rows, then projects to requested
  columns. → `shared/introspect`, `rls/engine`, `compiler/dialect`, `shared/db`.
- **`rest/response.ts`** — `QueryAST` + rows → PostgREST `Response`: `Content-Range`
  paging header, `return=minimal` → 204, `.single()` → one object or `PGRST116`.
  → `gateway/cors`, `gateway/errors`.
- **`rest/rpc.ts`** — `/rest/v1/rpc/{fn}`. SQLite has no stored procedures or
  PL/pgSQL, so database functions are **unsupported**. Every call returns the
  exact error a real Supabase project gives for an undefined function —
  `404 PGRST202` ("Could not find the function … in the schema cache") — which is
  indistinguishable to the client from a function that was never declared.
  → `gateway/errors`.

### RLS engine (`src/rls/`)

A sibling of `rest/`, not nested in it, because the future Realtime DO will reuse
it per subscriber. This is the **security boundary** — treat a bypass as a vuln.

- **`rls/policy-store.ts`** — reads the policy metadata tables (`rls_tables`,
  `rls_policies`) from D1: `isRlsEnabled()` and `loadPolicies()`. A table absent
  from `rls_tables` is **open** (frictionless local dev). → `shared/db`.
- **`rls/expr.ts`** — the heart of the design (largest file). A hand-written
  tokenizer + parser for a restricted SQL-subset policy DSL (comparisons, `and`/
  `or`, `auth.uid()`, `auth.role()`). `PolicyExpr.compile()` parses **once** and
  emits **both** `toSql()` (a parameterized SQLite predicate, for WHERE injection)
  and `eval()` (a JS row validator, for WITH CHECK) — so the read-path and
  write-path enforcement can never drift. → `gateway/errors`, `compiler/dialect`
  (`quoteIdent`, `Sql`).
- **`rls/engine.ts`** — `rlsFor(ctx, table, command)` → an `RlsDecision`:
  `service_role` and non-RLS tables short-circuit to `OPEN`; otherwise permissive
  policies are OR-combined into `using` predicates (injected by the compiler) and
  a `checkRow` validator. Encodes the Postgres semantics: deny-by-default, USING
  gates SELECT/UPDATE/DELETE rows, WITH CHECK (falling back to USING) gates writes.
  → `rls/expr`, `rls/policy-store`, `compiler/dialect` (type). ← `rest/routes`,
  `rest/embed`.

> **Note the one upward edge.** `rls/` imports `compiler/dialect` for `quoteIdent`
> / `Sql` / `compilePredicates`, and `rest/embed` imports `rls/engine`. `dialect`
> is the shared low-level SQL primitive both layers sit on; keep it dependency-free
> so this stays acyclic in spirit.

### Auth (`src/auth/`)

GoTrue-compatible endpoints under `/auth/v1` — the subset supabase-js's
`signUp`/`signInWithPassword`/`getUser`/`signOut`/`refreshSession` exercises.

- **`auth/routes.ts`** — the endpoint table: `/signup`, `/token`
  (password + refresh_token grants), `/user` (GET/PUT), `/logout`. Autoconfirms
  signups (no email delivery in the MVP). → `auth/password`, `auth/tokens`,
  `auth/users`, `shared/db`, `shared/util`, `gateway/*`. ← `gateway/router`.
- **`auth/tokens.ts`** — session lifecycle: `createSession` (mint access token +
  persist a refresh token), `refreshSession` (rotate: revoke old, issue new in the
  same session), `revokeSession` (logout). → `shared/jwt` (`signJWT`),
  `auth/users`, `shared/db`, `shared/util`.
- **`auth/users.ts`** — the `auth_users` row shape, `serializeUser()` (→ the
  supabase-js `User` object), and `getUserById`/`getUserByEmail` (the latter
  `COLLATE NOCASE`). → `shared/db`.
- **`auth/password.ts`** — PBKDF2-HMAC-SHA256 hashing on Web Crypto (no native
  bcrypt in Workers), stored as `pbkdf2$<iters>$<salt>$<hash>`, with a
  constant-time verify. → `shared/util` (base64url).

> **OAuth / social login is deferred** and will land here as new
> `/auth/v1/authorize` + `/auth/v1/callback` endpoints. We don't reimplement the
> OAuth *protocol* per provider — a runtime-agnostic client (e.g.
> [Arctic](https://arcticjs.dev), Fetch-based, Workers-native, ~50 providers,
> PKCE built in) handles the authorize-redirect and code→token exchange. What we
> *do* own is the GoTrue-shaped glue: the two endpoints with GoTrue's exact
> params + fragment-redirect contract, per-provider client secrets, short-lived
> PKCE **flow-state** storage (a D1 row or signed cookie, keyed by `state`),
> identity linking (an `auth_identities` table matching on email / provider+sub),
> and minting the session via the existing `createSession`.

### Schema (`packages/server/migrations/`)

- **`0000_auth.sql`** — the Auth tables: `auth_users`, `auth_sessions`,
  `auth_refresh_tokens` (with cascade FKs + indexes). Read alongside `auth/`.
- **`0001_rls_meta.sql`** — the RLS policy store that **replaces Postgres' built-in
  RLS**: `rls_tables` (which tables are enabled) and `rls_policies` (`command`,
  `roles` as a JSON array, `using_expr`, `check_expr`). Read by `rls/policy-store`.

### CLI (`packages/cli/src/`)

A separate package; provisions D1 + the Worker, generates the JWT secret and
anon/service keys, applies migrations, deploys, and prints supabase-js connection
details. `index.ts` is the interactive setup flow (`@clack/prompts`); `warpbase.ts`
is the dev command surface; `commands/` holds `db`, `gentypes`, `init`,
`lifecycle`; `wrangler.ts` shells out to wrangler; `keys.ts`/`config.ts`/`paths.ts`
are helpers. It depends only on its own files + wrangler — never on the server's
runtime modules.

## The two hard problems

1. **PostgREST on SQLite** — `rest/parser` turns the URL into an AST;
   `rest/compiler` turns the AST into SQLite SQL. Values are always bound;
   identifiers are validated then quoted. Dialect gaps (uuid, JSON, timestamps,
   `LIKE` wildcards, the string-literal-vs-column trap) live in `compiler/dialect`,
   `rest/validate`, and `shared/util`.
2. **RLS** — SQLite has none. `rls/engine` injects policy predicates into the
   compiler and validates written rows. This is the security boundary; treat a
   bypass as a vulnerability.

(A third — **Realtime change capture** via a Durable Object reading the `rest/`
write path — is designed for but deferred past the MVP.)

## How RLS is enforced per command

```mermaid
flowchart TD
  start(["rlsFor(ctx, table, command)"]) --> svc{"role ==<br/>service_role?"}
  svc -- yes --> open["OPEN<br/>no filter · checkRow = true"]
  svc -- no --> en{"RLS enabled<br/>for table?"}
  en -- "no (table absent)" --> open
  en -- yes --> load["load policies,<br/>filter by command + role"]
  load --> cmd{"command"}
  cmd -- "SELECT / DELETE" --> using["OR-combine USING<br/>→ WHERE predicate<br/>(deny-by-default ⇒ '0')"]
  cmd -- INSERT --> ins["OR-combine CHECK → checkRow<br/>insert RETURNING *, then validate;<br/>compensate() + 403 on violation"]
  cmd -- UPDATE --> upd["USING filters rows +<br/>probe candidates, apply patch in JS,<br/>checkRow BEFORE mutating"]
```

The two enforcement paths come from one parse in `rls/expr`:

- **SELECT / DELETE** — `using` predicate is ANDed into the `WHERE` by the
  compiler. Rows you can't see are never touched.
- **INSERT** — no row filter; `routes.insert` runs the `INSERT ... RETURNING *`,
  then `checkRow` validates each produced row. A violation triggers `compensate()`
  (a best-effort `DELETE` of the just-inserted ids) and a `403` — keeping it
  all-or-nothing.
- **UPDATE** — `using` filters which rows are updatable; additionally
  `routes.update` **probes the candidate rows first**, applies the patch in JS,
  and runs `checkRow` *before* mutating, so a violating update never corrupts data
  (matching Postgres aborting the statement).

`service_role` bypasses all of this (`rlsFor` returns `OPEN`).

## Two end-to-end walkthroughs

```mermaid
sequenceDiagram
  autonumber
  participant C as supabase-js
  participant MW as auth-middleware
  participant R as rest/routes
  participant P as parser
  participant V as validate
  participant RLS as rls/engine
  participant CMP as compiler
  participant DB as D1
  participant E as embed

  C->>MW: GET /rest/v1/posts?select=…&status=eq.published
  MW->>MW: verifyJWT → AppContext{role, userId}
  MW->>R: route()
  R->>P: parseRequest → QueryAST
  R->>V: validateTable (via introspect)
  R->>RLS: rlsFor(posts, SELECT)
  RLS-->>R: using predicate + checkRow
  R->>CMP: compileSelect(ast, using)
  CMP-->>R: { sql, params }
  R->>DB: query(sql, params)
  DB-->>R: base rows
  R->>E: resolveEmbeds (users + its own RLS)
  E->>DB: SELECT … WHERE fk IN (…)
  E-->>R: stitched rows
  R-->>C: JSON + Content-Range
```

**Read** — `GET /rest/v1/posts?select=title,author:users(name)&status=eq.published`

1. `index` → `auth-middleware` verifies the JWT → `AppContext{ role, userId }`.
2. `router` → `rest/routes.read`.
3. `parser` → `QueryAST` (one filter leaf + one embed).
4. `validate` confirms `posts`, `title`, `status` exist (via `introspect`).
5. `rlsFor(posts, SELECT)` → `using` predicate bound to `auth.uid()`.
6. `compiler/select` builds `SELECT * FROM "posts" WHERE (status = ?) AND (<rls>)`.
7. `shared/db.query` runs it; `embed` fetches `users` (with *its* RLS) and stitches.
8. `response` projects to `title` + `author`, adds `Content-Range`, returns JSON.

**Insert** — `POST /rest/v1/posts` with RLS on:

1–3. context → `routes.insert` → parse body + `columns`.
4. `validate` checks the write columns exist.
5. `rlsFor(posts, INSERT)` → a `checkRow` validator (no `using`).
6. `compiler/mutate` → `INSERT ... RETURNING *`; rows come back.
7. Every returned row must satisfy `checkRow`; if any fails → `compensate()`
   deletes them and a `403 (42501)` is thrown.
8. Otherwise `response` returns the rows (`201`) or `204` for `return=minimal`.

## Testing model

- **`test/unit`** — pure functions (parser, compiler, `PolicyExpr`); no emulator.
- **`test/contract`** — real `@supabase/supabase-js` against the Worker in
  Miniflare (`@cloudflare/vitest-pool-workers`). A feature is "compatible" only
  when a contract test proves it. Deferred features (Realtime/Storage/Functions)
  live as `describe.skip` specs under `test/contract/compat`.
- The CLI has its own vitest project (`bun run test:cli`).

See [ROADMAP.md](./ROADMAP.md) for milestone scope and [COMPATIBILITY.md](./COMPATIBILITY.md)
for the current support matrix.
