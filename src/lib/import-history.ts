// Import history and rollback snapshots (Dec 10, 2026, pre-public
// four, item 4: import/export safety).
//
// Every CSV import records one row in the import_history table with
// its outcome counts and a snapshot of the target database as it was
// before the import, so the import can be rolled back exactly.
// Restores (backups, item 2) log a row here too (kind "restore", no
// snapshot: a restore replaces the whole database, and its undo is a
// fresh backup taken first).
//
// The table comes from supabase/migrations/0004_import_history.sql.
// On an install that has not run `npm run db:migrate` yet, these calls
// fail with the migration error and the caller must surface it (the
// health page's migration check names the missing file).

import type { ActusDb } from "./db";

export type ImportHistoryKind = "import" | "restore";
export type ImportHistoryStatus = "completed" | "rolled-back" | "failed";

/** One row of a database as it was before an import: enough to put it back exactly. */
export type ImportSnapshot = {
  dbKey: string;
  rows: { id: string; cells: unknown[]; position: number }[];
  customValues: { colId: string; rowId: string; value: unknown }[];
  meta: { rowId: string; createdAt: string; createdBy: string; updatedAt: string; updatedBy: string }[];
};

export type ImportHistoryEntry = {
  id: string;
  dbKey: string;
  kind: ImportHistoryKind;
  label: string;
  createdAt: string;
  createdBy: string;
  status: ImportHistoryStatus;
  rowsCreated: number;
  rowsSkipped: number;
  rowsInvalid: number;
  duplicates: number;
  hasSnapshot: boolean;
  detail: string;
};

let historyCounter = 0;

export function newImportHistoryId(): string {
  return "imp-" + Date.now().toString(36) + "-" + (historyCounter++).toString(36);
}

function toEntry(row: Record<string, unknown>): ImportHistoryEntry {
  const createdAt = row.created_at;
  return {
    id: String(row.id ?? ""),
    dbKey: String(row.db_key ?? ""),
    kind: (row.kind === "restore" ? "restore" : "import") as ImportHistoryKind,
    label: String(row.label ?? ""),
    createdAt:
      createdAt instanceof Date
        ? createdAt.toISOString()
        : typeof createdAt === "string"
          ? createdAt
          : "",
    createdBy: String(row.created_by ?? ""),
    status: (row.status === "rolled-back" ? "rolled-back" : row.status === "failed" ? "failed" : "completed") as ImportHistoryStatus,
    rowsCreated: Number(row.rows_created ?? 0) || 0,
    rowsSkipped: Number(row.rows_skipped ?? 0) || 0,
    rowsInvalid: Number(row.rows_invalid ?? 0) || 0,
    duplicates: Number(row.duplicates ?? 0) || 0,
    hasSnapshot: row.snapshot != null,
    detail: String(row.detail ?? ""),
  };
}

/** Snapshot one seeded database: its rows, custom-column values, and record metadata. */
export async function snapshotDatabase(db: ActusDb, dbKey: string): Promise<ImportSnapshot> {
  const rows = (await db
    .prepare("SELECT id, cells, position FROM seed_rows WHERE db_key = ? ORDER BY position ASC")
    .all(dbKey)) as { id: string; cells: string; position: number }[];
  const customValues = (await db
    .prepare("SELECT col_id, row_id, value FROM custom_values WHERE db_key = ?")
    .all(dbKey)) as { col_id: string; row_id: string; value: string | null }[];
  const meta = (await db
    .prepare("SELECT row_id, created_at, created_by, updated_at, updated_by FROM record_meta WHERE db_key = ?")
    .all(dbKey)) as {
    row_id: string;
    created_at: string;
    created_by: string;
    updated_at: string;
    updated_by: string;
  }[];
  return {
    dbKey,
    rows: rows.map((r) => ({ id: r.id, cells: JSON.parse(r.cells) as unknown[], position: r.position })),
    customValues: customValues.map((v) => ({
      colId: v.col_id,
      rowId: v.row_id,
      value: v.value == null ? null : JSON.parse(v.value),
    })),
    meta: meta.map((m) => ({
      rowId: m.row_id,
      createdAt: String(m.created_at ?? ""),
      createdBy: String(m.created_by ?? ""),
      updatedAt: String(m.updated_at ?? ""),
      updatedBy: String(m.updated_by ?? ""),
    })),
  };
}

/** Put a database back to exactly the snapshotted state: current rows out, snapshot rows in. */
export async function restoreSnapshot(db: ActusDb, snapshot: ImportSnapshot): Promise<void> {
  const dbKey = snapshot.dbKey;
  await db.exec("BEGIN");
  try {
    await db.prepare("DELETE FROM seed_rows WHERE db_key = ?").run(dbKey);
    await db.prepare("DELETE FROM custom_values WHERE db_key = ?").run(dbKey);
    await db.prepare("DELETE FROM record_meta WHERE db_key = ?").run(dbKey);
    const insertRow = db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)");
    for (const r of snapshot.rows) {
      await insertRow.run(dbKey, r.id, JSON.stringify(r.cells), r.position);
    }
    const insertVal = db.prepare("INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, ?, ?, ?)");
    for (const v of snapshot.customValues) {
      await insertVal.run(dbKey, v.colId, v.rowId, JSON.stringify(v.value ?? ""));
    }
    const insertMeta = db.prepare(
      "INSERT INTO record_meta (db_key, row_id, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)"
    );
    for (const m of snapshot.meta) {
      await insertMeta.run(dbKey, m.rowId, m.createdAt, m.createdBy, m.updatedAt, m.updatedBy);
    }
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
}

export type RecordHistoryInput = {
  id?: string;
  dbKey: string;
  kind: ImportHistoryKind;
  label: string;
  createdBy: string;
  status?: ImportHistoryStatus;
  rowsCreated?: number;
  rowsSkipped?: number;
  rowsInvalid?: number;
  duplicates?: number;
  snapshot?: ImportSnapshot | null;
  detail?: string;
};

/** Insert one history row. Returns its id. */
export async function recordImportHistory(db: ActusDb, input: RecordHistoryInput): Promise<string> {
  const id = input.id ?? newImportHistoryId();
  await db
    .prepare(
      "INSERT INTO import_history (id, db_key, kind, label, created_by, status, rows_created, rows_skipped, rows_invalid, duplicates, snapshot, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .run(
      id,
      input.dbKey,
      input.kind,
      input.label,
      input.createdBy,
      input.status ?? "completed",
      input.rowsCreated ?? 0,
      input.rowsSkipped ?? 0,
      input.rowsInvalid ?? 0,
      input.duplicates ?? 0,
      input.snapshot ? JSON.stringify(input.snapshot) : null,
      input.detail ?? ""
    );
  return id;
}

/** Newest-first history rows, optionally for one database. */
export async function listImportHistory(db: ActusDb, dbKey?: string): Promise<ImportHistoryEntry[]> {
  const rows = (
    dbKey
      ? await db
          .prepare(
            "SELECT id, db_key, kind, label, created_at, created_by, status, rows_created, rows_skipped, rows_invalid, duplicates, (snapshot IS NOT NULL) AS has_snapshot, detail FROM import_history WHERE db_key = ? ORDER BY created_at DESC, id DESC"
          )
          .all(dbKey)
      : await db
          .prepare(
            "SELECT id, db_key, kind, label, created_at, created_by, status, rows_created, rows_skipped, rows_invalid, duplicates, (snapshot IS NOT NULL) AS has_snapshot, detail FROM import_history ORDER BY created_at DESC, id DESC"
          )
          .all()
  ) as Record<string, unknown>[];
  return rows.map((r) => toEntry({ ...r, snapshot: r.has_snapshot ? {} : null }));
}

/** One history row with its snapshot (null when the row has none). */
export async function getImportHistory(
  db: ActusDb,
  id: string
): Promise<{ entry: ImportHistoryEntry; snapshot: ImportSnapshot | null } | null> {
  const row = (await db
    .prepare(
      "SELECT id, db_key, kind, label, created_at, created_by, status, rows_created, rows_skipped, rows_invalid, duplicates, snapshot, detail FROM import_history WHERE id = ?"
    )
    .get(id)) as Record<string, unknown> | undefined;
  if (!row) return null;
  let snapshot: ImportSnapshot | null = null;
  if (row.snapshot != null) {
    snapshot = typeof row.snapshot === "string" ? (JSON.parse(row.snapshot) as ImportSnapshot) : (row.snapshot as ImportSnapshot);
  }
  return { entry: toEntry(row), snapshot };
}

/** Mark a history row rolled back. */
export async function markImportRolledBack(db: ActusDb, id: string): Promise<void> {
  await db.prepare("UPDATE import_history SET status = 'rolled-back' WHERE id = ?").run(id);
}
