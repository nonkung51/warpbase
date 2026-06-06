// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 The warpbase Authors
//
// A tiny expression language for RLS policies — a restricted SQL subset that
// compiles to BOTH:
//   • a parameterized SQLite predicate (injected into WHERE for read/update/delete)
//   • a JS row validator (to enforce WITH CHECK on insert/update)
// so the two enforcement paths can never drift. References auth.uid()/auth.role().
//
// Grammar (MVP):
//   expr   := or
//   or     := and ( "or" and )*
//   and    := cmp ( "and" cmp )*
//   cmp    := primary ( op primary )?      op = = | != | <> | < | <= | > | >=
//   primary:= "(" expr ")" | term
//   term   := auth.uid() | auth.role() | 'string' | number | true | false | null | column

import { HttpError } from "../gateway/errors";
import { quoteIdent, type Sql } from "../rest/compiler/dialect";

type Operand =
  | { type: "col"; name: string }
  | { type: "authUid" }
  | { type: "authRole" }
  | { type: "lit"; value: string | number | boolean | null };

type Node =
  | { type: "and"; left: Node; right: Node }
  | { type: "or"; left: Node; right: Node }
  | { type: "cmp"; op: string; left: Operand; right: Operand }
  | { type: "truthy"; operand: Operand };

export interface EvalCtx {
  userId: string | null;
  role: string;
}

// ---- Tokenizer -------------------------------------------------------------

type Tok =
  | { t: "op"; v: string }
  | { t: "and" }
  | { t: "or" }
  | { t: "lparen" }
  | { t: "rparen" }
  | { t: "authUid" }
  | { t: "authRole" }
  | { t: "str"; v: string }
  | { t: "num"; v: number }
  | { t: "bool"; v: boolean }
  | { t: "null" }
  | { t: "ident"; v: string };

// A hand-written lexer for the RLS policy DSL (the security boundary, covered by
// the rls-expr unit tests + RLS contract tests). Each token kind has its own
// scanner; `tokenize` just skips whitespace, handles the single-char/keyword
// fast-paths, and delegates the variable-length tokens to the scanners below.
const isIdentStart = (c: string) => /[A-Za-z_]/.test(c);
const isIdent = (c: string) => /[A-Za-z0-9_]/.test(c);

/** A matched token plus the index just past it. */
interface Scan {
  tok: Tok;
  next: number;
}

/** Scan a single-quoted string literal starting at `i` (`src[i] === "'"`). */
function scanString(src: string, i: number): Scan | null {
  if (src[i] !== "'") return null;
  let j = i + 1;
  let s = "";
  while (j < src.length && src[j] !== "'") { s += src[j]; j++; }
  if (j >= src.length) throw new HttpError(500, "unterminated string in policy");
  return { tok: { t: "str", v: s }, next: j + 1 };
}

/** Scan a comparison operator (`<`, `>`, `=`, `<=`, `>=`, `!=`, `<>`). */
function scanOperator(src: string, i: number): Scan | null {
  const c = src[i]!;
  if (!/[<>=!]/.test(c)) return null;
  const two = src.slice(i, i + 2);
  if (["<=", ">=", "!=", "<>"].includes(two)) return { tok: { t: "op", v: two }, next: i + 2 };
  if (["<", ">", "="].includes(c)) return { tok: { t: "op", v: c }, next: i + 1 };
  throw new HttpError(500, `bad operator near "${src.slice(i)}"`);
}

/** Scan a numeric literal. */
function scanNumber(src: string, i: number): Scan | null {
  if (!/[0-9]/.test(src[i]!)) return null;
  let j = i;
  while (j < src.length && /[0-9.]/.test(src[j]!)) j++;
  return { tok: { t: "num", v: Number(src.slice(i, j)) }, next: j };
}

/** Map an identifier word to a keyword token, or a plain `ident`. */
function keyword(word: string): Tok {
  switch (word.toLowerCase()) {
    case "and": return { t: "and" };
    case "or": return { t: "or" };
    case "true": return { t: "bool", v: true };
    case "false": return { t: "bool", v: false };
    case "null": return { t: "null" };
    default: return { t: "ident", v: word };
  }
}

/** Scan an identifier / keyword. */
function scanWord(src: string, i: number): Scan | null {
  if (!isIdentStart(src[i]!)) return null;
  let j = i;
  while (j < src.length && isIdent(src[j]!)) j++;
  return { tok: keyword(src.slice(i, j)), next: j };
}

const SCANNERS = [scanString, scanOperator, scanNumber, scanWord];

function tokenize(src: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) { i++; continue; }
    if (src.startsWith("auth.uid()", i)) { toks.push({ t: "authUid" }); i += 10; continue; }
    if (src.startsWith("auth.role()", i)) { toks.push({ t: "authRole" }); i += 11; continue; }
    if (c === "(") { toks.push({ t: "lparen" }); i++; continue; }
    if (c === ")") { toks.push({ t: "rparen" }); i++; continue; }

    const scanned = SCANNERS.reduce<Scan | null>((hit, scan) => hit ?? scan(src, i), null);
    if (!scanned) throw new HttpError(500, `unexpected character "${c}" in policy`);
    toks.push(scanned.tok);
    i = scanned.next;
  }
  return toks;
}

// ---- Parser ----------------------------------------------------------------

class Parser {
  private pos = 0;
  constructor(private toks: Tok[]) {}

  private peek(): Tok | undefined { return this.toks[this.pos]; }
  private next(): Tok { const t = this.toks[this.pos++]; if (!t) throw new HttpError(500, "unexpected end of policy"); return t; }

  parse(): Node {
    const node = this.parseOr();
    if (this.pos !== this.toks.length) throw new HttpError(500, "trailing tokens in policy");
    return node;
  }

  private parseOr(): Node {
    let left = this.parseAnd();
    while (this.peek()?.t === "or") { this.next(); left = { type: "or", left, right: this.parseAnd() }; }
    return left;
  }

  private parseAnd(): Node {
    let left = this.parseCmp();
    while (this.peek()?.t === "and") { this.next(); left = { type: "and", left, right: this.parseCmp() }; }
    return left;
  }

  private parseCmp(): Node {
    if (this.peek()?.t === "lparen") {
      this.next();
      const inner = this.parseOr();
      if (this.next().t !== "rparen") throw new HttpError(500, "missing ) in policy");
      return inner;
    }
    const left = this.parseOperand();
    const op = this.peek();
    if (op?.t === "op") {
      this.next();
      const right = this.parseOperand();
      return { type: "cmp", op: op.v, left, right };
    }
    // A bare term (e.g. `true`, or a boolean column) is a truthiness test.
    return { type: "truthy", operand: left };
  }

  private parseOperand(): Operand {
    const t = this.next();
    switch (t.t) {
      case "authUid": return { type: "authUid" };
      case "authRole": return { type: "authRole" };
      case "str": return { type: "lit", value: t.v };
      case "num": return { type: "lit", value: t.v };
      case "bool": return { type: "lit", value: t.v };
      case "null": return { type: "lit", value: null };
      case "ident": return { type: "col", name: t.v };
      default: throw new HttpError(500, "expected an operand in policy");
    }
  }
}

// ---- Compiled policy expression -------------------------------------------

export class PolicyExpr {
  private constructor(private ast: Node) {}

  static compile(src: string): PolicyExpr {
    return new PolicyExpr(new Parser(tokenize(src)).parse());
  }

  /** Produce a parameterized SQLite predicate bound to the request's claims. */
  toSql(ctx: EvalCtx): Sql {
    const params: unknown[] = [];
    const sql = this.emit(this.ast, ctx, params);
    return { sql, params };
  }

  /** Evaluate the predicate against a concrete row + claims (WITH CHECK). */
  eval(row: Record<string, unknown>, ctx: EvalCtx): boolean {
    return this.run(this.ast, row, ctx);
  }

  private operandSql(o: Operand, ctx: EvalCtx, params: unknown[]): string {
    switch (o.type) {
      case "col": return quoteIdent(o.name);
      case "authUid": params.push(ctx.userId); return "?";
      case "authRole": params.push(ctx.role); return "?";
      case "lit":
        if (o.value === null) return "NULL";
        params.push(typeof o.value === "boolean" ? (o.value ? 1 : 0) : o.value);
        return "?";
    }
  }

  private emit(node: Node, ctx: EvalCtx, params: unknown[]): string {
    if (node.type === "and") return `(${this.emit(node.left, ctx, params)} AND ${this.emit(node.right, ctx, params)})`;
    if (node.type === "or") return `(${this.emit(node.left, ctx, params)} OR ${this.emit(node.right, ctx, params)})`;
    if (node.type === "truthy") return this.operandSql(node.operand, ctx, params);
    // comparison
    const isNullLit = (o: Operand) => o.type === "lit" && o.value === null;
    if ((node.op === "=" || node.op === "!=" || node.op === "<>") && (isNullLit(node.left) || isNullLit(node.right))) {
      const nonNull = isNullLit(node.left) ? node.right : node.left;
      const s = this.operandSql(nonNull, ctx, params);
      return node.op === "=" ? `${s} IS NULL` : `${s} IS NOT NULL`;
    }
    const l = this.operandSql(node.left, ctx, params);
    const r = this.operandSql(node.right, ctx, params);
    const op = node.op === "!=" ? "<>" : node.op;
    return `${l} ${op} ${r}`;
  }

  private value(o: Operand, row: Record<string, unknown>, ctx: EvalCtx): unknown {
    switch (o.type) {
      case "col": return row[o.name] ?? null;
      case "authUid": return ctx.userId;
      case "authRole": return ctx.role;
      case "lit": return o.value;
    }
  }

  private run(node: Node, row: Record<string, unknown>, ctx: EvalCtx): boolean {
    if (node.type === "and") return this.run(node.left, row, ctx) && this.run(node.right, row, ctx);
    if (node.type === "or") return this.run(node.left, row, ctx) || this.run(node.right, row, ctx);
    if (node.type === "truthy") {
      const v = this.value(node.operand, row, ctx);
      return v !== null && v !== false && v !== 0 && v !== "0" && v !== "";
    }
    const a = this.value(node.left, row, ctx);
    const b = this.value(node.right, row, ctx);
    const eq = a === null || b === null ? a === b : String(a) === String(b);
    switch (node.op) {
      case "=": return eq;
      case "!=":
      case "<>": return !eq;
      case "<": return Number(a) < Number(b);
      case "<=": return Number(a) <= Number(b);
      case ">": return Number(a) > Number(b);
      case ">=": return Number(a) >= Number(b);
      default: return false;
    }
  }
}
