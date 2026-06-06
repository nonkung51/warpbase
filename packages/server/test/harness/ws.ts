// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// WebSocket harness for realtime tests. Opens a Phoenix-protocol socket against
// the Worker via SELF.fetch upgrade and exposes send/waitFor helpers.
// Frames are Phoenix v2 arrays: [join_ref, ref, topic, event, payload].

import { SELF } from "cloudflare:test";

export type Frame = [string | null, string | null, string, string, any];

export interface Socket {
  ws: WebSocket;
  send: (frame: Frame) => void;
  waitFor: (pred: (m: Frame) => boolean, ms?: number) => Promise<Frame>;
  close: () => void;
}

export async function openSocket(token?: string): Promise<Socket> {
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
      const t = setTimeout(() => reject(new Error("timeout waiting for frame")), ms);
      waiters.push({ pred, resolve: (m) => { clearTimeout(t); resolve(m); } });
    });
  };

  return { ws, send: (f) => ws.send(JSON.stringify(f)), waitFor, close: () => ws.close() };
}

/** Join a postgres_changes channel and wait for the ack. */
export async function joinChanges(
  sock: Socket,
  topic: string,
  bindings: { event?: string; schema?: string; table: string; filter?: string }[],
): Promise<void> {
  sock.send(["1", "1", topic, "phx_join", { config: { postgres_changes: bindings } }]);
  await sock.waitFor((m) => m[3] === "phx_reply" && m[2] === topic);
}
