// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Parse the `select` param: column lists, aliases (alias:col), and embedded
// resources / FK joins (alias:table(cols)). One level of embedding is supported.

import { HttpError } from "../../gateway/errors";
import type { EmbeddedResource, SelectColumn } from "../types";
import { splitTop } from "./logic";

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface ParsedSelect {
  columns: SelectColumn[];
  embeds: EmbeddedResource[];
}

function parseColumn(token: string): SelectColumn {
  const colon = token.indexOf(":");
  if (colon !== -1) {
    const alias = token.slice(0, colon).trim();
    const column = token.slice(colon + 1).trim();
    if (!IDENT.test(alias) || !IDENT.test(column)) throw new HttpError(400, `invalid select term: ${token}`);
    return { column, alias };
  }
  if (token !== "*" && !IDENT.test(token)) throw new HttpError(400, `invalid select term: ${token}`);
  return { column: token };
}

function parseColumns(inner: string): SelectColumn[] {
  const t = inner.trim();
  if (t === "" || t === "*") return [{ column: "*" }];
  return splitTop(t).map(parseColumn);
}

// Parse one embedded resource term: `[alias:]table(cols)`. `open` is the index
// of the "(" that the caller already located.
function parseEmbed(token: string, open: number): EmbeddedResource {
  const head = token.slice(0, open);
  const close = token.lastIndexOf(")");
  if (close < open) throw new HttpError(400, `unbalanced parentheses in select: ${token}`);
  const inner = token.slice(open + 1, close);

  const colon = head.indexOf(":");
  const alias = (colon !== -1 ? head.slice(0, colon) : head).trim();
  const table = (colon !== -1 ? head.slice(colon + 1) : head).trim();
  if (!IDENT.test(alias) || !IDENT.test(table)) throw new HttpError(400, `invalid embed: ${token}`);
  if (inner.includes("(")) throw new HttpError(501, "nested embeds are not supported yet", "postgrest", "PGRST501");
  return { alias, table, select: parseColumns(inner) };
}

export function parseSelect(raw: string | null): ParsedSelect {
  if (!raw || raw.trim() === "" || raw.trim() === "*") {
    return { columns: [{ column: "*" }], embeds: [] };
  }

  const columns: SelectColumn[] = [];
  const embeds: EmbeddedResource[] = [];

  for (const token of splitTop(raw)) {
    const open = token.indexOf("(");
    if (open === -1) columns.push(parseColumn(token));
    else embeds.push(parseEmbed(token, open));
  }

  if (columns.length === 0) columns.push({ column: "*" });
  return { columns, embeds };
}
