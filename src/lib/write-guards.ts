// Server-side write guards (Batch A P0, Dec 14, 2026): company
// isolation and period-close locks for the generic record routes.
// The client entity switcher is never trusted; the caller's assigned
// businesses come from the session (or the named actor on a local
// install) and both the stored row and the incoming row must belong
// to one of them. Journal entry and line writes also respect the
// period-close lock for the entry's business and date.

import type { ActusDb } from "./db";
import { CompanyAccessError, normalizeEntityTag, rowEntityTag, seedRowVisible } from "./company-access";
import { assertIsoDate, assertPeriodOpen, isIsoDate, lockPeriodBusiness } from "./period-close";
import { secretCellSpec } from "./integration-secrets";

/**
 * Databases only an Admin may write through the generic seed-row
 * routes. users:users is the profile source (role, status, email):
 * a non-admin creating or editing a row there can mint themselves
 * an Admin profile. Entity access, the entities table, and the
 * role/permission tables are the same class of install-wide grant.
 */
export const ADMIN_ONLY_SEED_DBS = new Set([
  "users:users",
  "users:entity-access",
  "users:entities",
  "users:roles-and-permissions",
  "users:role-tab-permissions",
  "users:security-and-sign-on",
]);

/** Roles that read only (users:roles-and-permissions says so). */
export const READ_ONLY_ROLES = new Set(["Viewer", "Contractor"]);

/**
 * Why this caller may not write this seeded database, or null when
 * the write may proceed. A null role is the unidentified local
 * caller (no auth configured, no actor name): the routes refuse
 * that case themselves when auth is configured, and local
 * development keeps its existing behaviour here.
 */
export function seedRowWriteDenial(dbKey: string, role: string | null | undefined): string | null {
  if (role == null) return null;
  if (!role.trim()) return "Your profile has no role that can write records.";
  if (ADMIN_ONLY_SEED_DBS.has(dbKey) && role !== "Admin") {
    return "Only an Admin can change " + dbKey + ".";
  }
  if (READ_ONLY_ROLES.has(role)) {
    return "Your role is read only.";
  }
  return null;
}

/** The Admin-only half of the check, for cell/delete/custom writes
 *  where read-only roles keep their existing narrow allowances
 *  (for example their own sidebar customization). */
export function adminOnlySeedDbDenial(dbKey: string, role: string | null | undefined): string | null {
  if (role == null) return null;
  if (!role.trim() && ADMIN_ONLY_SEED_DBS.has(dbKey)) {
    return "Only an Admin can change " + dbKey + ".";
  }
  if (ADMIN_ONLY_SEED_DBS.has(dbKey) && role !== "Admin") {
    return "Only an Admin can change " + dbKey + ".";
  }
  return null;
}

export async function seedCols(db: ActusDb, dbKey: string): Promise<[string, string?][] | null> {
  const row = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(dbKey)) as
    | { cols: string }
    | undefined;
  return row ? (JSON.parse(row.cols) as [string, string?][]) : null;
}

export async function seedRowCells(db: ActusDb, dbKey: string, rowId: string): Promise<unknown[] | null> {
  const row = (await db
    .prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?")
    .get(dbKey, rowId)) as { cells: string } | undefined;
  return row ? (JSON.parse(row.cells) as unknown[]) : null;
}

async function journalEntryDateEntity(
  db: ActusDb,
  entryId: string
): Promise<{ date: string; entity: string } | null> {
  const cells = await seedRowCells(db, "accounting:journal-entries", entryId.replace(/^@sb:accounting:journal-entries:/, ""));
  if (!cells) return null;
  return { date: String(cells[2] ?? ""), entity: normalizeEntityTag(cells[4]) };
}

/**
 * Refuse a seeded-row write that crosses a company boundary or lands
 * in a closed period. `before` is the stored row (null on create),
 * `after` the incoming row (null on delete).
 */
export async function guardSeedRowWrite(
  db: ActusDb,
  dbKey: string,
  cols: [string, string?][],
  before: unknown[] | null,
  after: unknown[] | null,
  entities: string[] | null | undefined,
  callerName?: string
): Promise<void> {
  if (entities) {
    if (before && !seedRowVisible(dbKey, cols, before, entities, callerName)) {
      throw new CompanyAccessError();
    }
    if (after && !seedRowVisible(dbKey, cols, after, entities, callerName)) {
      throw new CompanyAccessError();
    }
    // The entities and access tables themselves: only an admin
    // assigned to every business named may change them. A restricted
    // caller editing assignments could grant themselves a business.
    if ((dbKey === "users:entity-access" || dbKey === "users:entities") && before && after) {
      const beforeTag = rowEntityTag(cols, before);
      const afterTag = rowEntityTag(cols, after);
      if (dbKey === "users:entities" && (beforeTag !== afterTag || !entities.includes(afterTag || ""))) {
        throw new CompanyAccessError();
      }
    }
  }
  if (dbKey === "sales:quote-lines" && after) {
    const index = cols.findIndex(([name]) => name === "Quote");
    const reference = index < 0 ? "" : String(after[index + 1] ?? "");
    if (reference) {
      const parentKey = "sales:quotes-and-proposals";
      const parentId = reference.replace(/^@sb:sales:quotes-and-proposals:/, "");
      const parent = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ? FOR KEY SHARE")
        .get(parentKey, parentId) as {cells: string} | undefined;
      const parentCols = await seedCols(db, parentKey);
      if (!parent || !parentCols || rowEntityTag(parentCols, JSON.parse(parent.cells)) !== rowEntityTag(cols, after)) {
        throw new CompanyAccessError("Choose an existing quote in this business.");
      }
    }
  }
  // Integration secrets never land in a settings cell (audit Batch
  // 1). The cell route diverts an Admin's secret write into the
  // encrypted store and blanks the cell before this guard runs, so a
  // non-blank secret cell here is a generic write trying to plant
  // plaintext and is refused.
  if (after) {
    const spec = secretCellSpec(dbKey, String(after[0] ?? ""), after);
    if (spec && String(after[spec.valueIndex] ?? "").trim() !== "") {
      const err = new CompanyAccessError(
        "That setting is a secret and is stored encrypted. Save it from its settings page instead."
      );
      throw err;
    }
  }
  // Journal writes take the per-business period lock before the
  // period is read (audit F10). The generic seed-row routes run this
  // guard inside their transaction and again before commit, so the
  // lock is held from the first period read through the write.
  if (dbKey === "accounting:journal-entries") {
    const businesses = new Set<string>();
    for (const cells of [before, after]) {
      if (cells) businesses.add(normalizeEntityTag(cells[4]));
    }
    for (const entity of [...businesses].sort()) await lockPeriodBusiness(db, entity);
    // The incoming date must be a real ISO date, so a malformed
    // date cannot slip past the lock. A legacy stored date that is
    // already malformed does not trap the fix: only its period is
    // checked when it parses, and the corrected row is checked in
    // full.
    if (before && isIsoDate(String(before[2] ?? ""))) {
      await assertPeriodOpen(db, normalizeEntityTag(before[4]), String(before[2] ?? ""));
    }
    if (after) {
      assertIsoDate(String(after[2] ?? ""), "Journal entry date");
      await assertPeriodOpen(db, normalizeEntityTag(after[4]), String(after[2] ?? ""));
    }
  }
  if (dbKey === "accounting:journal-lines") {
    const entryIdx = cols.findIndex((c) => c[0] === "Entry");
    const entries: { date: string; entity: string }[] = [];
    for (const cells of [before, after]) {
      if (!cells || entryIdx < 0) continue;
      const entry = await journalEntryDateEntity(db, String(cells[entryIdx + 1] ?? ""));
      if (entry) entries.push(entry);
    }
    for (const entity of [...new Set(entries.map((e) => e.entity))].sort()) {
      await lockPeriodBusiness(db, entity);
    }
    for (const entry of entries) {
      if (entities && !entities.includes(entry.entity)) throw new CompanyAccessError();
      if (isIsoDate(entry.date)) await assertPeriodOpen(db, entry.entity, entry.date);
    }
  }
}

export function guardCrmWrite(
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
  entities: string[] | null | undefined
): void {
  if (!entities) return;
  for (const rec of [before, after]) {
    if (!rec) continue;
    if (!entities.includes(normalizeEntityTag(rec.entity))) throw new CompanyAccessError();
  }
}
