# warpbase example: todo-app

A tiny script that talks to a locally-running warpbase using the **unmodified
`@supabase/supabase-js`** client — the same code you'd write against Supabase.
It signs up a user, inserts todos, and reads back only *that user's* rows (RLS).

## Run it on your machine

From the repo root (no Cloudflare account needed — it all runs locally):

```bash
bun install

# 1. One-time local setup: system tables, then this app's todos table + RLS
#    policy (in seed.sql). Done while the server is stopped.
bun run warpbase migration up
bun run warpbase db exec examples/todo-app/seed.sql

# 2. Start the local backend (runs in the background on http://localhost:8787).
bun run warpbase start

# 3. Run the example.
node examples/todo-app/index.mjs

# When you're done:
bun run warpbase stop
```

Expected output:

```
signed up: demo+...@example.com → <uuid>
my todos: [
  { id: 1, title: 'buy milk', done: 0 },
  { id: 2, title: 'ship warpbase', done: 0 }
]
```

## What it demonstrates

```js
import { createClient } from "@supabase/supabase-js";

const supabase = createClient("http://localhost:8787", ANON_KEY);

await supabase.auth.signUp({ email, password });
await supabase.from("todos").insert({ title: "buy milk", user_id });
const { data } = await supabase.from("todos").select("*"); // only *your* todos
```

`ANON_KEY` is a **static, pre-issued** key — just like Supabase's
`SUPABASE_ANON_KEY`. The example reads it from `WARPBASE_ANON_KEY` (defaulting to
warpbase's fixed local anon key, the one `warpbase status` prints). You never
sign keys in app code — the JWT secret stays on the server.
