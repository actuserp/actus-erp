// Shared write helper for the website admin API routes: upsert one row
// in a website:* seed database (website:post-types, website:field-groups,
// website:templates). Rows are plain seed_rows cells; the first cell is
// the row id. Updates keep the row's position; inserts go last.

import { insertMeta, localToday } from "../crm-server";
import type { ActusDb } from "../db";


/** Pad a rebuilt row to the table shape and preserve its Entity
 * cell. Writers that rebuild cells from known fields used to drop
 * the Entity column added Dec 13, 2026, un-scoping the row. An
 * explicit new Entity value wins; a missing or blank one inherits
 * the existing row's tag. */
export async function withPreservedEntityCell(
  db: ActusDb,
  dbKey: string,
  cells: unknown[],
  existingCells?: unknown[] | null
): Promise<unknown[]> {
  const out = [...cells];
  try {
    const row = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(dbKey)) as { cols: string } | undefined;
    if (!row) return out;
    const cols = JSON.parse(row.cols) as [string, string?][];
    const idx = cols.findIndex((c) => c[0] === "Entity");
    if (idx === -1) return out;
    while (out.length <= idx + 1) out.push("");
    if (!String(out[idx + 1] ?? "").trim() && existingCells) {
      out[idx + 1] = existingCells[idx + 1] ?? "";
    }
  } catch { /* shape lookup is best-effort; cells still write */ }
  return out;
}

export async function upsertWebsiteRow(db: ActusDb, dbKey: string, id: string, cells: unknown[]): Promise<boolean> {
  const existing = await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ? AND id = ?").get(dbKey, id) as
    | { id: string; cells: string }
    | undefined;
  if (existing) {
    const kept = await withPreservedEntityCell(db, dbKey, cells, JSON.parse(existing.cells) as unknown[]);
    await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(JSON.stringify(kept), dbKey, id);
    return false;
  }
  cells = await withPreservedEntityCell(db, dbKey, cells, null);
  const pos = await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(dbKey) as {
    m: number;
  };
  await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
    dbKey,
    id,
    JSON.stringify(cells),
    pos.m + 1
  );
  await insertMeta(db, dbKey, id, localToday(), "Ron Burgundy");
  return true;
}

export function newWebsiteId(prefix: string): string {
  return prefix + "-" + Date.now().toString(36);
}
