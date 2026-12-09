// Shared database helpers for the flow automation engine. Everything the
// engine writes goes through these direct SQL helpers, never through the
// API routes, so an automation's own writes cannot re-trigger the engine
// (no event loops). All helpers take the database handle the caller
// already holds.

import { insertMeta, localToday, touchMeta } from "../crm-server";
import type { ActusDb } from "../db";


export type SeedTable = { cols: [string, string?][]; rows: { id: string; cells: unknown[]; position: number }[] };

export async function readSeedTable(db: ActusDb, dbKey: string): Promise<SeedTable | null> {
  const meta = await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(dbKey) as { cols: string } | undefined;
  if (!meta) return null;
  const cols = JSON.parse(meta.cols) as [string, string?][];
  const rows = await db
    .prepare("SELECT id, cells, position FROM seed_rows WHERE db_key = ? ORDER BY position ASC")
    .all(dbKey) as { id: string; cells: string; position: number }[];
  return { cols, rows: rows.map((r) => ({ id: r.id, cells: JSON.parse(r.cells) as unknown[], position: r.position })) };
}

export function colIndex(cols: [string, string?][], label: string): number {
  return cols.findIndex((c) => c[0] === label);
}

// The value of one cell on a seeded row, looked up by column label.
export async function seedCell(db: ActusDb, dbKey: string, rowId: string, label: string): Promise<unknown> {
  const table = await readSeedTable(db, dbKey);
  if (!table) return undefined;
  const idx = colIndex(table.cols, label);
  if (idx < 0) return undefined;
  const row = table.rows.find((r) => r.id === rowId);
  if (!row) return undefined;
  return row.cells[idx + 1];
}

export async function updateSeedCell(db: ActusDb, dbKey: string, rowId: string, label: string, value: unknown): Promise<boolean> {
  const table = await readSeedTable(db, dbKey);
  if (!table) return false;
  const idx = colIndex(table.cols, label);
  if (idx < 0) return false;
  const row = table.rows.find((r) => r.id === rowId);
  if (!row) return false;
  const cells = row.cells.slice();
  cells[idx + 1] = value ?? "";
  await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(JSON.stringify(cells), dbKey, rowId);
  await touchMeta(db, dbKey, rowId, "Ron Burgundy");
  return true;
}

// A fresh row id with the database's own prefix ("nf12", "t14", "in7"):
// one past the highest numeric suffix already in use, so runtime-created
// rows never collide with seeded rows or each other.
export async function nextSeedId(db: ActusDb, dbKey: string, prefix: string): Promise<string> {
  const rows = await db.prepare("SELECT id FROM seed_rows WHERE db_key = ?").all(dbKey) as { id: string }[];
  let max = 0;
  for (const r of rows) {
    const m = /^([a-z]+)(\d+)$/.exec(r.id);
    if (m && m[1] === prefix) max = Math.max(max, parseInt(m[2], 10));
  }
  return prefix + (max + 1);
}

export async function insertSeedRow(db: ActusDb, dbKey: string, id: string, cells: unknown[]): Promise<void> {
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
}

// Merge a patch into one CRM record (deals/contacts/companies) and refresh
// its Last edited metadata. Returns the merged record, or null when the
// record does not exist.
export async function updateCrmRecord(
  db: ActusDb,
  dbName: string,
  id: string,
  patch: Record<string, unknown>
): Promise<Record<string, unknown> | null> {
  const row = await db.prepare("SELECT data FROM crm_records WHERE db = ? AND id = ?").get(dbName, id) as
    | { data: string }
    | undefined;
  if (!row) return null;
  const rec = JSON.parse(row.data) as Record<string, unknown>;
  Object.assign(rec, patch);
  await db.prepare("UPDATE crm_records SET data = ? WHERE db = ? AND id = ?").run(JSON.stringify(rec), dbName, id);
  await touchMeta(db, "crm:" + dbName, id, "Ron Burgundy");
  return rec;
}

export async function readCrmRecord(db: ActusDb, dbName: string, id: string): Promise<Record<string, unknown> | null> {
  const row = await db.prepare("SELECT data FROM crm_records WHERE db = ? AND id = ?").get(dbName, id) as
    | { data: string }
    | undefined;
  if (!row) return null;
  return JSON.parse(row.data) as Record<string, unknown>;
}

// Automation engine state: small key/value pairs, such as the round-robin
// pointer. Stored in their own table so a reseed (which wipes the seeded
// rows) does not reset the rotation mid-flight.
export async function getAutomationState(db: ActusDb, key: string): Promise<string | null> {
  const row = await db.prepare("SELECT value FROM automation_state WHERE key = ?").get(key) as { value: string } | undefined;
  return row ? row.value : null;
}

export async function setAutomationState(db: ActusDb, key: string, value: string): Promise<void> {
  await db.prepare("INSERT INTO automation_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
    key,
    value
  );
}

export type RunStatus = "Done" | "Failed" | "Skipped";

export async function logAutomationRun(
  db: ActusDb,
  run: { ruleId: string; ruleName: string; triggerEvent: string; status: RunStatus; detail: string; target?: string | null }
): Promise<void> {
  const id = "ar" + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36);
  await db.prepare(
    "INSERT INTO automation_runs (id, rule_id, rule_name, trigger_event, status, detail, target, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).run(id, run.ruleId, run.ruleName, run.triggerEvent, run.status, run.detail, run.target ?? null, localToday());
}

// Has this rule already run successfully for this target today? Time-based
// rules (overdue invoices, low stock, the weekly digest) use this so a
// tick that runs several times a day notifies once a day, not once a tick.
export async function alreadyRanToday(db: ActusDb, ruleId: string, target: string): Promise<boolean> {
  const row = await db
    .prepare(
      "SELECT COUNT(*) AS c FROM automation_runs WHERE rule_id = ? AND target = ? AND created_at = ? AND status = 'Done'"
    )
    .get(ruleId, target, localToday()) as { c: number };
  return row.c > 0;
}

export async function listAutomationRuns(db: ActusDb, limit = 50): Promise<Record<string, unknown>[]> {
  // Newest first. Postgres has no rowid: created_at is a date, and the
  // id carries a base-36 timestamp prefix ("ar" + Date.now().toString(36)
  // + random), so ordering by created_at then id is newest first in
  // practice.
  const rows = await db
    .prepare(
      "SELECT id, rule_id AS ruleId, rule_name AS ruleName, trigger_event AS triggerEvent, status, detail, target, created_at AS createdAt FROM automation_runs ORDER BY created_at DESC, id DESC LIMIT ?"
    )
    .all(limit) as Record<string, unknown>[];
  return rows;
}
