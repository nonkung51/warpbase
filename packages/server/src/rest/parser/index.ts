// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors

import { HttpError } from "../../gateway/errors";
import type { AppContext } from "../../shared/types";
import type { FilterNode, QueryAST } from "../types";
import { parseFilter } from "./filters";
import { parseLogicTree } from "./logic";
import {
  parseIntParam,
  parseOrder,
  parsePrefer,
  parseRange,
  wantsSingleObject,
} from "./modifiers";
import { parseSelect } from "./select";

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Parse a /rest/v1 request into a QueryAST. `path` is the subpath, e.g. "/posts". */
export function parseRequest(ctx: AppContext): QueryAST {
  const table = ctx.url.pathname.replace(/^\/rest\/v1\//, "").split("?")[0]!.replace(/\/+$/, "");
  if (!IDENT.test(table)) throw new HttpError(400, `invalid table name: ${table}`);

  const sp = ctx.url.searchParams;
  const children: FilterNode[] = [];
  for (const [key, value] of sp.entries()) {
    const f = parseFilter(key, value);
    if (f) children.push({ kind: "leaf", filter: f });
  }
  // Boolean-tree params: ?or=(...) / ?and=(...).
  for (const value of sp.getAll("or")) children.push(parseLogicTree("or", value));
  for (const value of sp.getAll("and")) children.push(parseLogicTree("and", value));
  const where: FilterNode = { kind: "and", children };

  const prefer = parsePrefer(ctx.req.headers.get("Prefer"), ctx.req.method);

  // Pagination: explicit limit/offset params win; otherwise honour a Range header.
  let limit = parseIntParam(sp.get("limit"), "limit");
  let offset = parseIntParam(sp.get("offset"), "offset");
  if (limit === null && offset === null) {
    const range = parseRange(ctx.req.headers.get("Range"));
    if (range) {
      offset = range.offset;
      limit = range.limit;
    }
  }

  const onConflictRaw = sp.get("on_conflict");
  const onConflict = onConflictRaw
    ? onConflictRaw.split(",").map((c) => {
        if (!IDENT.test(c)) throw new HttpError(400, `invalid on_conflict column: ${c}`);
        return c;
      })
    : null;

  const columnsRaw = sp.get("columns");
  const columns = columnsRaw
    ? columnsRaw.split(",").map((c) => {
        // postgrest-js double-quotes each name, e.g. columns="title","priority".
        const col = c.trim().replace(/^"(.*)"$/, "$1");
        if (!IDENT.test(col)) throw new HttpError(400, `invalid columns entry: ${col}`);
        return col;
      })
    : null;

  const parsedSelect = parseSelect(sp.get("select"));

  return {
    table,
    select: parsedSelect.columns,
    embeds: parsedSelect.embeds,
    where,
    order: parseOrder(sp.get("order")),
    limit,
    offset,
    returning: prefer.returning,
    count: prefer.count,
    singular: wantsSingleObject(ctx.req.headers.get("Accept")),
    onConflict,
    upsert: prefer.upsert,
    columns,
  };
}
