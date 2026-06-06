// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// Parse PostgREST boolean trees: or=(a.gt.1,b.lt.2) and nested and()/or().
// Conditions use dot syntax (col.op.value), unlike top-level col=op.value.

import { HttpError } from "../../gateway/errors";
import type { FilterNode } from "../types";
import { parseFilter } from "./filters";

/** Split on commas that are at paren-depth 0 (so in.(a,b) stays intact). */
export function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "," && depth === 0) { out.push(s.slice(start, i)); start = i + 1; }
  }
  out.push(s.slice(start));
  return out.map((x) => x.trim()).filter((x) => x.length > 0);
}

function stripParens(raw: string): string {
  const t = raw.trim();
  return t.startsWith("(") && t.endsWith(")") ? t.slice(1, -1) : t;
}

export function parseLogicTree(kind: "and" | "or", raw: string): FilterNode {
  const children = splitTop(stripParens(raw)).map(parseCondition);
  return { kind, children };
}

function parseCondition(s: string): FilterNode {
  const lower = s.toLowerCase();
  if (lower.startsWith("and(")) return parseLogicTree("and", s.slice(3));
  if (lower.startsWith("or(")) return parseLogicTree("or", s.slice(2));

  const dot = s.indexOf(".");
  if (dot === -1) throw new HttpError(400, `malformed condition: ${s}`);
  const col = s.slice(0, dot);
  const rest = s.slice(dot + 1); // "op.value" or "not.op.value"
  const f = parseFilter(col, rest);
  if (!f) throw new HttpError(400, `malformed condition: ${s}`);
  return { kind: "leaf", filter: f };
}
