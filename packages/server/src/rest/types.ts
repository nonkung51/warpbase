// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors

/** PostgREST filter operators supported in the MVP (single-table). */
export type FilterOp =
  | "eq" | "neq" | "gt" | "gte" | "lt" | "lte"
  | "like" | "ilike" | "in" | "is";

export interface Filter {
  column: string;
  op: FilterOp;
  /** Already-coerced value(s): scalar for most ops, array for `in`. */
  value: unknown;
  negate: boolean;
}

/** A boolean tree of filters, so `or=(...)`/`and=(...)` can nest arbitrarily. */
export type FilterNode =
  | { kind: "leaf"; filter: Filter }
  | { kind: "and" | "or"; children: FilterNode[] };

export interface OrderTerm {
  column: string;
  ascending: boolean;
  nullsFirst: boolean | null;
}

export interface SelectColumn {
  column: string; // '*' means all
  alias?: string;
}

/** An embedded resource like `author:users(name)` in a select. */
export interface EmbeddedResource {
  /** Key in the output object (alias or target table name). */
  alias: string;
  /** Target table being embedded. */
  table: string;
  /** Columns to select from the target (`*` for all). */
  select: SelectColumn[];
}

export type Returning = "representation" | "minimal";

/** The parsed request — the contract between parser and compiler. */
export interface QueryAST {
  table: string;
  select: SelectColumn[];
  /** Root of the WHERE boolean tree (an `and` of all top-level conditions). */
  where: FilterNode;
  /** Embedded resources requested in `select` (FK joins), resolved in M6. */
  embeds: EmbeddedResource[];
  order: OrderTerm[];
  limit: number | null;
  offset: number | null;
  returning: Returning;
  count: "exact" | null;
  /** Accept: application/vnd.pgrst.object+json → expect exactly one row. */
  singular: boolean;
  /** Upsert target columns (from on_conflict), when Prefer: resolution=merge-duplicates. */
  onConflict: string[] | null;
  upsert: boolean;
  /** Explicit insert column set (from the `columns` param postgrest-js sends on bulk inserts). */
  columns: string[] | null;
}
