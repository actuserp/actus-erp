// Audit trail (Dec 8, 2026, bug 8): the trail is the seeded database
// "users:audit-trail" (columns Change, Record, By, When, Details), and until now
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
// Before/after values (Dec 10, 2026, item 7) are stored as structured
// JSON in the Details column ({"before": ..., "after": ...}), never as
// prose in the Change text. Entries written before that change carry
// the values as a trailing suffix ("(was "Open", now "Done")") and the
// viewer still parses that format, so old rows keep rendering.
//
// Event entries (action "event") are not record changes: exports,
// restores, rollbacks, publishes and payments. Their Change text is
// the human sentence itself ("Downloaded a backup (encrypted)"), and
// the Record cell is empty unless the event belongs to a record.
//
// Best-effort by design: an audit failure (missing table, duplicate
// id) is logged to the console and never fails the mutation that
// triggered it. Callers log AFTER their own transaction commits, and
// answer auditDbKey so the client refreshes its in-memory audit table.
// The trail never audits itself: a write to users:audit-trail is skipped.

import type { ActusDb } from "./db";
import { insertMeta, localToday } from "./crm-server";
import { redactSecretText } from "./integration-secrets";

export const AUDIT_DB_KEY = "users:audit-trail";
export const AUDIT_ACTOR = "Ron Burgundy";

export type AuditAction = "created" | "edited" | "deleted" | "event";

export type AuditEntry = {
  action: AuditAction;
  dbKey: string;
  dbLabel: string;
  rowId: string;
  title: string;
  actor?: string;
  /** Single-column edits name the column, e.g. "Status". For "event"
   * entries this is the whole human sentence, e.g. "Downloaded a
   * backup (encrypted)". */
  detail?: string;
  /** Entity tag, e.g. "Entity 1". */
  entity?: string;
  /** Before/after values for a single-column edit (or a payment's paid
   * totals); the viewer shows them side by side. Stored as structured
   * JSON in the Details column, never as text in the Change field. */
  before?: string;
  after?: string;
};

let auditCounter = 0;

function auditRecordRef(dbKey: string, rowId: string): string {
  if (!rowId) return "";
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
  // The trail never audits its own record mutations (an edit to the
  // trail writing another trail row would recurse). Event entries
  // about the trail itself (e.g. exporting the log) are allowed: they
  // describe an action, not a change to a trail row.
  if (entry.dbKey === AUDIT_DB_KEY && entry.action !== "event") return null;
  try {
    const has = await db.prepare("SELECT key FROM seed_dbs WHERE key = ?").get(AUDIT_DB_KEY) as
      | { key: string }
      | undefined;
    if (!has) return null;
    const actor = entry.actor || AUDIT_ACTOR;
    // Secrets never land in the trail (audit Batch 1): every text
    // field passes the redactor before it is stored.
    entry = {
      ...entry,
      title: redactSecretText(entry.title ?? ""),
      detail: entry.detail ? redactSecretText(entry.detail) : entry.detail,
      before: entry.before ? redactSecretText(entry.before) : entry.before,
      after: entry.after ? redactSecretText(entry.after) : entry.after,
    };
    const title = entry.title ? '"' + entry.title + '"' : "record " + entry.rowId;
    const entity = entry.entity ? " · " + entry.entity : "";
    let change: string;
    if (entry.action === "event") {
      change = entry.detail ?? entry.title ?? "Event";
      if (entry.entity) change += entity;
    } else if (entry.action === "created") change = "Created " + title + " in " + entry.dbLabel + entity;
    else if (entry.action === "deleted") change = "Deleted " + title + " from " + entry.dbLabel + entity;
    else change = "Edited " + (entry.detail ? entry.detail + " on " : "") + title + " in " + entry.dbLabel + entity;
    // Structured before/after (item 7): JSON in the Details column.
    // The Change text never carries the values anymore.
    const details =
      entry.before !== undefined || entry.after !== undefined
        ? JSON.stringify({ before: entry.before ?? null, after: entry.after ?? null })
        : "";
    const id = "au-" + Date.now().toString(36) + "-" + (auditCounter++).toString(36);
    const today = localToday();
    const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(AUDIT_DB_KEY)) as {
      m: number;
    };
    await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
      AUDIT_DB_KEY,
      id,
      JSON.stringify([id, change, auditRecordRef(entry.dbKey, entry.rowId), actor, today, details]),
      pos.m + 1
    );
    await insertMeta(db, AUDIT_DB_KEY, id, today, actor);
    return id;
  } catch (err) {
    console.error("[audit] entry failed:", err instanceof Error ? err.message : String(err));
    return null;
  }
}

// ---------------------------------------------------------------------------
// Event entries (Dec 10, 2026, item 7: audit coverage).
//
// One helper per action so each call site is a single line and the
// sentence is spelled in exactly one place. Every helper is
// best-effort through logAudit: a failed entry never fails the action.
// ---------------------------------------------------------------------------

export type AuditEventInput = {
  detail: string;
  dbKey: string;
  dbLabel: string;
  rowId?: string;
  title?: string;
  actor?: string;
  entity?: string;
  /** Before/after values, stored as structured JSON in the Details column. */
  before?: string;
  after?: string;
};

/** Log a non-record event. Returns the new row id, or null when skipped/failed. */
export async function logAuditEvent(db: ActusDb, input: AuditEventInput): Promise<string | null> {
  return logAudit(db, {
    action: "event",
    dbKey: input.dbKey,
    dbLabel: input.dbLabel,
    rowId: input.rowId ?? "",
    title: input.title ?? "",
    detail: input.detail,
    actor: input.actor,
    entity: input.entity,
    before: input.before,
    after: input.after,
  });
}

export async function logBackupDownloaded(
  db: ActusDb,
  actor: string,
  encrypted: boolean,
  counts: { databases: number; seedRows: number }
): Promise<string | null> {
  return logAuditEvent(db, {
    detail:
      `Downloaded a backup${encrypted ? " (encrypted)" : " (not encrypted)"} : ` +
      `${counts.databases} databases, ${counts.seedRows.toLocaleString("en-US")} seeded rows`,
    dbKey: "",
    dbLabel: "Backups",
    actor,
  });
}

export async function logBackupRestored(
  db: ActusDb,
  actor: string,
  exportedAt: string,
  encrypted: boolean,
  counts: { databases: number; seedRows: number; crmRecords: number }
): Promise<string | null> {
  return logAuditEvent(db, {
    detail:
      `Restored a backup from ${exportedAt.slice(0, 10)}${encrypted ? " (encrypted)" : ""} : ` +
      `${counts.databases} databases, ${counts.seedRows.toLocaleString("en-US")} seeded rows, ` +
      `${counts.crmRecords} CRM records`,
    dbKey: "",
    dbLabel: "Backups",
    actor,
  });
}

export async function logCsvExported(db: ActusDb, actor: string, dbKey: string): Promise<string | null> {
  return logAuditEvent(db, {
    detail: `Exported ${auditDbLabel(dbKey)} to CSV`,
    dbKey,
    dbLabel: auditDbLabel(dbKey),
    actor,
  });
}

export async function logCsvImported(
  db: ActusDb,
  actor: string,
  dbKey: string,
  imported: number
): Promise<string | null> {
  return logAuditEvent(db, {
    detail: `Imported ${imported} row${imported === 1 ? "" : "s"} into ${auditDbLabel(dbKey)} from CSV`,
    dbKey,
    dbLabel: auditDbLabel(dbKey),
    actor,
  });
}

export async function logImportRolledBack(
  db: ActusDb,
  actor: string,
  dbKey: string,
  label: string,
  rowsRestored: number
): Promise<string | null> {
  return logAuditEvent(db, {
    detail: `Rolled back import "${label}": ${rowsRestored} row${rowsRestored === 1 ? "" : "s"} restored in ${auditDbLabel(dbKey)}`,
    dbKey,
    dbLabel: auditDbLabel(dbKey),
    actor,
  });
}

export async function logSocialPublished(
  db: ActusDb,
  actor: string,
  rowId: string,
  networks: string[]
): Promise<string | null> {
  const names = networks.map((n) => (n === "linkedin" ? "LinkedIn" : n === "facebook" ? "Facebook" : n));
  return logAuditEvent(db, {
    detail: `Published a social post to ${names.join(", ")}`,
    dbKey: "marketing:social-media",
    dbLabel: "Social media",
    rowId,
    actor,
  });
}

export async function logStripePayment(
  db: ActusDb,
  actor: string,
  invoiceId: string,
  paymentNumber: string,
  amount: number,
  paidBefore: number,
  paidAfter: number
): Promise<string | null> {
  return logAuditEvent(db, {
    detail: `Recorded a Stripe payment of $${amount.toFixed(2)} on invoice ${invoiceId} (${paymentNumber})`,
    dbKey: "accounting:invoices-and-payments",
    dbLabel: "Invoices and payments",
    rowId: invoiceId,
    actor,
    before: `$${paidBefore.toFixed(2)} paid`,
    after: `$${paidAfter.toFixed(2)} paid`,
  });
}

export async function logProposalSent(
  db: ActusDb,
  actor: string,
  quoteId: string,
  title: string,
  signer: string
): Promise<string | null> {
  return logAuditEvent(db, {
    detail: `Sent proposal "${title}" for online signature to ${signer}`,
    dbKey: "sales:quotes-and-proposals",
    dbLabel: "Quotes and proposals",
    rowId: quoteId,
    title,
    actor,
    before: "Draft",
    after: "Sent",
  });
}

export async function logProposalAccepted(
  db: ActusDb,
  actor: string,
  quoteId: string,
  title: string,
  signer: string
): Promise<string | null> {
  return logAuditEvent(db, {
    detail: `Proposal "${title}" accepted online, signed by ${signer}`,
    dbKey: "sales:quotes-and-proposals",
    dbLabel: "Quotes and proposals",
    rowId: quoteId,
    title,
    actor,
    before: "Sent",
    after: "Accepted",
  });
}

export async function logAuditExported(db: ActusDb, actor: string): Promise<string | null> {
  return logAuditEvent(db, {
    detail: "Exported the audit log to CSV",
    dbKey: AUDIT_DB_KEY,
    dbLabel: "Audit log",
    actor,
  });
}

/**
 * The actor name for a mutation: the signed-in or identified caller
 * when there is one, and only then the long-standing fallback name.
 * The fallback string itself is unchanged (the cleanup that would
 * rename it was declined Dec 9, 2026); it simply stops being used
 * for actions a real signed-in user took.
 */
export function actorName(
  caller: { name: string } | null | undefined,
  fallbackName?: string | null
): string {
  const name = caller?.name?.trim();
  if (name) return name;
  // The client always sends the signed-in name as `actor`. When that
  // name has no users:users profile row (a renamed admin, a profile
  // that was never seeded), the lookup resolves nobody and the entry
  // used to credit the fallback name instead of the signed-in user.
  const sent = typeof fallbackName === "string" ? fallbackName.trim() : "";
  return sent ? sent : AUDIT_ACTOR;
}

/** Audit records are immutable: no route may edit or delete one. */
export function isAuditTrailDb(dbKey: string): boolean {
  return dbKey === AUDIT_DB_KEY;
}

export const AUDIT_IMMUTABLE_ERROR = "Audit records cannot be edited or deleted.";

// ---------------------------------------------------------------------------
// Deletions the trail remembers (Dec 19, 2026 audit, High 1).
//
// The Doctor must never recreate a record the user deleted. The
// trail is the tombstone: a "Deleted ..." entry whose record has no
// later "Created ..." entry means the record stays deleted, even
// when a leftover canvas, list row, or seeded row id would otherwise
// make a repair pass rebuild it. Entries are read in trail order
// (position order, oldest first), so the latest word wins: deleting
// a record and later creating it again clears the tombstone.
//
// A deletion is remembered two ways: by record key ("dbKey|id", from
// the Record marker) and by title within its database and business.
// The title form matters for workflows: deleting a workflow row
// leaves its builder canvas behind, and consolidation would create
// a brand-new workflow id titled from that canvas. The deleted
// title in that business is what stops the resurrection.

export type DeletedAuditRecord = {
  dbKey: string;
  id: string;
  title: string;
  entity: string;
};

const AUDIT_CHANGE_RE = /^(Created|Deleted) "(.*)" (?:in|from) .*?(?: · (Entity \d+))?$/;

function auditMarkerKey(marker: string): { dbKey: string; id: string } | null {
  const crm = /^@(dl|ct|co):(.+)$/.exec(marker);
  if (crm) {
    return { dbKey: crm[1] === "dl" ? "crm:deals" : crm[1] === "ct" ? "crm:contacts" : "crm:companies", id: crm[2] };
  }
  const sb = /^@sb:([^:]+):([^:]+):(.+)$/.exec(marker);
  if (sb) return { dbKey: sb[1] + ":" + sb[2], id: sb[3] };
  return null;
}

/**
 * Records the user deleted and did not recreate, from audit-trail
 * rows (cells arrays) in trail order. `keys` holds "dbKey|id" for
 * every tombstoned record; `records` carries the title and business
 * for callers that match by name (workflow consolidation).
 */
export function deletedAuditRecords(rows: unknown[][]): { keys: Set<string>; records: DeletedAuditRecord[] } {
  const byKey = new Map<string, DeletedAuditRecord>();
  const byTitle = new Map<string, DeletedAuditRecord>();
  for (const cells of rows) {
    const change = String(cells[1] ?? "");
    const m = AUDIT_CHANGE_RE.exec(change);
    if (!m) continue;
    const [, action, title, entity] = m;
    const marker = auditMarkerKey(String(cells[2] ?? ""));
    if (!marker) continue;
    const rec: DeletedAuditRecord = { dbKey: marker.dbKey, id: marker.id, title, entity: entity ?? "" };
    const key = rec.dbKey + "|" + rec.id;
    const titleKey = rec.dbKey + "|" + rec.entity + "|" + rec.title;
    if (action === "Deleted") {
      byKey.set(key, rec);
      byTitle.set(titleKey, rec);
    } else {
      // Created again after the delete: the title tombstone lifts,
      // so a workflow recreated under a new id can take its branch
      // back. The deleted id itself stays tombstoned unless that
      // exact id was recreated, so a seeded row the user deleted
      // is not restored next to their replacement.
      byKey.delete(key);
      byTitle.delete(titleKey);
    }
  }
  const records = [...new Map([...byTitle.values()].map((r) => [r.dbKey + "|" + r.id, r])).values()];
  return { keys: new Set(byKey.keys()), records };
}

/**
 * Whether one audit-trail row belongs to a business, for search and
 * other active-entity surfaces (Dec 19, 2026 audit, High 2). The
 * business is named in the Change text; a row naming another
 * business is out, a row naming none is an install-wide event and
 * stays visible, the same rule saved searches and MCP search use.
 */
export function auditRowInEntity(cells: unknown[], entity: string): boolean {
  // Suffix only, like parseAuditEntry: entity-like text inside a
  // user-controlled record title is not scope (Codex PR #63).
  const ent = / · (Entity \d+)$/.exec(String(cells[1] ?? ""));
  return !ent || ent[1] === entity;
}
