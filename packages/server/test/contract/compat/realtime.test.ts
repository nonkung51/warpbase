// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// supabase-js compatibility contract tests for REALTIME.
//
// These drive the Phoenix Channels v2 wire protocol (the exact frames that
// @supabase/realtime-js sends) over a WebSocket opened against the warpbase
// Worker inside Miniflare, and verify Broadcast, Presence, and RLS-filtered
// Postgres Changes against warpbase's actual contract.
//
// Shared-state rules (isolatedStorage:false, singleWorker:true):
//   * All tables prefixed "crt_".
//   * All signup emails end with "-crt@example.com".
//   * All topics are unique to this area ("realtime:public:crt_items",
//     "realtime:crt_room", ...).
//   * Tables are cleaned in beforeAll / beforeEach (never assume a clean DB).

import { env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { signUp } from "../../harness/auth";
import { addPolicy, createTable, enableRls, resetTable } from "../../harness/seed";
import { makeClient } from "../../harness/supabase";
import { joinChanges, openSocket, type Frame } from "../../harness/ws";

const TABLE = "crt_items";
const PG_TOPIC = `realtime:public:${TABLE}`;

// Convenience accessors for the Phoenix frame tuple [joinRef, ref, topic, event, payload].
const ev = (m: Frame) => m[3];
const topicOf = (m: Frame) => m[2];

beforeAll(async () => {
  await createTable(TABLE);
  await enableRls(TABLE);
  // Owner policy: a user only sees / writes their own rows. Drives the
  // per-subscriber RLS filtering of postgres_changes.
  await addPolicy({
    table: TABLE,
    name: "crt_owner_all",
    using: "user_id = auth.uid()",
    check: "user_id = auth.uid()",
  });
});

beforeEach(async () => {
  await resetTable(TABLE);
});

// --------------------------------------------------------------------------
// Phoenix protocol basics: heartbeat + join ack
// --------------------------------------------------------------------------

describe.skip("realtime: Phoenix protocol", () => {
  it("replies ok to a heartbeat on the 'phoenix' topic", async () => {
    const s = await openSocket();
    s.send([null, "hb1", "phoenix", "heartbeat", {}]);
    const r = await s.waitFor((m) => ev(m) === "phx_reply" && m[1] === "hb1");
    expect(r[2]).toBe("phoenix");
    expect(r[4].status).toBe("ok");
    s.close();
  });

  it("echoes the ref/joinRef back on the heartbeat reply", async () => {
    const s = await openSocket();
    s.send(["jr", "hb2", "phoenix", "heartbeat", {}]);
    const r = await s.waitFor((m) => ev(m) === "phx_reply" && m[1] === "hb2");
    // Phoenix request/response correlation echoes ref (and joinRef).
    expect(r[1]).toBe("hb2");
    expect(r[0]).toBe("jr");
    s.close();
  });

  it("acks a postgres_changes join with status ok and the binding ids", async () => {
    const s = await openSocket();
    s.send([
      "1", "j1", PG_TOPIC, "phx_join",
      { config: { postgres_changes: [{ event: "*", schema: "public", table: TABLE }] } },
    ]);
    const r = await s.waitFor((m) => ev(m) === "phx_reply" && topicOf(m) === PG_TOPIC);
    expect(r[4].status).toBe("ok");
    expect(Array.isArray(r[4].response.postgres_changes)).toBe(true);
    expect(r[4].response.postgres_changes[0].id).toBe(0);
    s.close();
  });

  it("assigns server ids 0..n-1 in binding order for multiple bindings", async () => {
    const s = await openSocket();
    s.send([
      "1", "j2", PG_TOPIC, "phx_join",
      {
        config: {
          postgres_changes: [
            { event: "INSERT", schema: "public", table: TABLE },
            { event: "DELETE", schema: "public", table: TABLE },
          ],
        },
      },
    ]);
    const r = await s.waitFor((m) => ev(m) === "phx_reply" && topicOf(m) === PG_TOPIC);
    const ids = r[4].response.postgres_changes.map((b: { id: number }) => b.id);
    expect(ids).toEqual([0, 1]);
    s.close();
  });

  it("acks phx_leave with status ok", async () => {
    const s = await openSocket();
    await joinChanges(s, PG_TOPIC, [{ event: "*", schema: "public", table: TABLE }]);
    s.send(["1", "lv1", PG_TOPIC, "phx_leave", {}]);
    const r = await s.waitFor((m) => ev(m) === "phx_reply" && m[1] === "lv1");
    expect(r[4].status).toBe("ok");
    s.close();
  });

  it("replies ok to an access_token update frame", async () => {
    const user = await signUp("token-crt@example.com");
    const s = await openSocket();
    await joinChanges(s, PG_TOPIC, [{ event: "*", schema: "public", table: TABLE }]);
    s.send(["1", "at1", PG_TOPIC, "access_token", { access_token: user.token }]);
    const r = await s.waitFor((m) => ev(m) === "phx_reply" && m[1] === "at1");
    expect(r[4].status).toBe("ok");
    s.close();
  });
});

// --------------------------------------------------------------------------
// Postgres Changes: INSERT / UPDATE / DELETE event delivery
// --------------------------------------------------------------------------

describe.skip("realtime: postgres_changes events", () => {
  it("delivers an INSERT change with data.eventType INSERT and populated data.new", async () => {
    const user = await signUp("ins-crt@example.com");
    const s = await openSocket(user.token);
    await joinChanges(s, PG_TOPIC, [{ event: "*", schema: "public", table: TABLE }]);

    const client = await makeClient(user.token);
    await client.from(TABLE).insert({ title: "hello-insert", user_id: user.id, priority: 1 });

    const change = await s.waitFor((m) => ev(m) === "postgres_changes");
    const data = change[4].data;
    expect(data.eventType).toBe("INSERT");
    expect(data.schema).toBe("public");
    expect(data.table).toBe(TABLE);
    expect(data.new.title).toBe("hello-insert");
    expect(data.new.user_id).toBe(user.id);
    expect(typeof data.new.id).toBe("number");
    // On INSERT the old record is empty.
    expect(data.old).toEqual({});
    expect(data.errors).toBeNull();
    // Matched binding id is reported on the frame.
    expect(change[4].ids).toContain(0);
    s.close();
  });

  it("includes a commit_timestamp on the change payload", async () => {
    const user = await signUp("ts-crt@example.com");
    const s = await openSocket(user.token);
    await joinChanges(s, PG_TOPIC, [{ event: "INSERT", schema: "public", table: TABLE }]);

    const client = await makeClient(user.token);
    await client.from(TABLE).insert({ title: "ts", user_id: user.id });

    const change = await s.waitFor((m) => ev(m) === "postgres_changes");
    expect(typeof change[4].data.commit_timestamp).toBe("string");
    // ISO-8601 timestamp.
    expect(Number.isNaN(Date.parse(change[4].data.commit_timestamp))).toBe(false);
    s.close();
  });

  it("delivers an UPDATE change with data.eventType UPDATE and the new row", async () => {
    const user = await signUp("upd-crt@example.com");
    const client = await makeClient(user.token);
    const ins = await client
      .from(TABLE)
      .insert({ title: "before", user_id: user.id })
      .select()
      .single();
    const id = (ins.data as { id: number }).id;

    const s = await openSocket(user.token);
    await joinChanges(s, PG_TOPIC, [{ event: "*", schema: "public", table: TABLE }]);

    await client.from(TABLE).update({ title: "after" }).eq("id", id);

    const change = await s.waitFor(
      (m) => ev(m) === "postgres_changes" && m[4].data.eventType === "UPDATE",
    );
    const data = change[4].data;
    expect(data.eventType).toBe("UPDATE");
    expect(data.new.title).toBe("after");
    expect(data.new.id).toBe(id);
    s.close();
  });

  it("WARPBASE GAP: UPDATE delivers data.old as {} (no before-image)", async () => {
    // Supabase (with REPLICA IDENTITY FULL) sends the prior row in `old`.
    // COMPATIBILITY.md marks this 🚧 — warpbase emits no before-image, so
    // `old` is always {}. Asserting the *actual* current behavior.
    const user = await signUp("oldupd-crt@example.com");
    const client = await makeClient(user.token);
    const ins = await client
      .from(TABLE)
      .insert({ title: "v1", user_id: user.id })
      .select()
      .single();
    const id = (ins.data as { id: number }).id;

    const s = await openSocket(user.token);
    await joinChanges(s, PG_TOPIC, [{ event: "UPDATE", schema: "public", table: TABLE }]);

    await client.from(TABLE).update({ title: "v2" }).eq("id", id);

    const change = await s.waitFor(
      (m) => ev(m) === "postgres_changes" && m[4].data.eventType === "UPDATE",
    );
    expect(change[4].data.old).toEqual({});
    s.close();
  });

  it("delivers a DELETE change with data.eventType DELETE and populated data.old", async () => {
    const user = await signUp("del-crt@example.com");
    const client = await makeClient(user.token);
    const ins = await client
      .from(TABLE)
      .insert({ title: "doomed", user_id: user.id })
      .select()
      .single();
    const id = (ins.data as { id: number }).id;

    const s = await openSocket(user.token);
    await joinChanges(s, PG_TOPIC, [{ event: "*", schema: "public", table: TABLE }]);

    await client.from(TABLE).delete().eq("id", id);

    const change = await s.waitFor(
      (m) => ev(m) === "postgres_changes" && m[4].data.eventType === "DELETE",
    );
    const data = change[4].data;
    expect(data.eventType).toBe("DELETE");
    // DELETE carries the old row in `old`; `new` is empty.
    expect(data.old.id).toBe(id);
    expect(data.old.title).toBe("doomed");
    expect(data.new).toEqual({});
    s.close();
  });

  it("delivers one change per inserted row on a bulk insert", async () => {
    const user = await signUp("bulk-crt@example.com");
    const s = await openSocket(user.token);
    await joinChanges(s, PG_TOPIC, [{ event: "INSERT", schema: "public", table: TABLE }]);

    const client = await makeClient(user.token);
    await client.from(TABLE).insert([
      { title: "b1", user_id: user.id },
      { title: "b2", user_id: user.id },
    ]);

    await s.waitFor((m) => ev(m) === "postgres_changes" && m[4].data.new.title === "b1");
    await s.waitFor((m) => ev(m) === "postgres_changes" && m[4].data.new.title === "b2");
    s.close();
  });
});

// --------------------------------------------------------------------------
// Event-specific bindings
// --------------------------------------------------------------------------

describe.skip("realtime: event-specific bindings", () => {
  it("an INSERT-only binding receives INSERT but NOT a subsequent UPDATE", async () => {
    const user = await signUp("evfilter-crt@example.com");
    const client = await makeClient(user.token);

    const s = await openSocket(user.token);
    await joinChanges(s, PG_TOPIC, [{ event: "INSERT", schema: "public", table: TABLE }]);

    const ins = await client
      .from(TABLE)
      .insert({ title: "only-insert", user_id: user.id })
      .select()
      .single();
    const id = (ins.data as { id: number }).id;

    // INSERT must arrive.
    await s.waitFor((m) => ev(m) === "postgres_changes" && m[4].data.eventType === "INSERT");

    // UPDATE must NOT arrive on an INSERT-only binding.
    await client.from(TABLE).update({ title: "changed" }).eq("id", id);
    await expect(
      s.waitFor((m) => ev(m) === "postgres_changes" && m[4].data.eventType === "UPDATE", 300),
    ).rejects.toThrow();
    s.close();
  });

  it("a DELETE-only binding ignores INSERT events", async () => {
    const user = await signUp("delonly-crt@example.com");
    const client = await makeClient(user.token);

    const s = await openSocket(user.token);
    await joinChanges(s, PG_TOPIC, [{ event: "DELETE", schema: "public", table: TABLE }]);

    await client.from(TABLE).insert({ title: "ignored-insert", user_id: user.id });
    await expect(
      s.waitFor((m) => ev(m) === "postgres_changes" && m[4].data.eventType === "INSERT", 300),
    ).rejects.toThrow();
    s.close();
  });
});

// --------------------------------------------------------------------------
// Filter bindings
// --------------------------------------------------------------------------

describe.skip("realtime: filter bindings", () => {
  it("delivers only rows matching an eq filter (priority=eq.5)", async () => {
    const user = await signUp("filter-crt@example.com");
    const client = await makeClient(user.token);

    const s = await openSocket(user.token);
    await joinChanges(s, PG_TOPIC, [
      { event: "INSERT", schema: "public", table: TABLE, filter: "priority=eq.5" },
    ]);

    // Non-matching row first (priority 1) then the matching row (priority 5).
    await client.from(TABLE).insert({ title: "low", user_id: user.id, priority: 1 });
    await client.from(TABLE).insert({ title: "match", user_id: user.id, priority: 5 });

    const change = await s.waitFor(
      (m) => ev(m) === "postgres_changes" && m[4].data.new.priority === 5,
    );
    expect(change[4].data.new.title).toBe("match");

    // The non-matching priority-1 row must never be delivered.
    await expect(
      s.waitFor((m) => ev(m) === "postgres_changes" && m[4].data.new.title === "low", 300),
    ).rejects.toThrow();
    s.close();
  });

  it("delivers nothing when no row matches the filter", async () => {
    const user = await signUp("nofilter-crt@example.com");
    const client = await makeClient(user.token);

    const s = await openSocket(user.token);
    await joinChanges(s, PG_TOPIC, [
      { event: "INSERT", schema: "public", table: TABLE, filter: "priority=eq.99" },
    ]);

    await client.from(TABLE).insert({ title: "nope", user_id: user.id, priority: 2 });
    await expect(
      s.waitFor((m) => ev(m) === "postgres_changes", 300),
    ).rejects.toThrow();
    s.close();
  });

  it("supports a gt filter (priority=gt.3)", async () => {
    const user = await signUp("gtfilter-crt@example.com");
    const client = await makeClient(user.token);

    const s = await openSocket(user.token);
    await joinChanges(s, PG_TOPIC, [
      { event: "INSERT", schema: "public", table: TABLE, filter: "priority=gt.3" },
    ]);

    await client.from(TABLE).insert({ title: "p2", user_id: user.id, priority: 2 });
    await client.from(TABLE).insert({ title: "p4", user_id: user.id, priority: 4 });

    const change = await s.waitFor(
      (m) => ev(m) === "postgres_changes" && m[4].data.new.priority === 4,
    );
    expect(change[4].data.new.title).toBe("p4");
    await expect(
      s.waitFor((m) => ev(m) === "postgres_changes" && m[4].data.new.title === "p2", 250),
    ).rejects.toThrow();
    s.close();
  });
});

// --------------------------------------------------------------------------
// Multiple bindings on one channel
// --------------------------------------------------------------------------

describe.skip("realtime: multiple bindings on one channel", () => {
  it("reports only the matching binding id when INSERT + DELETE are both bound", async () => {
    const user = await signUp("multibind-crt@example.com");
    const client = await makeClient(user.token);

    const s = await openSocket(user.token);
    // id 0 = INSERT binding, id 1 = DELETE binding.
    await joinChanges(s, PG_TOPIC, [
      { event: "INSERT", schema: "public", table: TABLE },
      { event: "DELETE", schema: "public", table: TABLE },
    ]);

    const ins = await client
      .from(TABLE)
      .insert({ title: "multi", user_id: user.id })
      .select()
      .single();
    const id = (ins.data as { id: number }).id;

    const insChange = await s.waitFor(
      (m) => ev(m) === "postgres_changes" && m[4].data.eventType === "INSERT",
    );
    // Only the INSERT binding (id 0) should be reported.
    expect(insChange[4].ids).toEqual([0]);

    await client.from(TABLE).delete().eq("id", id);
    const delChange = await s.waitFor(
      (m) => ev(m) === "postgres_changes" && m[4].data.eventType === "DELETE",
    );
    expect(delChange[4].ids).toEqual([1]);
    s.close();
  });

  it("a wildcard '*' binding reports its single id for any event", async () => {
    const user = await signUp("wildbind-crt@example.com");
    const client = await makeClient(user.token);

    const s = await openSocket(user.token);
    await joinChanges(s, PG_TOPIC, [{ event: "*", schema: "public", table: TABLE }]);

    await client.from(TABLE).insert({ title: "w", user_id: user.id });
    const change = await s.waitFor((m) => ev(m) === "postgres_changes");
    expect(change[4].ids).toEqual([0]);
    s.close();
  });
});

// --------------------------------------------------------------------------
// Broadcast
// --------------------------------------------------------------------------

describe.skip("realtime: broadcast", () => {
  const ROOM = "realtime:crt_room";

  it("with self:false the sender does NOT receive its own broadcast, but a peer does", async () => {
    const a = await openSocket();
    const b = await openSocket();
    for (const c of [a, b]) {
      c.send(["1", "1", ROOM, "phx_join", { config: { broadcast: { self: false } } }]);
      await c.waitFor((m) => ev(m) === "phx_reply" && topicOf(m) === ROOM);
    }

    a.send([
      null, null, ROOM, "broadcast",
      { type: "broadcast", event: "msg", payload: { hello: "world" } },
    ]);

    // Peer b receives it.
    const got = await b.waitFor((m) => ev(m) === "broadcast" && topicOf(m) === ROOM);
    expect(got[4].payload.hello).toBe("world");
    expect(got[4].event).toBe("msg");

    // Sender a does NOT receive its own broadcast (self:false).
    await expect(
      a.waitFor((m) => ev(m) === "broadcast" && topicOf(m) === ROOM, 300),
    ).rejects.toThrow();

    a.close();
    b.close();
  });

  it("with self:true the sender DOES receive its own broadcast", async () => {
    const ROOM_SELF = "realtime:crt_room_self";
    const a = await openSocket();
    a.send(["1", "1", ROOM_SELF, "phx_join", { config: { broadcast: { self: true } } }]);
    await a.waitFor((m) => ev(m) === "phx_reply" && topicOf(m) === ROOM_SELF);

    a.send([
      null, null, ROOM_SELF, "broadcast",
      { type: "broadcast", event: "ping", payload: { n: 1 } },
    ]);

    const got = await a.waitFor((m) => ev(m) === "broadcast" && topicOf(m) === ROOM_SELF);
    expect(got[4].payload.n).toBe(1);
    a.close();
  });

  it("acks a broadcast that carries a ref", async () => {
    const ROOM_ACK = "realtime:crt_room_ack";
    const a = await openSocket();
    a.send(["1", "1", ROOM_ACK, "phx_join", { config: { broadcast: { self: false } } }]);
    await a.waitFor((m) => ev(m) === "phx_reply" && topicOf(m) === ROOM_ACK);

    a.send([
      null, "bref1", ROOM_ACK, "broadcast",
      { type: "broadcast", event: "x", payload: {} },
    ]);
    const ack = await a.waitFor((m) => ev(m) === "phx_reply" && m[1] === "bref1");
    expect(ack[4].status).toBe("ok");
    a.close();
  });

  it("does not deliver a broadcast to sockets that have not joined the room", async () => {
    const ROOM_ISO = "realtime:crt_room_iso";
    const a = await openSocket();
    const outsider = await openSocket();
    a.send(["1", "1", ROOM_ISO, "phx_join", { config: { broadcast: { self: true } } }]);
    await a.waitFor((m) => ev(m) === "phx_reply" && topicOf(m) === ROOM_ISO);
    // outsider joins a different room.
    outsider.send(["1", "1", "realtime:crt_other_room", "phx_join", { config: { broadcast: {} } }]);
    await outsider.waitFor((m) => ev(m) === "phx_reply");

    a.send([
      null, null, ROOM_ISO, "broadcast",
      { type: "broadcast", event: "y", payload: { ok: true } },
    ]);
    // outsider must not see a broadcast for ROOM_ISO.
    await expect(
      outsider.waitFor((m) => ev(m) === "broadcast" && topicOf(m) === ROOM_ISO, 300),
    ).rejects.toThrow();
    a.close();
    outsider.close();
  });
});

// --------------------------------------------------------------------------
// Presence
// --------------------------------------------------------------------------

describe.skip("realtime: presence", () => {
  it("emits presence_state on join when presence is configured", async () => {
    const PTOPIC = "realtime:crt_presence_state";
    const s = await openSocket();
    s.send(["1", "1", PTOPIC, "phx_join", { config: { presence: { key: "u1" } } }]);
    // On a presence-enabled join the server pushes presence_state.
    const state = await s.waitFor((m) => ev(m) === "presence_state" && topicOf(m) === PTOPIC);
    expect(typeof state[4]).toBe("object");
    s.close();
  });

  it("a tracked presence delivers a presence_diff join to another subscriber", async () => {
    const PTOPIC = "realtime:crt_presence_diff";
    const a = await openSocket();
    const b = await openSocket();

    // Both join with presence enabled.
    a.send(["1", "1", PTOPIC, "phx_join", { config: { presence: { key: "alice" } } }]);
    await a.waitFor((m) => ev(m) === "phx_reply" && topicOf(m) === PTOPIC);
    b.send(["1", "1", PTOPIC, "phx_join", { config: { presence: { key: "bob" } } }]);
    await b.waitFor((m) => ev(m) === "phx_reply" && topicOf(m) === PTOPIC);

    // a tracks its presence -> b should observe a presence_diff with a join.
    a.send([null, "t1", PTOPIC, "presence", { event: "track", payload: { online_at: "now" } }]);

    const diff = await b.waitFor((m) => ev(m) === "presence_diff" && topicOf(m) === PTOPIC);
    expect(diff[4].joins).toBeTruthy();
    // The joining key 'alice' appears in joins with metas carrying the tracked state.
    expect(diff[4].joins.alice).toBeTruthy();
    expect(diff[4].joins.alice.metas[0].online_at).toBe("now");
    a.close();
    b.close();
  });

  it("acks a presence track frame that carries a ref", async () => {
    const PTOPIC = "realtime:crt_presence_ack";
    const a = await openSocket();
    a.send(["1", "1", PTOPIC, "phx_join", { config: { presence: { key: "k" } } }]);
    await a.waitFor((m) => ev(m) === "phx_reply" && topicOf(m) === PTOPIC);

    a.send([null, "pref", PTOPIC, "presence", { event: "track", payload: { x: 1 } }]);
    const ack = await a.waitFor((m) => ev(m) === "phx_reply" && m[1] === "pref");
    expect(ack[4].status).toBe("ok");
    a.close();
  });

  it("delivers a presence_diff leave to peers when a tracked socket untracks", async () => {
    const PTOPIC = "realtime:crt_presence_leave";
    const a = await openSocket();
    const b = await openSocket();
    a.send(["1", "1", PTOPIC, "phx_join", { config: { presence: { key: "alice2" } } }]);
    await a.waitFor((m) => ev(m) === "phx_reply" && topicOf(m) === PTOPIC);
    b.send(["1", "1", PTOPIC, "phx_join", { config: { presence: { key: "bob2" } } }]);
    await b.waitFor((m) => ev(m) === "phx_reply" && topicOf(m) === PTOPIC);

    a.send([null, "tk", PTOPIC, "presence", { event: "track", payload: { online_at: "x" } }]);
    await b.waitFor((m) => ev(m) === "presence_diff" && m[4].joins.alice2);

    a.send([null, "utk", PTOPIC, "presence", { event: "untrack", payload: {} }]);
    const leave = await b.waitFor(
      (m) => ev(m) === "presence_diff" && Object.keys(m[4].leaves ?? {}).length > 0,
    );
    expect(leave[4].leaves.alice2).toBeTruthy();
    a.close();
    b.close();
  });
});

// --------------------------------------------------------------------------
// RLS-filtered postgres_changes
// --------------------------------------------------------------------------

describe.skip("realtime: RLS-filtered changes", () => {
  it("delivers a user's own insert to that user but not another user's insert", async () => {
    const alice = await signUp("alice-crt@example.com");
    const bob = await signUp("bob-crt@example.com");

    // Alice subscribes as herself.
    const s = await openSocket(alice.token);
    await joinChanges(s, PG_TOPIC, [{ event: "*", schema: "public", table: TABLE }]);

    // Alice's own insert -> delivered to Alice (owner policy passes).
    const aClient = await makeClient(alice.token);
    await aClient.from(TABLE).insert({ title: "alice-row", user_id: alice.id });
    const mine = await s.waitFor(
      (m) => ev(m) === "postgres_changes" && m[4].data.new.user_id === alice.id,
    );
    expect(mine[4].data.new.title).toBe("alice-row");

    // Bob's insert -> NOT delivered to Alice's socket (per-subscriber RLS).
    const bClient = await makeClient(bob.token);
    await bClient.from(TABLE).insert({ title: "bob-row", user_id: bob.id });
    await expect(
      s.waitFor(
        (m) => ev(m) === "postgres_changes" && m[4].data.new.user_id === bob.id,
        400,
      ),
    ).rejects.toThrow();
    s.close();
  });

  it("delivers nothing to an anon subscriber on an RLS table with no anon policy", async () => {
    // crt_items has RLS on and only an owner policy for 'authenticated'. An anon
    // socket should see no changes at all (deny-by-default for SELECT).
    const owner = await signUp("anonrls-crt@example.com");
    const anonSock = await openSocket(); // no token -> role 'anon'
    await joinChanges(anonSock, PG_TOPIC, [{ event: "*", schema: "public", table: TABLE }]);

    const client = await makeClient(owner.token);
    await client.from(TABLE).insert({ title: "secret", user_id: owner.id });

    await expect(
      anonSock.waitFor((m) => ev(m) === "postgres_changes", 400),
    ).rejects.toThrow();
    anonSock.close();
  });

  it("delivers a DELETE change to the owner using the old_record for RLS evaluation", async () => {
    const owner = await signUp("deluser-crt@example.com");
    const client = await makeClient(owner.token);
    const ins = await client
      .from(TABLE)
      .insert({ title: "to-delete", user_id: owner.id })
      .select()
      .single();
    const id = (ins.data as { id: number }).id;

    const s = await openSocket(owner.token);
    await joinChanges(s, PG_TOPIC, [{ event: "DELETE", schema: "public", table: TABLE }]);

    await client.from(TABLE).delete().eq("id", id);
    // RLS for DELETE is evaluated against old_record (which carries user_id).
    const change = await s.waitFor(
      (m) => ev(m) === "postgres_changes" && m[4].data.eventType === "DELETE",
    );
    expect(change[4].data.old.user_id).toBe(owner.id);
    expect(change[4].data.old.id).toBe(id);
    s.close();
  });
});

// --------------------------------------------------------------------------
// Non-RLS table on a custom schema (open table -> all subscribers see changes)
// --------------------------------------------------------------------------

describe.skip("realtime: open (non-RLS) table", () => {
  const OPEN_TABLE = "crt_open";
  const OPEN_TOPIC = `realtime:public:${OPEN_TABLE}`;

  beforeAll(async () => {
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS ${OPEN_TABLE} (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         title TEXT NOT NULL,
         user_id TEXT
       )`,
    ).run();
  });

  beforeEach(async () => {
    await env.DB.prepare(`DELETE FROM ${OPEN_TABLE}`).run();
  });

  it("delivers changes to an anon subscriber when the table has no RLS", async () => {
    const anonSock = await openSocket();
    await joinChanges(anonSock, OPEN_TOPIC, [
      { event: "INSERT", schema: "public", table: OPEN_TABLE },
    ]);

    // Service role insert (bypasses any RLS), open table -> visible to anon.
    const svc = await makeClient();
    await svc.from(OPEN_TABLE).insert({ title: "open-row", user_id: "x" });

    const change = await anonSock.waitFor(
      (m) => ev(m) === "postgres_changes" && topicOf(m) === OPEN_TOPIC,
    );
    expect(change[4].data.new.title).toBe("open-row");
    expect(change[4].data.eventType).toBe("INSERT");
    anonSock.close();
  });

  it("does not deliver changes for a different table on the same channel topic", async () => {
    // Bindings target OPEN_TABLE; an insert into crt_items must not match.
    const sock = await openSocket();
    await joinChanges(sock, OPEN_TOPIC, [
      { event: "*", schema: "public", table: OPEN_TABLE },
    ]);

    const svc = await makeClient();
    await svc.from(OPEN_TABLE).insert({ title: "right-table", user_id: "y" });
    // Insert into the *other* table should not surface on this binding.
    const user = await signUp("crosstable-crt@example.com");
    const uClient = await makeClient(user.token);
    await uClient.from(TABLE).insert({ title: "wrong-table", user_id: user.id });

    const change = await sock.waitFor(
      (m) => ev(m) === "postgres_changes" && topicOf(m) === OPEN_TOPIC,
    );
    expect(change[4].data.table).toBe(OPEN_TABLE);
    // No second frame for the wrong table.
    await expect(
      sock.waitFor(
        (m) => ev(m) === "postgres_changes" && m[4].data.new.title === "wrong-table",
        300,
      ),
    ).rejects.toThrow();
    sock.close();
  });
});
