// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// M4 realtime tests: speak the Phoenix Channels wire protocol (the same frames
// @supabase/realtime-js sends) over a WebSocket opened against the Worker, and
// verify Broadcast and RLS-filtered Postgres Changes.

import { SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { makeClient } from "../harness/supabase";
import { addPolicy, createTable, enableRls } from "../harness/seed";

const TABLE = "rt_items";

type Frame = [string | null, string | null, string, string, any];

async function openSocket(token?: string) {
  const q = token ? `?token=${encodeURIComponent(token)}` : "";
  const resp = await SELF.fetch(`https://warpbase.test/realtime/v1/websocket${q}`, {
    headers: { Upgrade: "websocket" },
  });
  const ws = resp.webSocket!;
  ws.accept();
  const messages: Frame[] = [];
  const waiters: { pred: (m: Frame) => boolean; resolve: (m: Frame) => void }[] = [];
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data as string) as Frame;
    messages.push(m);
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i]!.pred(m)) { waiters[i]!.resolve(m); waiters.splice(i, 1); }
    }
  });
  const waitFor = (pred: (m: Frame) => boolean, ms = 1000): Promise<Frame> => {
    const found = messages.find(pred);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("timeout")), ms);
      waiters.push({ pred, resolve: (m) => { clearTimeout(t); resolve(m); } });
    });
  };
  const send = (f: Frame) => ws.send(JSON.stringify(f));
  return { ws, waitFor, send, close: () => ws.close() };
}

async function signUp(email: string) {
  const anon = await makeClient();
  const { data, error } = await anon.auth.signUp({ email, password: "password-12345" });
  if (error) throw error;
  return { id: data.user!.id, token: data.session!.access_token };
}

beforeAll(async () => {
  await createTable(TABLE);
  await enableRls(TABLE);
  await addPolicy({
    table: TABLE,
    name: "owner_all",
    using: "user_id = auth.uid()",
    check: "user_id = auth.uid()",
  });
});

describe.skip("M4 realtime — Phoenix protocol", () => {
  it("replies to heartbeats", async () => {
    const s = await openSocket();
    s.send([null, "h1", "phoenix", "heartbeat", {}]);
    const r = await s.waitFor((m) => m[3] === "phx_reply" && m[1] === "h1");
    expect(r[4].status).toBe("ok");
    s.close();
  });

  it("acknowledges a postgres_changes join with server-assigned ids", async () => {
    const s = await openSocket();
    s.send([
      "1", "1", "realtime:public:rt_items", "phx_join",
      { config: { postgres_changes: [{ event: "*", schema: "public", table: "rt_items" }] } },
    ]);
    const r = await s.waitFor((m) => m[3] === "phx_reply" && m[2] === "realtime:public:rt_items");
    expect(r[4].status).toBe("ok");
    expect(r[4].response.postgres_changes[0].id).toBe(0);
    s.close();
  });

  it("fans out broadcasts to other subscribers", async () => {
    const a = await openSocket();
    const b = await openSocket();
    for (const c of [a, b]) {
      c.send(["1", "1", "realtime:room", "phx_join", { config: { broadcast: { self: false } } }]);
      await c.waitFor((m) => m[3] === "phx_reply");
    }
    a.send([null, null, "realtime:room", "broadcast", { type: "broadcast", event: "msg", payload: { hello: "world" } }]);
    const got = await b.waitFor((m) => m[3] === "broadcast");
    expect(got[4].payload.hello).toBe("world");
    a.close();
    b.close();
  });

  it("delivers RLS-filtered postgres changes per subscriber", async () => {
    const alice = await signUp("alice-rt@example.com");
    const bob = await signUp("bob-rt@example.com");

    const s = await openSocket(alice.token);
    s.send([
      "1", "1", "realtime:public:rt_items", "phx_join",
      { config: { postgres_changes: [{ event: "*", schema: "public", table: "rt_items" }] } },
    ]);
    await s.waitFor((m) => m[3] === "phx_reply");

    // Alice's own insert is delivered to Alice.
    const aClient = await makeClient(alice.token);
    await aClient.from("rt_items").insert({ title: "alice-rt", user_id: alice.id });
    const change = await s.waitFor((m) => m[3] === "postgres_changes");
    expect(change[4].data.eventType).toBe("INSERT");
    expect(change[4].data.new.user_id).toBe(alice.id);
    expect(change[4].ids).toContain(0);

    // Bob's insert must NOT reach Alice's socket (per-subscriber RLS).
    const bClient = await makeClient(bob.token);
    await bClient.from("rt_items").insert({ title: "bob-rt", user_id: bob.id });
    await expect(
      s.waitFor((m) => m[3] === "postgres_changes" && m[4].data.new.user_id === bob.id, 300),
    ).rejects.toThrow();

    s.close();
  });
});
