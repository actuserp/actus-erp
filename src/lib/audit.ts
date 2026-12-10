// Audit trail (Dec 8, 2026, bug 8): the trail is the seeded database
// "users:audit-trail" (columns Change, Record, By, When), and until now
// nothing ever wrote to it: hundreds of records exist with 0 entries.
// logAudit appends one row per mutation, in the same shape as the
// seeded rows (au1-au8) and through the same seed_rows insert the
// seed-rows/create route uses, plus record_meta, so the entry shows on
// the Audit trail page like any other record.
//
// The Change text carries the action, the record title, the database
// and the entity ("Created "Acme" in Companies · Entity 1"); the Record
// cell carries the relation marker (@dl/@ct/@co for the three CRM
// databases, @sb:<module>:<key>:<id> for seeded rows) so the trail
// table renders a chip that opens the record. The By cell is the actor,
// the When cell is today's local date, matching the existing rows.
//
// Best-effort by design: an audit failure (missing table, duplicate
// id) is logged to the console and never fails the mutation that
// triggered it. Callers log AFTER their own transaction commits, and
// answer auditDbKey so the client refreshes its in-memory audit table.
// The trail never audits itself: a write to users:audit-trail is skipped.

import type { ActusDb } from "./db";
import { insertMeta, localToday } from "./crm-server";

export const AUDIT_DB_KEY = "users:audit-trail";
export const AUDIT_ACTOR = "Ron Burgundy";

export type AuditAction = "created" | "edited" | "deleted";

export type AuditEntry = {
  action: AuditAction;
  dbKey: string;
  dbLabel: string;
  rowId: string;
  title: string;
  actor?: string;
  /** Single-column edits name the column, e.g. "Status". */
  detail?: string;
  /** Entity tag, e.g. "Entity 1". */
  entity?: string;
  /** Before/after values for a single-column edit; the viewer shows
   * them side by side. Stored as a trailing suffix on the Change text
   * ("(was "Open", now "Done")") because the trail's columns are fixed. */
  before?: string;
  after?: string;
};

let auditCounter = 0;

function auditRecordRef(dbKey: string, rowId: string): string {
  if (dbKey === "crm:deals") return "@dl:" + rowId;
  if (dbKey === "crm:contacts") return "@ct:" + rowId;
  if (dbKey === "crm:companies") return "@co:" + rowId;
  const idx = dbKey.indexOf(":");
  if (idx === -1) return "";
  return "@sb:" + dbKey.slice(0, idx) + ":" + dbKey.slice(idx + 1) + ":" + rowId;
}

/** Human label for a database key: "Deals", "Quotes and proposals". */
export function auditDbLabel(dbKey: string): string {
  if (dbKey === "crm:deals") return "Deals";
  if (dbKey === "crm:contacts") return "Contacts";
  if (dbKey === "crm:companies") return "Companies";
  const slug = dbKey.indexOf(":") === -1 ? dbKey : dbKey.slice(dbKey.indexOf(":") + 1);
  return slug
    .split("-")
    .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(" ");
}

/** Entity tag of a seeded row: its Entity column, blank means Entity 1. */
export async function seedRowEntity(db: ActusDb, dbKey: string, cells: unknown[]): Promise<string | undefined> {
  try {
    const row = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(dbKey)) as { cols: string } | undefined;
    if (!row) return undefined;
    const cols = JSON.parse(row.cols) as [string, string?][];
    const idx = cols.findIndex((c) => c[0] === "Entity");
    if (idx === -1) return undefined;
    const v = cells[idx + 1];
    return v == null || v === "" ? "Entity 1" : String(v);
  } catch {
    return undefined;
  }
}

/** Append one audit row. Returns the new row id, or null when skipped/failed. */
export async function logAudit(db: ActusDb, entry: AuditEntry): Promise<string | null> {
  if (entry.dbKey === AUDIT_DB_KEY) return null;
  try {
    const has = await db.prepare("SELECT key FROM seed_dbs WHERE key = ?").get(AUDIT_DB_KEY) as
      | { key: string }
      | undefined;
    if (!has) return null;
    const actor = entry.actor || AUDIT_ACTOR;
    const title = entry.title ? '"' + entry.title + '"' : "record " + entry.rowId;
    const entity = entry.entity ? " · " + entry.entity : "";
    let change: string;
    if (entry.action === "created") change = "Created " + title + " in " + entry.dbLabel + entity;
    else if (entry.action === "deleted") change = "Deleted " + title + " from " + entry.dbLabel + entity;
    else change = "Edited " + (entry.detail ? entry.detail + " on " : "") + title + " in " + entry.dbLabel + entity;
    if (entry.before !== undefined && entry.after !== undefined && entry.before !== entry.after) {
      change += ' (was "' + entry.before + '", now "' + entry.after + '")';
    }
    const id = "au-" + Date.now().toString(36) + "-" + (auditCounter++).toString(36);
    const today = localToday();
    const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(AUDIT_DB_KEY)) as {
      m: number;
    };
    await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
      AUDIT_DB_KEY,
      id,
      JSON.stringify([id, change, auditRecordRef(entry.dbKey, entry.rowId), actor, today]),
      pos.m + 1
    );
    await insertMeta(db, AUDIT_DB_KEY, id, today, actor);
    return id;
  } catch (err) {
    console.error("[audit] entry failed:", err instanceof Error ? err.message : String(err));
    return null;
  }
}
