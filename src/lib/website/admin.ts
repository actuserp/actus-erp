// Shared write helper for the website admin API routes: upsert one row
// in a website:* seed database (website:post-types, website:field-groups,
// website:templates). Rows are plain seed_rows cells; the first cell is
// the row id. Updates keep the row's position; inserts go last.

import { insertMeta, localToday } from "../crm-server";
import type { ActusDb } from "../db";


export async function upsertWebsiteRow(db: ActusDb, dbKey: string, id: string, cells: unknown[]): Promise<boolean> {
  const existing = await db.prepare("SELECT id FROM seed_rows WHERE db_key = ? AND id = ?").get(dbKey, id) as
    | { id: string }
    | undefined;
  if (existing) {
    await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(JSON.stringify(cells), dbKey, id);
    return false;
  }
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
