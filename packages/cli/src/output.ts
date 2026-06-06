// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Parse resource IDs out of wrangler command results. Wrangler can emit a
// structured newline-delimited JSON "output file" (set via
// WRANGLER_OUTPUT_FILE_DIRECTORY) — the robust primary source — and we fall back
// to scraping stdout for the TOML/JSON snippets wrangler prints. Pure functions,
// unit-tested with representative fixtures.

const UUID = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;

/** Parse newline-delimited JSON entries from a wrangler output file. */
export function parseOutputEntries(content: string): Record<string, unknown>[] {
  const entries: Record<string, unknown>[] = [];
  for (const line of content.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      entries.push(JSON.parse(t) as Record<string, unknown>);
    } catch {
      // ignore malformed lines
    }
  }
  return entries;
}

function findField(entries: Record<string, unknown>[], field: string): string | null {
  for (const e of entries) {
    const v = e[field];
    if (typeof v === "string" && v.length > 0) return v;
  }
  return null;
}

/** Extract a D1 database id from output-file entries, else stdout. */
export function parseD1Id(outputFile: string | null, stdout: string): string | null {
  if (outputFile) {
    const id = findField(parseOutputEntries(outputFile), "d1_id") ??
      findField(parseOutputEntries(outputFile), "database_id") ??
      findField(parseOutputEntries(outputFile), "id");
    if (id && UUID.test(id)) return id;
  }
  // stdout: `database_id = "..."` (TOML) or `"database_id": "..."` (JSON)
  const m = /database_id["']?\s*[:=]\s*["']([0-9a-fA-F-]{36})["']/.exec(stdout);
  if (m) return m[1]!;
  const any = UUID.exec(stdout);
  return any ? any[0] : null;
}

/** Extract the deployed Worker URL (workers.dev) from stdout, if present. */
export function parseWorkerUrl(stdout: string): string | null {
  const m = /https?:\/\/[a-z0-9.-]+\.workers\.dev/i.exec(stdout);
  return m ? m[0] : null;
}
