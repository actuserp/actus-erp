// Self-hosted usage counts (Dec 12, 2026 sweep). The Usage page used
// to be a placeholder on a self-hosted install. These are real
// numbers read from this install's own database: how many databases,
// records, users, and entities it holds, and roughly how much record
// data it stores. No hosted meters and no pricing are invented here;
// hosted transfer and request meters still need a hosting
// integration that does not exist in this build.

import type { ActusDb } from "./db";

export type InstallUsage = {
  databases: number;
  records: number;
  users: number;
  entities: number;
  auditEntries: number;
  /** Approximate bytes of stored record cells. */
  recordBytes: number;
};

async function count(db: ActusDb, sql: string, params: string[] = []): Promise<number> {
  try {
    const row = (await db.prepare(sql).get(...params)) as { n: number | string } | undefined;
    const n = Number(row?.n ?? 0);
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

export async function readInstallUsage(db: ActusDb): Promise<InstallUsage> {
  const [databases, seedRecords, crmRecords, users, entities, auditEntries, recordBytes] = await Promise.all([
    count(db, "SELECT COUNT(*) AS n FROM seed_dbs"),
    count(db, "SELECT COUNT(*) AS n FROM seed_rows"),
    count(db, "SELECT COUNT(*) AS n FROM crm_records"),
    count(db, "SELECT COUNT(*) AS n FROM seed_rows WHERE db_key = ?", ["users:users"]),
    count(db, "SELECT COUNT(*) AS n FROM seed_rows WHERE db_key = ?", ["users:entities"]),
    count(db, "SELECT COUNT(*) AS n FROM seed_rows WHERE db_key = ?", ["users:audit-trail"]),
    count(db, "SELECT COALESCE(SUM(OCTET_LENGTH(cells)), 0) AS n FROM seed_rows"),
  ]);
  return {
    databases,
    records: seedRecords + crmRecords,
    users,
    entities,
    auditEntries,
    recordBytes,
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return (unit === 0 ? String(Math.round(value)) : value.toFixed(1)) + " " + units[unit];
}
