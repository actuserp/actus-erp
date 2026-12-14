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
