// Backups, basic (Dec 10, 2026, pre-public four, item 2).
//
// A backup is one JSON file holding every data table, in a shape the
// restore can put back exactly. The export dumps the tables wholesale,
// so a private install's extra data (Entity 2, the BPIC workspace,
// private CRM records) is included automatically; a Demo-only
// install's backup holds only Demo data.
//
// Tables NOT backed up, on purpose:
// - meta: the seeded marker and internal counters stay with the install.
// - social_connections, simplefin_connections: encrypted credentials
//   tied to this install's key; restoring them elsewhere would not
//   work, and a backup file is not a safe place for them.
// - website_preview_tokens: short-lived tokens that expire anyway.
// - login_attempts: a transient security log.
// - schema_migrations: internal migration bookkeeping.
// Restore is transactional: the file is validated in full before any
// row is deleted, and a failure rolls everything back.

import type { ActusDb } from "./db";

export const BACKUP_VERSION = 1;

export type BackupData = {
  version: number;
  kind: "actus-backup";
  exportedAt: string;
  tables: Record<string, Record<string, unknown>[]>;
};

type ColSpec = { name: string; json?: boolean; num?: boolean; nullable?: boolean };

type TableSpec = { cols: ColSpec[]; orderBy: string };

/** The 23 backed-up tables, in export order. */
export const BACKUP_TABLES: Record<string, TableSpec> = {
  seed_dbs: {
    cols: [{ name: "key" }, { name: "module" }, { name: "sub_key" }, { name: "cols", json: true }],
    orderBy: "key",
  },
  seed_rows: {
    cols: [{ name: "db_key" }, { name: "id" }, { name: "cells", json: true }, { name: "position", num: true }],
    orderBy: "db_key, position",
  },
  record_meta: {
    cols: [
      { name: "db_key" },
      { name: "row_id" },
      { name: "created_at" },
      { name: "created_by" },
      { name: "updated_at" },
      { name: "updated_by" },
    ],
    orderBy: "db_key, row_id",
  },
  custom_cols: {
    cols: [
      { name: "db_key" },
      { name: "col_id" },
      { name: "label" },
      { name: "type" },
      { name: "options", nullable: true },
      { name: "target", nullable: true },
      { name: "multi", num: true, nullable: true },
      { name: "position", num: true },
    ],
    orderBy: "db_key, position",
  },
  col_labels: {
    cols: [{ name: "db_key" }, { name: "col_id" }, { name: "label" }],
    orderBy: "db_key, col_id",
  },
  hidden_cols: {
    cols: [{ name: "db_key" }, { name: "col_id" }],
    orderBy: "db_key, col_id",
  },
  custom_values: {
    cols: [
      { name: "db_key" },
      { name: "col_id" },
      { name: "row_id" },
      { name: "value", json: true, nullable: true },
    ],
    orderBy: "db_key, col_id, row_id",
  },
  views: {
    cols: [
      { name: "db_key" },
      { name: "view_id" },
      { name: "name" },
      { name: "type" },
      { name: "group_by", nullable: true },
      { name: "date_by", nullable: true },
      { name: "end_by", nullable: true },
      { name: "cover_by", nullable: true },
      { name: "address_by", nullable: true },
      { name: "settings", json: true, nullable: true },
      { name: "position", num: true },
    ],
    orderBy: "db_key, position",
  },
  active_views: {
    cols: [{ name: "db_key" }, { name: "view_id" }],
    orderBy: "db_key",
  },
  user_dbs: {
    cols: [{ name: "module" }, { name: "sub_key" }, { name: "label" }, { name: "icon" }, { name: "description" }],
    orderBy: "module, sub_key",
  },
  crm_records: {
    cols: [{ name: "db" }, { name: "id" }, { name: "data", json: true }, { name: "position", num: true }],
    orderBy: "db, position",
  },
  saved_searches: {
    cols: [
      { name: "id" },
      { name: "kind" },
      { name: "name" },
      { name: "definition", json: true },
      { name: "schedule" },
      { name: "last_run", nullable: true },
      { name: "position", num: true },
    ],
    orderBy: "position",
  },
  dashboard_layouts: {
    cols: [
      { name: "id" },
      { name: "name" },
      { name: "owner" },
      { name: "chart_ids", json: true },
      { name: "position", num: true },
    ],
    orderBy: "position",
  },
  automation_runs: {
    cols: [
      { name: "id" },
      { name: "rule_id" },
      { name: "rule_name" },
      { name: "trigger_event" },
      { name: "status" },
      { name: "detail" },
      { name: "target", nullable: true },
      { name: "created_at" },
    ],
    orderBy: "created_at, id",
  },
  automation_state: {
    cols: [{ name: "key" }, { name: "value" }],
    orderBy: "key",
  },
  bank_feed_txns: {
    cols: [
      { name: "id" },
      { name: "bank_account" },
      { name: "date" },
      { name: "payee" },
      { name: "description" },
      { name: "amount", num: true },
      { name: "status" },
      { name: "suggested_account", nullable: true },
      { name: "suggested_confidence", num: true, nullable: true },
      { name: "suggested_rule_id", nullable: true },
      { name: "suggested_source", nullable: true },
      { name: "account_id", nullable: true },
      { name: "matched_entry", nullable: true },
      { name: "matched_kind", nullable: true },
      { name: "dismissed_match", nullable: true },
      { name: "source_id", nullable: true },
      { name: "source", nullable: true },
      { name: "created_at" },
    ],
    orderBy: "created_at, id",
  },
  bank_feed_rules: {
    cols: [{ name: "id" }, { name: "keyword" }, { name: "account_id" }, { name: "position", num: true }],
    orderBy: "position",
  },
  esign_envelopes: {
    cols: [
      { name: "id" },
      { name: "seed_row_id", nullable: true },
      { name: "title" },
      { name: "company_id", nullable: true },
      { name: "deal_id", nullable: true },
      { name: "file_name", nullable: true },
      { name: "status" },
      { name: "token" },
      { name: "signer_name", nullable: true },
      { name: "signer_email", nullable: true },
      { name: "created_at" },
      { name: "sent_at", nullable: true },
      { name: "viewed_at", nullable: true },
      { name: "signed_at", nullable: true },
      { name: "signer_ip", nullable: true },
      { name: "content_hash", nullable: true },
      { name: "signed_file_name", nullable: true },
    ],
    orderBy: "created_at, id",
  },
  esign_fields: {
    cols: [
      { name: "id" },
      { name: "envelope_id" },
      { name: "type" },
      { name: "page", num: true },
      { name: "x", num: true },
      { name: "y", num: true },
      { name: "width", num: true },
      { name: "height", num: true },
      { name: "value", nullable: true },
    ],
    orderBy: "envelope_id, id",
  },
  esign_audit: {
    cols: [
      { name: "id" },
      { name: "envelope_id" },
      { name: "event" },
      { name: "actor" },
      { name: "detail" },
      { name: "ip", nullable: true },
      { name: "created_at" },
    ],
    orderBy: "created_at, id",
  },
  process_maps: {
    cols: [
      { name: "id" },
      { name: "title" },
      { name: "seed_key", nullable: true },
      { name: "current_json", json: true },
      { name: "after_a_json", json: true, nullable: true },
      { name: "after_b_json", json: true, nullable: true },
      { name: "after_c_json", json: true, nullable: true },
      { name: "updated_at" },
      { name: "entity" },
    ],
    orderBy: "updated_at, id",
  },
  stripe_webhook_events: {
    cols: [
      { name: "event_id" },
      { name: "type", nullable: true },
      { name: "invoice_id", nullable: true },
      { name: "payment_id", nullable: true },
      { name: "received_at", nullable: true },
    ],
    orderBy: "received_at, event_id",
  },
  import_history: {
    cols: [
      { name: "id" },
      { name: "db_key" },
      { name: "kind" },
      { name: "label" },
      { name: "created_at" },
      { name: "created_by" },
      { name: "status" },
      { name: "rows_created", num: true },
      { name: "rows_skipped", num: true },
      { name: "rows_invalid", num: true },
      { name: "duplicates", num: true },
      { name: "snapshot", json: true, nullable: true },
      { name: "detail" },
    ],
    orderBy: "created_at, id",
  },
};

function parseJsonColumn(value: unknown): unknown {
  if (value == null) return null;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

function toDbValue(spec: ColSpec, value: unknown): string | number | null {
  if (value == null) return null;
  if (spec.json) return typeof value === "string" ? value : JSON.stringify(value);
  if (spec.num) return typeof value === "number" ? value : Number(value);
  return String(value);
}

function isMissingTableError(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  if (e?.code === "42P01") return true; // Postgres: undefined_table
  return /relation .* does not exist|no such table/i.test(e?.message ?? "");
}

/**
 * Read one backed-up table, tolerating a missing import_history table.
 * A database that predates migration 0004 has no such table; export
 * and counts must still work there (the table reads as empty) instead
 * of crashing, because a pre-0004 install backs up first, migrates,
 * then restores. Only import_history is tolerated: any other missing
 * table means the database is genuinely broken and still fails loudly.
 * Restore itself does NOT tolerate it (it deletes from the table), so
 * a restore onto a pre-0004 database fails safely and rolls back.
 */
async function selectTableRows(
  db: ActusDb,
  table: string,
  spec: TableSpec,
  ordered: boolean
): Promise<Record<string, unknown>[]> {
  const colList = spec.cols.map((c) => c.name).join(", ");
  const sql = ordered ? `SELECT ${colList} FROM ${table} ORDER BY ${spec.orderBy}` : `SELECT ${colList} FROM ${table}`;
  let rows: Record<string, unknown>[];
  try {
    rows = (await db.prepare(sql).all()) as Record<string, unknown>[];
  } catch (err) {
    if (table === "import_history" && isMissingTableError(err)) return [];
    throw err;
  }
  return rows.map((row) => {
    const out: Record<string, unknown> = {};
    for (const col of spec.cols) {
      out[col.name] = col.json ? parseJsonColumn(row[col.name]) : (row[col.name] ?? null);
    }
    return out;
  });
}

/** Dump every backed-up table. Deterministic order, so two backups of the same data match. */
export async function exportBackup(db: ActusDb): Promise<BackupData> {
  const tables: Record<string, Record<string, unknown>[]> = {};
  for (const [table, spec] of Object.entries(BACKUP_TABLES)) {
    tables[table] = await selectTableRows(db, table, spec, true);
  }
  return { version: BACKUP_VERSION, kind: "actus-backup", exportedAt: new Date().toISOString(), tables };
}

/** Full structural validation of an uploaded backup. Nothing is written until this passes. */
export function validateBackup(data: unknown): { ok: true; data: BackupData } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return { ok: false, errors: ["Backup file is not a JSON object"] };
  }
  const obj = data as Record<string, unknown>;
  if (obj.kind !== "actus-backup") errors.push('Not an Actus backup (missing kind "actus-backup")');
  if (obj.version !== BACKUP_VERSION) errors.push(`Unsupported backup version ${String(obj.version)} (expected ${BACKUP_VERSION})`);
  if (typeof obj.exportedAt !== "string" || obj.exportedAt === "") errors.push("Backup is missing its export date");
  if (typeof obj.tables !== "object" || obj.tables === null || Array.isArray(obj.tables)) {
    errors.push("Backup is missing its tables");
    return { ok: false, errors };
  }
  const tables = obj.tables as Record<string, unknown>;
  for (const name of Object.keys(tables)) {
    if (!BACKUP_TABLES[name]) errors.push(`Unexpected table "${name}" in backup`);
  }
  for (const [name, spec] of Object.entries(BACKUP_TABLES)) {
    const rows = tables[name];
    if (rows === undefined) {
      errors.push(`Backup is missing table "${name}"`);
      continue;
    }
    if (!Array.isArray(rows)) {
      errors.push(`Table "${name}" is not a list`);
      continue;
    }
    rows.forEach((row, i) => {
      if (typeof row !== "object" || row === null || Array.isArray(row)) {
        errors.push(`Table "${name}" row ${i + 1} is not an object`);
        return;
      }
      const r = row as Record<string, unknown>;
      for (const key of Object.keys(r)) {
        if (!spec.cols.some((c) => c.name === key)) errors.push(`Table "${name}" row ${i + 1} has unexpected column "${key}"`);
      }
      for (const col of spec.cols) {
        const v = r[col.name];
        if (v === undefined) {
          errors.push(`Table "${name}" row ${i + 1} is missing column "${col.name}"`);
          continue;
        }
        if (v === null) {
          if (!col.nullable) errors.push(`Table "${name}" row ${i + 1} has null in required column "${col.name}"`);
          continue;
        }
        if (col.num && typeof v !== "number") errors.push(`Table "${name}" row ${i + 1} column "${col.name}" must be a number`);
        if (!col.num && !col.json && typeof v !== "string")
          errors.push(`Table "${name}" row ${i + 1} column "${col.name}" must be text`);
      }
    });
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, data: data as BackupData };
}

export type BackupCounts = {
  databases: number;
  seedRows: number;
  crmRecords: number;
  auditEntries: number;
  entities: string[];
  views: number;
  importHistory: number;
  totalRows: number;
};

function countsFromTables(tables: Record<string, Record<string, unknown>[]>): BackupCounts {
  const seedDbs = tables.seed_dbs ?? [];
  const seedRows = tables.seed_rows ?? [];
  const crm = tables.crm_records ?? [];
  const entities = seedRows
    .filter((r) => r.db_key === "users:entities")
    .map((r) => {
      const cells = r.cells as unknown[];
      return Array.isArray(cells) && cells.length > 1 ? String(cells[1]) : "";
    })
    .filter(Boolean);
  let total = 0;
  for (const rows of Object.values(tables)) total += rows.length;
  return {
    databases: seedDbs.length,
    seedRows: seedRows.length,
    crmRecords: crm.length,
    auditEntries: seedRows.filter((r) => r.db_key === "users:audit-trail").length,
    entities,
    views: (tables.views ?? []).length,
    importHistory: (tables.import_history ?? []).length,
    totalRows: total,
  };
}

export function backupCounts(data: BackupData): BackupCounts {
  return countsFromTables(data.tables);
}

export async function currentCounts(db: ActusDb): Promise<BackupCounts> {
  const tables: Record<string, Record<string, unknown>[]> = {};
  for (const name of Object.keys(BACKUP_TABLES)) {
    tables[name] = await selectTableRows(db, name, BACKUP_TABLES[name], false);
  }
  return countsFromTables(tables);
}

/**
 * Warnings when a backup does not match the install. A restore with
 * warnings needs an explicit acknowledgment; it is never silent.
 * Entity loss is called out by name, because a Demo-only backup
 * restored onto a private install would wipe Entity 2 and its BPIC
 * workspace.
 */
export function restoreWarnings(current: BackupCounts, backup: BackupCounts): string[] {
  const warnings: string[] = [];
  for (const entity of current.entities) {
    if (!backup.entities.includes(entity)) {
      warnings.push(`Backup does not include ${entity}. Restoring will remove ${entity} and its workspace data.`);
    }
  }
  for (const entity of backup.entities) {
    if (!current.entities.includes(entity)) {
      warnings.push(`Backup includes ${entity}, which this install does not have. Restoring will add it.`);
    }
  }
  if (backup.databases < current.databases) {
    warnings.push(
      `Backup has ${backup.databases} databases; this install has ${current.databases}. Restoring will remove ${current.databases - backup.databases} databases.`
    );
  } else if (backup.databases > current.databases) {
    warnings.push(
      `Backup has ${backup.databases} databases; this install has ${current.databases}. Restoring will add ${backup.databases - current.databases} databases.`
    );
  }
  if (backup.crmRecords < current.crmRecords) {
    warnings.push(
      `Backup has ${backup.crmRecords} CRM records; this install has ${current.crmRecords}. Restoring will remove ${current.crmRecords - backup.crmRecords} records.`
    );
  }
  if (backup.seedRows < current.seedRows) {
    warnings.push(
      `Backup has ${backup.seedRows} seeded rows; this install has ${current.seedRows}. Restoring will remove ${current.seedRows - backup.seedRows} rows.`
    );
  }
  return warnings;
}

/**
 * Replace every backed-up table with the backup's rows, in one transaction.
 * The file is validated in full before anything is deleted: a backup that
 * is missing a table (or has any other structural problem) is refused
 * outright, instead of the restore silently wiping the tables it does
 * not mention. The route validates first too; this is the second line
 * of defence for any other caller.
 */
export async function restoreBackup(db: ActusDb, data: BackupData): Promise<void> {
  const checked = validateBackup(data);
  if (!checked.ok) {
    throw new Error("Refusing to restore an invalid backup: " + checked.errors.join("; "));
  }
  await db.exec("BEGIN");
  try {
    for (const [table, spec] of Object.entries(BACKUP_TABLES)) {
      await db.prepare(`DELETE FROM ${table}`).run();
      const colList = spec.cols.map((c) => c.name).join(", ");
      const placeholders = spec.cols.map(() => "?").join(", ");
      const insert = db.prepare(`INSERT INTO ${table} (${colList}) VALUES (${placeholders})`);
      for (const row of data.tables[table] ?? []) {
        await insert.run(...spec.cols.map((c) => toDbValue(c, row[c.name])));
      }
    }
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
}
