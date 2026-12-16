// Company isolation (Batch A P0, Dec 14, 2026).
//
// One install can hold several businesses (entity tags such as
// "Entity 1"). A signed-in user is assigned to some of them in
// users:entity-access. This module is the server-side rule every read
// and write path uses: a row tagged for a business the caller is not
// assigned to never leaves the server and can never be written by
// that caller. The client entity switcher is only a view choice.
//
// Rows with no Entity column are shared install data (users, roles,
// settings catalogs) and stay visible. A blank Entity cell reads as
// the working default business, matching the client. The entities
// table itself is filtered to the caller's businesses, and the
// entity-access table to the caller's own row, so business names and
// assignments for other companies do not leak either.

export type CompanyCaller = {
  name: string;
  role: string;
  userId?: string;
  entities: string[];
  defaultEntity?: string;
};

export const DEFAULT_ENTITY_TAG = "Entity 1";

export function normalizeEntityTag(value: unknown): string {
  const tag = typeof value === "string" ? value.trim() : "";
  return tag || DEFAULT_ENTITY_TAG;
}

/** Entity tag on a seeded row, or null when the table has no Entity column. */
export function rowEntityTag(cols: [string, string?][], cells: unknown[]): string | null {
  const idx = cols.findIndex((c) => c[0] === "Entity");
  if (idx < 0) return null;
  return normalizeEntityTag(cells[idx + 1]);
}

export function canAccessEntity(entities: string[] | null | undefined, entity: unknown): boolean {
  if (!entities) return true;
  return entities.includes(normalizeEntityTag(entity));
}

/** Whether a seeded row may be shown to a caller assigned to `entities`. */
export function seedRowVisible(
  dbKey: string,
  cols: [string, string?][],
  cells: unknown[],
  entities: string[] | null | undefined,
  callerName?: string
): boolean {
  if (!entities) return true;
  if (dbKey === "users:entities") {
    const tag = rowEntityTag(cols, cells);
    return tag !== null && entities.includes(tag);
  }
  if (dbKey === "users:entity-access") {
    // Assignment rows are keyed by user name in the first column.
    return callerName !== undefined && String(cells[1] ?? "") === callerName;
  }
  const tag = rowEntityTag(cols, cells);
  if (tag === null) return true;
  return entities.includes(tag);
}

export function filterSeedRows<T extends unknown[]>(
  dbKey: string,
  cols: [string, string?][],
  rows: T[],
  entities: string[] | null | undefined,
  callerName?: string
): T[] {
  if (!entities) return rows;
  return rows.filter((r) => seedRowVisible(dbKey, cols, r, entities, callerName));
}

/**
 * Audit rows (users:audit-trail) have no Entity column; the business
 * is named in the change text. A row is visible only when every
 * business it names is one the caller is assigned to, the same rule
 * the boot payload applies in state.ts. Rows naming no business
 * (install-wide events) stay visible.
 */
export function filterAuditTrailRows<T extends unknown[]>(
  rows: T[],
  entities: string[] | null | undefined
): T[] {
  if (!entities) return rows;
  return rows.filter((r) => {
    const text = r.map((c) => String(c ?? "")).join(" ");
    const tags = text.match(/Entity \d+/g) || [];
    return tags.every((t) => entities.includes(t));
  });
}

/**
 * The multi-company list (users:multi-company) names companies by
 * legal name and has no Entity column. Keep only rows whose company
 * name belongs to a business the caller is assigned to; the caller
 * passes those legal names (from the already-filtered entities
 * table). An empty name set keeps nothing.
 */
export function filterMultiCompanyRows<T extends unknown[]>(
  rows: T[],
  legalNames: Set<string> | null | undefined
): T[] {
  if (!legalNames) return rows;
  return rows.filter((r) => legalNames.has(String(r[1] ?? "")));
}

/** CRM records carry the tag in their `entity` field. */
export function crmRecordVisible(record: Record<string, unknown>, entities: string[] | null | undefined): boolean {
  if (!entities) return true;
  return entities.includes(normalizeEntityTag(record.entity));
}

export class CompanyAccessError extends Error {
  status = 403;
  constructor(message = "You do not have access to that business.") {
    super(message);
  }
}

export function assertEntityAccess(entities: string[] | null | undefined, entity: unknown): string {
  const tag = normalizeEntityTag(entity);
  if (entities && !entities.includes(tag)) throw new CompanyAccessError();
  return tag;
}

/**
 * The business a write belongs to: the requested tag when the caller
 * may use it, else a refusal. A caller with no assignment list
 * (internal scripts) keeps the requested tag.
 */
export function resolveWriteEntity(
  entities: string[] | null | undefined,
  requested: unknown,
  fallback?: string
): string {
  const tag = typeof requested === "string" && requested.trim() ? requested.trim() : fallback || DEFAULT_ENTITY_TAG;
  return assertEntityAccess(entities, tag);
}

/* ---------------- location restriction for list views ----------------
 *
 * Location grants (location_access_grants, migration 0035) narrow
 * one user inside one business to named locations. The accounting
 * reports enforced them from the start; generic list views were
 * entity-scoped only, so a location-restricted user could still
 * read other locations' invoice and expense rows in the boot
 * payload and the seed-rows list API. The filter below closes that
 * in state.ts and /api/seed-rows.
 *
 * Rules mirror resolveReportScope in accounting-reports.ts: Admin
 * and Owner bypass, no grant rows for a business means no
 * narrowing there, and a blank Location cell reads as No location,
 * visible to a restricted user only when a grant names it
 * ("__none__" or "No location").
 *
 * Only tables whose Location cell is the business location tag are
 * scoped. Tables where Location means something else (a menu slot,
 * a backup destination, a warehouse address, a job posting city)
 * stay entity-scoped, so the filter never hides rows for the wrong
 * reason. */

export const LOCATION_SCOPED_DBS = new Set([
  "accounting:invoices-and-payments",
  "accounting:expenses-and-receipts",
  "accounting:vendor-bills",
  "accounting:journal-entries",
  "sales:quotes-and-proposals",
  "sales:sales-orders",
  "projects:projects",
  "projects:jobs",
]);

export type LocationGrantLike = { entity: string; locationName: string };

/** Granted location names per business tag, or null when the
 *  caller is unrestricted (Admin, Owner, or no grants at all). */
export function locationGrantsByEntity(
  role: string,
  grants: LocationGrantLike[]
): Map<string, Set<string>> | null {
  if (role === "Admin" || role === "Owner") return null;
  if (!grants.length) return null;
  const byEntity = new Map<string, Set<string>>();
  for (const g of grants) {
    const tag = normalizeEntityTag(g.entity);
    if (!byEntity.has(tag)) byEntity.set(tag, new Set());
    byEntity.get(tag)!.add(String(g.locationName || "").trim());
  }
  return byEntity;
}

/** Whether one seeded row survives the caller's location grants.
 *  Rows in unscoped tables, and rows in a business with no grant
 *  rows, always survive. */
export function seedRowLocationVisible(
  dbKey: string,
  cols: [string, string?][],
  cells: unknown[],
  grantsByEntity: Map<string, Set<string>> | null
): boolean {
  if (!grantsByEntity) return true;
  if (!LOCATION_SCOPED_DBS.has(dbKey)) return true;
  const entity = rowEntityTag(cols, cells) ?? DEFAULT_ENTITY_TAG;
  const granted = grantsByEntity.get(entity);
  if (!granted) return true;
  const idx = cols.findIndex((c) => c[0] === "Location");
  if (idx < 0) return true;
  const location = String(cells[idx + 1] ?? "").trim();
  if (!location) return granted.has("__none__") || granted.has("No location");
  return granted.has(location);
}

export function filterSeedRowsByLocation<T extends unknown[]>(
  dbKey: string,
  cols: [string, string?][],
  rows: T[],
  grantsByEntity: Map<string, Set<string>> | null
): T[] {
  if (!grantsByEntity || !LOCATION_SCOPED_DBS.has(dbKey)) return rows;
  return rows.filter((r) => seedRowLocationVisible(dbKey, cols, r, grantsByEntity));
}
