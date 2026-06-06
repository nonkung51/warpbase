// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors

import type { Env } from "./types";

/** Run a query returning all rows. */
export async function query<T = Record<string, unknown>>(
  env: Env,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const res = await env.DB.prepare(sql).bind(...params).all<T>();
  return res.results ?? [];
}

/** Run a query returning the first row, or null. */
export async function queryOne<T = Record<string, unknown>>(
  env: Env,
  sql: string,
  params: unknown[] = [],
): Promise<T | null> {
  const row = await env.DB.prepare(sql).bind(...params).first<T>();
  return (row as T) ?? null;
}

/** Execute a write; returns D1's run metadata. */
export async function execute(
  env: Env,
  sql: string,
  params: unknown[] = [],
): Promise<D1Result> {
  return env.DB.prepare(sql).bind(...params).run();
}
