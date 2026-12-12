// Audit-log viewer data (Dec 10, 2026, pre-public four, item 3).
//
// The trail is the seeded database users:audit-trail (cells [id, Change,
// Record, By, When, Details]). The Change text carries the action, the
// record title, the database and the entity ("Created "Acme" in Companies ·
// Entity 1"). Before/after values live as structured JSON in the
// Details column ({"before": ..., "after": ...}) on entries written
// after Dec 10, 2026 (item 7); older entries carry them as a trailing
// suffix on the Change text ("(was "Open", now "Done")"), which this
// module still parses, so old rows keep rendering. This module parses
// rows into structured entries so the viewer can filter by actor,
// entity, action and date, and export the filtered list to CSV.
//
// Filtering happens in code, not SQL: the trail is small (a few hundred
// rows at most on a fresh install), and the action and entity live
// inside the Change text.

import type { ActusDb } from "./db";
import { AUDIT_DB_KEY } from "./audit";
import { toCsv } from "./saved-search";

export type AuditViewerAction = "created" | "edited" | "deleted" | "other";

export type AuditViewerEntry = {
  id: string;
  action: AuditViewerAction;
  change: string;
  record: string;
  by: string;
  when: string;
  entity: string;
  before?: string;
  after?: string;
};

export type AuditFilters = {
  actor?: string;
  entity?: string;
  action?: string;
  from?: string;
  to?: string;
  q?: string;
};

const BEFORE_AFTER_RE = / \(was "(.*)", now "(.*)"\)$/;
const ENTITY_RE = / · (Entity \d+)$/;

/** Parse one audit-trail row's cells into a structured entry.
 * Before/after come from the Details column (structured JSON) when
 * the row has one; rows written before Dec 10, 2026 fall back to the
 * old trailing suffix on the Change text. */
export function parseAuditEntry(id: string, cells: unknown[]): AuditViewerEntry {
  const change = String(cells[1] ?? "");
  const record = String(cells[2] ?? "");
  const by = String(cells[3] ?? "");
  const when = String(cells[4] ?? "");
  let action: AuditViewerAction = "other";
  if (change.startsWith("Created ")) action = "created";
  else if (change.startsWith("Edited ")) action = "edited";
  else if (change.startsWith("Deleted ")) action = "deleted";
  let body = change;
  let before: string | undefined;
  let after: string | undefined;
  const detailsRaw = cells[5];
  if (typeof detailsRaw === "string" && detailsRaw !== "") {
    try {
      const parsed = JSON.parse(detailsRaw) as { before?: unknown; after?: unknown };
      if (parsed && typeof parsed === "object") {
        if (parsed.before != null) before = String(parsed.before);
        if (parsed.after != null) after = String(parsed.after);
      }
    } catch {
      // A Details cell that is not JSON is ignored; the suffix fallback below still applies.
    }
  }
  if (before === undefined && after === undefined) {
    const ba = BEFORE_AFTER_RE.exec(body);
    if (ba) {
      before = ba[1];
      after = ba[2];
      body = body.slice(0, ba.index);
    }
  }
  let entity = "";
  const ent = ENTITY_RE.exec(body);
  if (ent) entity = ent[1];
  // `change` keeps the full stored text (old rows still show their
  // suffix in the Change column, as they always have); `body` is only
  // the parsing scratch copy.
  return { id, action, change, record, by, when, entity, before, after };
}

function matches(entry: AuditViewerEntry, f: AuditFilters): boolean {
  if (f.actor && !entry.by.toLowerCase().includes(f.actor.toLowerCase())) return false;
  if (f.entity && entry.entity !== f.entity) return false;
  if (f.action && entry.action !== f.action) return false;
  if (f.from && entry.when < f.from) return false;
  if (f.to && entry.when > f.to) return false;
  if (f.q) {
    const q = f.q.toLowerCase();
    const hay = (entry.change + " " + entry.record + " " + entry.by).toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

/** Newest first (the trail appends at the end). Returns the page and the filtered total. */
export async function listAuditEntries(
  db: ActusDb,
  filters: AuditFilters,
  limit = 200,
  offset = 0
): Promise<{ entries: AuditViewerEntry[]; total: number }> {
  const rows = (await db
    .prepare("SELECT id, cells FROM seed_rows WHERE db_key = ? ORDER BY position DESC LIMIT 5000")
    .all(AUDIT_DB_KEY)) as { id: string; cells: string }[];
  const entries = rows
    .map((r) => {
      try {
        return parseAuditEntry(r.id, JSON.parse(r.cells) as unknown[]);
      } catch {
        return null;
      }
    })
    .filter((e): e is AuditViewerEntry => e !== null)
    .filter((e) => matches(e, filters));
  return { entries: entries.slice(offset, offset + limit), total: entries.length };
}

/** Distinct actors and entities in the trail, for the filter dropdowns. */
export async function auditFilterOptions(db: ActusDb): Promise<{ actors: string[]; entities: string[] }> {
  const rows = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ?").all(AUDIT_DB_KEY)) as {
    cells: string;
  }[];
  const actors = new Set<string>();
  const entities = new Set<string>();
  for (const r of rows) {
    try {
      const e = parseAuditEntry("", JSON.parse(r.cells) as unknown[]);
      if (e.by) actors.add(e.by);
      if (e.entity) entities.add(e.entity);
    } catch {
      // One malformed row must not empty the whole viewer.
    }
  }
  // The seeded trail rows carry no entity tag and may name actors who
  // are no longer users, so the dropdowns also offer every entity and
  // every user. The filters were empty on Dec 12, 2026 even though
  // the trail had entries; this keeps them populated regardless.
  try {
    const entityRows = (await db
      .prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:entities'")
      .all()) as { cells: string }[];
    for (const r of entityRows) {
      const cells = JSON.parse(r.cells) as unknown[];
      const name = String(cells[1] ?? "").trim();
      if (name) entities.add(name);
    }
    const userRows = (await db
      .prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:users'")
      .all()) as { cells: string }[];
    for (const r of userRows) {
      const cells = JSON.parse(r.cells) as unknown[];
      const name = String(cells[1] ?? "").trim();
      if (name) actors.add(name);
    }
  } catch {
    // Filter options are best-effort; the entries still list.
  }
  return { actors: [...actors].sort(), entities: [...entities].sort() };
}

export function auditEntriesToCsv(entries: AuditViewerEntry[]): string {
  return toCsv(
    ["Date", "Actor", "Action", "Entity", "Record", "Change", "Before", "After"],
    entries.map((e) => [e.when, e.by, e.action, e.entity, e.record, e.change, e.before ?? "", e.after ?? ""])
  );
}
