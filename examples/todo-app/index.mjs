// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Minimal demo: the unmodified @supabase/supabase-js client against warpbase.
// Start the backend first with `bun run warpbase start`. See README.md.

import { createClient } from "@supabase/supabase-js";

const URL = process.env.WARPBASE_URL ?? "http://localhost:8787";

const ANON_KEY = process.env.WARPBASE_ANON_KEY ?? "";

const supabase = createClient(URL, ANON_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const email = `demo+${Date.now()}@example.com`;
const { data: signUp, error: signUpErr } = await supabase.auth.signUp({ email, password: "password-12345" });
if (signUpErr) throw signUpErr;
console.log("signed up:", signUp.user.email, "→", signUp.user.id);

// supabase-js now carries the user's access token on this client.
const userId = signUp.user.id;
await supabase.from("todos").insert([
  { title: "buy milk", user_id: userId },
  { title: "ship warpbase", user_id: userId },
]);

const { data: todos, error } = await supabase.from("todos").select("id, title, done").order("id");
if (error) throw error;
console.log("my todos:", todos);
