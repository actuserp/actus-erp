// Redirects (V3). Seed database website:redirects, rows wd-* (builder B
// writes rows here too, with wb-* ids; same database, different row ids).
// Cols: [From, To, Type, Status]. Only Status "Active" rows redirect.
// The middleware (src/middleware.ts) calls findRedirect for every public
// request; the Redirects subpage manages the rows.

import { getDb } from "@/lib/db";
import { normalizePath } from "./urls";
import type { ActusDb } from "../db";


export const REDIRECTS_DB = "website:redirects";

export type RedirectRow = {
  id: string;
  from: string;
  to: string;
  /** "301" (permanent) or "302" (temporary). */
  type: "301" | "302";
  status: string;
};

function parseRow(cells: unknown[]): RedirectRow {
  return {
    id: String(cells[0] ?? ""),
    from: String(cells[1] ?? ""),
    to: String(cells[2] ?? ""),
    type: String(cells[3] ?? "301") === "302" ? "302" : "301",
    status: String(cells[4] ?? ""),
  };
}

export async function listRedirects(db?: ActusDb): Promise<RedirectRow[]> {
  const conn = db ?? getDb();
  try {
    const rows = await conn.prepare("SELECT cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC").all(REDIRECTS_DB) as {
      cells: string;
    }[];
    return rows.map((r) => parseRow(JSON.parse(r.cells) as unknown[]));
  } catch {
    return [];
  }
}

/**
 * Find the active redirect for a request path, or null. Matching is
 * case-insensitive on the normalised path (leading slash, no trailing
 * slash, no query string). The redirect target is returned as stored;
 * the caller resolves it against the site origin.
 */
export async function findRedirect(requestPath: string, db?: ActusDb): Promise<RedirectRow | null> {
  const want = normalizePath(requestPath).toLowerCase();
  for (const r of await listRedirects(db)) {
    if (r.status.trim().toLowerCase() !== "active") continue;
    if (!r.from || !r.to) continue;
    if (normalizePath(r.from).toLowerCase() === want) return r;
  }
  return null;
}

/** Validate a redirect pair. Returns an error message or null. Both
 * sides must be paths starting with / (the target may also be a full
 * http or https URL), with no spaces, and a redirect to itself is
 * refused. One message names both fields, matching the form toast. */
export function redirectValidationError(from: unknown, to: unknown): string | null {
  const f = typeof from === "string" ? from.trim() : "";
  const target = typeof to === "string" ? to.trim() : "";
  const fromOk = f.startsWith("/") && !/\s/.test(f);
  const toOk = (target.startsWith("/") || /^https?:\/\//i.test(target)) && !/\s/.test(target);
  if (!fromOk || !toOk) return "From and To must be paths starting with /";
  if (normalizePath(f).toLowerCase() === normalizePath(target).toLowerCase()) {
    return "From and To must be different paths.";
  }
  return null;
}
