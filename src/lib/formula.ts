// Formula (computed) columns, server side (Dec 12, 2026 sweep).
//
// A formula column stores its expression as the first option string
// when the column is created through POST /api/columns with type
// "formula". The value is computed, never typed: direct cell writes
// to a formula column are rejected by the seed-rows routes.
//
// Expression language, deliberately small and safe (no eval):
//   numbers, + - * / %, parentheses, unary minus, and column
//   references written {Column label}. A reference resolves to the
//   numeric value of that column on the same record; a missing or
//   non-numeric reference counts as 0. Division by zero yields null
//   (blank), not Infinity.

type Token = { kind: "num"; value: number } | { kind: "op"; value: string };

function tokenize(expr: string, values: Record<string, unknown>): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (ch === " " || ch === "\t") {
      i += 1;
      continue;
    }
    if (ch === "{") {
      const end = expr.indexOf("}", i);
      if (end === -1) return null;
      const label = expr.slice(i + 1, end).trim();
      const raw = values[label];
      const n = typeof raw === "number" ? raw : Number(String(raw ?? "").replace(/[$,%\s]/g, ""));
      tokens.push({ kind: "num", value: Number.isFinite(n) ? n : 0 });
      i = end + 1;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < expr.length && /[0-9.]/.test(expr[j])) j += 1;
      const n = Number(expr.slice(i, j));
      if (!Number.isFinite(n)) return null;
      tokens.push({ kind: "num", value: n });
      i = j;
      continue;
    }
    if ("+-*/%()".includes(ch)) {
      tokens.push({ kind: "op", value: ch });
      i += 1;
      continue;
    }
    return null;
  }
  return tokens;
}

/** Evaluate a formula expression, or null when it does not parse or divides by zero. */
export function evaluateFormula(expr: string, values: Record<string, unknown>): number | null {
  if (typeof expr !== "string" || expr.trim() === "") return null;
  const tokens = tokenize(expr, values);
  if (!tokens || tokens.length === 0) return null;
  let pos = 0;
  const peek = (): Token | undefined => tokens[pos];

  function parseExpr(): number | null {
    let left = parseTerm();
    if (left === null) return null;
    for (;;) {
      const t = peek();
      if (!t || t.kind !== "op" || (t.value !== "+" && t.value !== "-")) return left;
      pos += 1;
      const right = parseTerm();
      if (right === null) return null;
      left = t.value === "+" ? left + right : left - right;
    }
  }
  function parseTerm(): number | null {
    let left = parseFactor();
    if (left === null) return null;
    for (;;) {
      const t = peek();
      if (!t || t.kind !== "op" || (t.value !== "*" && t.value !== "/" && t.value !== "%")) return left;
      pos += 1;
      const right = parseFactor();
      if (right === null) return null;
      if ((t.value === "/" || t.value === "%") && right === 0) return null;
      left = t.value === "*" ? left * right : t.value === "/" ? left / right : left % right;
    }
  }
  function parseFactor(): number | null {
    const t = peek();
    if (!t) return null;
    if (t.kind === "op" && t.value === "-") {
      pos += 1;
      const v = parseFactor();
      return v === null ? null : -v;
    }
    if (t.kind === "op" && t.value === "(") {
      pos += 1;
      const v = parseExpr();
      const close = peek();
      if (v === null || !close || close.kind !== "op" || close.value !== ")") return null;
      pos += 1;
      return v;
    }
    if (t.kind === "num") {
      pos += 1;
      return t.value;
    }
    return null;
  }

  const result = parseExpr();
  if (result === null || pos !== tokens.length || !Number.isFinite(result)) return null;
  return Math.round(result * 100) / 100;
}

/** True when the expression parses against an empty record (references count as 0). */
export function isValidFormula(expr: string): boolean {
  return evaluateFormula(expr, {}) !== null || tokenize(expr, {}) !== null;
}
