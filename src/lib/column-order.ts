// Per-database column order (Dec 11, 2026, column-headers build): the
// display order of a database's columns, persisted server-side in the
// column_orders table (migration 0011) so a drag sticks across reloads
// and is the same on every device. One row per database: the column ids
// in order, as JSON.
//
// A database with no row renders in schema order (base columns first,
// then user-added columns), exactly as before. applyColumnOrder is
// order-preserving for ids the stored order does not know: ids in the
// stored order that no longer exist are dropped, and columns the order
// does not mention (added since the order was saved) append at the end
// in schema order.

import type { ActusDb } from "./db";
import { shiftColId } from "./crm-server";

/** Every stored column order, dbKey -> [colId]. Missing table reads empty. */
export async function listColumnOrders(db: ActusDb): Promise<Record<string, string[]>> {
  try {
    const rows = (await db.prepare("SELECT db_key, col_ids FROM column_orders").all()) as {
      db_key: string;
      col_ids: string;
    }[];
    const out: Record<string, string[]> = {};
    for (const r of rows) {
      try {
        const ids = JSON.parse(r.col_ids) as unknown;
        if (Array.isArray(ids)) out[r.db_key] = ids.filter((v): v is string => typeof v === "string");
      } catch {
        // An unparsable order is ignored: the database falls back to schema order.
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Save one database's column order. */
export async function setColumnOrder(db: ActusDb, dbKey: string, colIds: string[]): Promise<void> {
  await db
    .prepare(
      "INSERT INTO column_orders (db_key, col_ids) VALUES (?, ?) " +
        "ON CONFLICT(db_key) DO UPDATE SET col_ids = EXCLUDED.col_ids"
    )
    .run(dbKey, JSON.stringify(colIds.filter((v) => typeof v === "string")));
}

/** Drop one database's stored order (used when the database is deleted). */
export async function deleteColumnOrder(db: ActusDb, dbKey: string): Promise<void> {
  try {
    await db.prepare("DELETE FROM column_orders WHERE db_key = ?").run(dbKey);
  } catch {
    // A database that predates migration 0011 has no table: nothing to drop.
  }
}

/** Remove one column id from a stored order, if it is there. */
export async function removeFromColumnOrder(db: ActusDb, dbKey: string, colId: string): Promise<void> {
  try {
    const row = (await db.prepare("SELECT col_ids FROM column_orders WHERE db_key = ?").get(dbKey)) as
      | { col_ids: string }
      | undefined;
    if (!row) return;
    let ids: string[];
    try {
      ids = (JSON.parse(row.col_ids) as unknown[]).filter((v): v is string => typeof v === "string");
    } catch {
      return;
    }
    const next = ids.filter((id) => id !== colId);
    if (next.length === ids.length) return;
    await setColumnOrder(db, dbKey, next);
  } catch {
    // A database that predates migration 0011 has no table: nothing to remove.
  }
}

/**
 * Shift the positional ids in a stored order after a seeded base column
 * is deleted (c{n} past the deleted index moves down one, the deleted
 * id drops), mirroring remapBaseColumnRefs in src/lib/crm-server.ts.
 */
export async function shiftColumnOrder(db: ActusDb, dbKey: string, deletedIdx: number): Promise<void> {
  try {
    const row = (await db.prepare("SELECT col_ids FROM column_orders WHERE db_key = ?").get(dbKey)) as
      | { col_ids: string }
      | undefined;
    if (!row) return;
    let ids: string[];
    try {
      ids = (JSON.parse(row.col_ids) as unknown[]).filter((v): v is string => typeof v === "string");
    } catch {
      return;
    }
    const next: string[] = [];
    let changed = false;
    for (const id of ids) {
      const shifted = shiftColId(id, deletedIdx);
      if (shifted === null) {
        changed = true;
        continue;
      }
      if (shifted !== id) changed = true;
      next.push(shifted);
    }
    if (changed) await setColumnOrder(db, dbKey, next);
  } catch {
    // A database that predates migration 0011 has no table: nothing to shift.
  }
}

/**
 * Reorder a schema list by a stored order: ordered ids first (in
 * stored order), then any column the order does not mention, in schema
 * order. Unknown ids in the stored order are dropped.
 */
export function applyColumnOrder<T extends { id: string }>(cols: T[], order: string[] | undefined | null): T[] {
  if (!order || !order.length) return cols;
  const byId = new Map<string, T>();
  for (const c of cols) byId.set(c.id, c);
  const out: T[] = [];
  for (const id of order) {
    const c = byId.get(id);
    if (c) {
      out.push(c);
      byId.delete(id);
    }
  }
  for (const c of cols) {
    const rest = byId.get(c.id);
    if (rest) out.push(rest);
  }
  return out;
}
