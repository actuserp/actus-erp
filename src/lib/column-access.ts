// Per-column access (Dec 11, 2026, column-headers build): Notion-style
// Property access. For each column the owner/admin can set who can see
// it and who can edit it, per role and per user.
//
// Rules, in order:
//   1. An Admin always sees and edits every column, whatever the rows
//      say. The admin (Brendan Steele, actuserp@gmail.com) can never be
//      locked out of a column.
//   2. No row for a column means everyone can view and edit it. A new
//      column, a new role, or a new user is never hidden by accident.
//   3. A row restricts only the lists it sets. When view_roles or
//      view_users is non-empty, only a caller whose role is in
//      view_roles or whose name is in view_users may see the column.
//      When both are empty, everyone may see it.
//   4. Edit is checked among the people who can see the column. When
//      edit_roles or edit_users is non-empty, only a caller whose role
//      is in edit_roles or whose name is in edit_users may change its
//      values; when both are empty, everyone who can see it can edit it.
//
// Identity: the server resolves the caller from the Supabase session
// when one exists (authoritative), else from the `actor` name the
// caller sends, looked up in users:users for its role. The data routes
// in this app are unauthenticated by design (the machine login is the
// boundary for a local install, the same as the existing records and
// seed-rows routes), so an unidentified caller (no session, no actor)
// is unrestricted: that keeps existing callers working (automations,
// seed scripts, smoke checks) and means access rows only bite
// identified non-admin callers. The browser client always sends its
// signed-in user as `actor`, so the app's own client is always
// identified; on a hosted install with Supabase Auth the session wins
// and cannot be spoofed by a body field.
//
// This is a different layer from the six-page visibility system
// (src/lib/visibility.ts), which governs standalone pages, and from
// the role permission matrix (users:role-tab-permissions), which
// governs whole databases. This one governs single columns, on top of
// both: a column a caller cannot see is hidden from the table, board,
// calendar, and record drawer (client, src/app/erp/crm-app.js), its
// values are stripped from API reads, and writes to it are rejected
// with 403 (server, the records and seed-rows routes).

import type { ActusDb } from "./db";
import { crmDefaultFor, fullSchema, parseDbKey, readOwners, type DbKey } from "./crm-server";
import { CRM_COLS } from "./seed";

export const ADMIN_ROLE = "Admin";

export type ColumnAccessRule = {
  dbKey: string;
  colId: string;
  viewRoles: string[];
  viewUsers: string[];
  editRoles: string[];
  editUsers: string[];
};

export type ColumnAccessInput = {
  viewRoles?: string[];
  viewUsers?: string[];
  editRoles?: string[];
  editUsers?: string[];
};

/** The caller an access check runs as, or null when unidentified. */
export type Caller = { name: string; role: string; userId?: string; email?: string; entities?: string[]; defaultEntity?: string } | null;

/** A Supabase session user, as getSessionUser returns it. */
export type SessionLike = { name: string; role: string; userId: string; email?: string; entities?: string[]; defaultEntity?: string } | null;

/**
 * The one typed caller constructor for a signed-in session (C01).
 * Every boot path builds its caller here so no path can drop the
 * email or the stable profile id: the ERP server component (SSR
 * payload), /api/state (client bootstrap and the standalone shell,
 * which fetches it), /api/workspace-tabs, and /api/seed-rows.
 * Personal widget tabs are owned by email (legacy rows by display
 * name) and location grants are keyed by name or email, so a
 * caller without email silently lost personal tabs and shipped
 * unrestricted locations in the SSR payload (review finding 4).
 * Undefined fields stay absent rather than present-but-undefined.
 */
export function callerFromSession(session: NonNullable<SessionLike>): NonNullable<Caller> {
  const email = typeof session.email === "string" ? session.email.trim() : "";
  return {
    name: session.name,
    role: session.role,
    userId: session.userId,
    ...(email ? { email } : {}),
    ...(session.entities ? { entities: session.entities } : {}),
    ...(session.defaultEntity ? { defaultEntity: session.defaultEntity } : {}),
  };
}

function identityKey(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/**
 * Every key a personal row may be owned by for this caller, most
 * specific first: email, display name (legacy), stable profile id.
 * Blank and duplicate keys are dropped. Name is included only
 * when it is not known to be shared: pass nameUnique=false when
 * another profile carries the same display name, so a legacy
 * name-keyed row never resolves to the wrong person.
 */
export function callerIdentityKeys(
  caller: { email?: string; name?: string; userId?: string } | null | undefined,
  opts?: { nameUnique?: boolean }
): string[] {
  if (!caller) return [];
  const raw = [caller.email, opts?.nameUnique === false ? "" : caller.name, caller.userId];
  const out: string[] = [];
  for (const value of raw) {
    const key = typeof value === "string" ? value.trim() : "";
    if (key && !out.some((k) => identityKey(k) === identityKey(key))) out.push(key);
  }
  return out;
}

/**
 * Whether a personal (user-scope) row owned by `owner` belongs to
 * this caller. Owner filtering stays intact: an empty owner or an
 * unidentified caller never matches, and another user's email or
 * profile id never matches. Legacy rows owned by display name
 * match only when that name is unique (opts.nameUnique !== false);
 * an ambiguous name fails closed until reconciliation, per C01.
 */
export function callerOwnsPersonal(
  owner: unknown,
  caller: Caller,
  opts?: { nameUnique?: boolean }
): boolean {
  const wanted = identityKey(owner);
  if (!wanted || !caller) return false;
  return callerIdentityKeys(caller, opts).some((k) => identityKey(k) === wanted);
}

/**
 * Whether exactly one users:users profile carries this display
 * name. Legacy name-keyed ownership resolves only then. A missing
 * roster or an unreadable one answers false (fail closed for the
 * name fallback; email and profile-id ownership are unaffected).
 */
export async function isDisplayNameUnique(db: ActusDb, name: string): Promise<boolean> {
  const wanted = identityKey(name);
  if (!wanted) return false;
  try {
    const colsRow = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get("users:users")) as
      | { cols: string }
      | undefined;
    if (!colsRow) return false;
    const cols = JSON.parse(colsRow.cols) as [string, string?][];
    const nameIdx = cols.findIndex((c) => c[0] === "User" || c[0] === "Name");
    const ni = nameIdx >= 0 ? nameIdx : 0;
    const rows = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ?").all("users:users")) as {
      cells: string;
    }[];
    let count = 0;
    for (const r of rows) {
      const cells = JSON.parse(r.cells) as unknown[];
      if (identityKey(String(cells[ni + 1] ?? "")) === wanted) count += 1;
      if (count > 1) return false;
    }
    return count === 1;
  } catch {
    return false;
  }
}

function asList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string" && v.trim() !== "").map((v) => v.trim());
}

function parseList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    return asList(JSON.parse(raw) as unknown);
  } catch {
    return [];
  }
}

function normalizeInput(input: ColumnAccessInput): { viewRoles: string[]; viewUsers: string[]; editRoles: string[]; editUsers: string[] } {
  return {
    viewRoles: asList(input.viewRoles),
    viewUsers: asList(input.viewUsers),
    editRoles: asList(input.editRoles),
    editUsers: asList(input.editUsers),
  };
}

/** Whether this caller may see a column governed by this rule (or by no rule). */
export function canViewColumn(rule: ColumnAccessRule | null | undefined, caller: Caller): boolean {
  if (!caller) return true;
  if (caller.role === ADMIN_ROLE) return true;
  if (!rule) return true;
  if (rule.viewRoles.length === 0 && rule.viewUsers.length === 0) return true;
  return rule.viewRoles.includes(caller.role) || rule.viewUsers.includes(caller.name);
}

/** Whether this caller may change values in a column governed by this rule. */
export function canEditColumn(rule: ColumnAccessRule | null | undefined, caller: Caller): boolean {
  if (!caller) return true;
  if (caller.role === ADMIN_ROLE) return true;
  if (!canViewColumn(rule, caller)) return false;
  if (!rule) return true;
  if (rule.editRoles.length === 0 && rule.editUsers.length === 0) return true;
  return rule.editRoles.includes(caller.role) || rule.editUsers.includes(caller.name);
}

async function tableExists(db: ActusDb): Promise<boolean> {
  try {
    await db.prepare("SELECT 1 FROM column_access LIMIT 1").all();
    return true;
  } catch {
    return false;
  }
}

type AccessRow = {
  db_key: string;
  col_id: string;
  view_roles: string | null;
  view_users: string | null;
  edit_roles: string | null;
  edit_users: string | null;
};

function rowToRule(r: AccessRow): ColumnAccessRule {
  return {
    dbKey: r.db_key,
    colId: r.col_id,
    viewRoles: parseList(r.view_roles),
    viewUsers: parseList(r.view_users),
    editRoles: parseList(r.edit_roles),
    editUsers: parseList(r.edit_users),
  };
}

/**
 * Every access rule, nested dbKey -> colId -> rule. A database that
 * predates migration 0011 answers empty, so an old install never locks
 * anyone out of a column by accident.
 */
export async function listColumnAccess(db: ActusDb): Promise<Record<string, Record<string, ColumnAccessRule>>> {
  if (!(await tableExists(db))) return {};
  const rows = (await db
    .prepare("SELECT db_key, col_id, view_roles, view_users, edit_roles, edit_users FROM column_access ORDER BY db_key ASC, col_id ASC")
    .all()) as AccessRow[];
  const out: Record<string, Record<string, ColumnAccessRule>> = {};
  for (const r of rows) {
    (out[r.db_key] = out[r.db_key] || {})[r.col_id] = rowToRule(r);
  }
  return out;
}

/** The rule for one column, or null when it has the default (everyone). */
export async function getColumnAccess(db: ActusDb, dbKey: string, colId: string): Promise<ColumnAccessRule | null> {
  if (!(await tableExists(db))) return null;
  const row = (await db
    .prepare("SELECT db_key, col_id, view_roles, view_users, edit_roles, edit_users FROM column_access WHERE db_key = ? AND col_id = ?")
    .get(dbKey, colId)) as AccessRow | undefined;
  return row ? rowToRule(row) : null;
}

/**
 * Set one column's access. All four lists empty means the default, so
 * the row is deleted instead of stored. Returns the stored rule, or
 * null when the column is back to the default.
 */
export async function setColumnAccess(
  db: ActusDb,
  dbKey: string,
  colId: string,
  input: ColumnAccessInput
): Promise<ColumnAccessRule | null> {
  const rule = normalizeInput(input);
  const isDefault =
    rule.viewRoles.length === 0 && rule.viewUsers.length === 0 && rule.editRoles.length === 0 && rule.editUsers.length === 0;
  if (isDefault) {
    await db.prepare("DELETE FROM column_access WHERE db_key = ? AND col_id = ?").run(dbKey, colId);
    return null;
  }
  await db
    .prepare(
      "INSERT INTO column_access (db_key, col_id, view_roles, view_users, edit_roles, edit_users) VALUES (?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(db_key, col_id) DO UPDATE SET view_roles = EXCLUDED.view_roles, view_users = EXCLUDED.view_users, " +
        "edit_roles = EXCLUDED.edit_roles, edit_users = EXCLUDED.edit_users"
    )
    .run(
      dbKey,
      colId,
      JSON.stringify(rule.viewRoles),
      JSON.stringify(rule.viewUsers),
      JSON.stringify(rule.editRoles),
      JSON.stringify(rule.editUsers)
    );
  return { dbKey, colId, ...rule };
}

/** Drop one column's access row (used when the column itself is deleted). */
export async function deleteColumnAccess(db: ActusDb, dbKey: string, colId: string): Promise<void> {
  try {
    await db.prepare("DELETE FROM column_access WHERE db_key = ? AND col_id = ?").run(dbKey, colId);
  } catch {
    // A database that predates migration 0011 has no table: nothing to drop.
  }
}

/** Column ids in this database that this caller may not see. */
export async function hiddenColumnIds(db: ActusDb, dbKey: string, caller: Caller): Promise<string[]> {
  if (!caller || caller.role === ADMIN_ROLE) return [];
  const all = await listColumnAccess(db);
  const rules = all[dbKey] || {};
  return Object.keys(rules).filter((colId) => !canViewColumn(rules[colId], caller));
}

/**
 * The first column in `colIds` this caller may not edit, or null when
 * all are editable. Loads only the rules for this database.
 */
export async function firstNonEditableColumn(
  db: ActusDb,
  dbKey: string,
  colIds: string[],
  caller: Caller
): Promise<string | null> {
  if (!caller || caller.role === ADMIN_ROLE) return null;
  const all = await listColumnAccess(db);
  const rules = all[dbKey] || {};
  for (const colId of colIds) {
    if (!canEditColumn(rules[colId] || null, caller)) return colId;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Caller resolution
// ---------------------------------------------------------------------------

/**
 * Look up a user by display name in users:users (cells[1] is the name,
 * cells[2] the role), the same profile source the client reads. Column
 * indexes come from the labels ("User" or "Name", "Role"), with the
 * first/second-column positions as fallback.
 */
export async function lookupUserByName(
  db: ActusDb,
  name: string
): Promise<{ name: string; role: string; userId: string; email?: string } | null> {
  try {
    const colsRow = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get("users:users")) as { cols: string } | undefined;
    if (!colsRow) return null;
    const cols = JSON.parse(colsRow.cols) as [string, string?][];
    // The name column is labelled "User" in users:users (cells[1]);
    // role is cells[2]. Labels win when present, positions are the fallback.
    const nameIdx = cols.findIndex((c) => c[0] === "User" || c[0] === "Name");
    const roleIdx = cols.findIndex((c) => c[0] === "Role");
    const emailIdx = cols.findIndex((c) => c[0] === "Email");
    const ni = nameIdx >= 0 ? nameIdx : 0;
    const ri = roleIdx >= 0 ? roleIdx : 1;
    const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC").all("users:users")) as {
      id: string;
      cells: string;
    }[];
    for (const r of rows) {
      const cells = JSON.parse(r.cells) as unknown[];
      if (String(cells[ni + 1] ?? "").trim().toLowerCase() === name.trim().toLowerCase()) {
        // Email travels with the preview/actor caller too (C01):
        // without it a preview-as-user boot lost that user's
        // personal tabs and email-keyed location grants.
        const email = emailIdx >= 0 ? String(cells[emailIdx + 1] ?? "").trim() : "";
        return {
          name: String(cells[ni + 1] ?? name).trim(),
          role: String(cells[ri + 1] ?? ""),
          userId: String(cells[0] ?? r.id ?? ""),
          ...(email ? { email } : {}),
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Resolve who is acting: the Supabase session first (authoritative on
 * a hosted install), else the `actor` name the caller sent, looked up
 * for its role. Null when neither identifies anyone.
 */
export async function resolveActingUser(
  db: ActusDb,
  session: SessionLike,
  actorName?: string | null
): Promise<Caller> {
  if (session) return callerFromSession(session);
  if (typeof actorName === "string" && actorName.trim() !== "") {
    const user = await lookupUserByName(db, actorName.trim());
    if (!user) return null;
    // Company assignment for the named actor, so write routes can
    // enforce isolation even on a local install without a session.
    // A session, when one exists, always wins over the actor name.
    try {
      const rows = (await db
        .prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:entity-access'")
        .all()) as { cells: string }[];
      for (const row of rows) {
        const cells = JSON.parse(row.cells) as unknown[];
        if (String(cells[1] ?? "") !== user.name) continue;
        const entities = String(cells[2] ?? "")
          .split(",")
          .map((e) => e.trim())
          .filter((e) => /^Entity \d+$/.test(e));
        if (!entities.length) continue;
        return { ...user, entities, defaultEntity: String(cells[3] ?? "") || entities[0] };
      }
    } catch {
      // No access table yet: the caller stays unscoped.
    }
    return user;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Write enforcement for full-record saves
// ---------------------------------------------------------------------------

/** The default value a fresh record carries in one column. */
async function defaultForColumn(db: ActusDb, parsed: DbKey, colId: string): Promise<unknown> {
  const cols = await fullSchema(db, parsed);
  const col = cols.find((c) => c.id === colId);
  if (!col) return "";
  let options: string[] | undefined;
  if (parsed.kind === "crm") {
    const base = CRM_COLS[parsed.db]?.find((c) => c.id === colId);
    if (base?.options) options = base.options;
  }
  if (!options) {
    const row = (await db.prepare("SELECT options FROM custom_cols WHERE db_key = ? AND col_id = ?").get(parsed.key, colId)) as
      | { options: string | null }
      | undefined;
    if (row?.options) {
      try {
        const parsedOptions = JSON.parse(row.options) as unknown[];
        options = parsedOptions.map((o) => (typeof o === "string" ? o : (o as { label: string }).label));
      } catch {
        options = undefined;
      }
    }
  }
  return crmDefaultFor(col.type, options, readOwners());
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * The first restricted column a save would change, or null when the
 * save touches no column this caller may not edit. For an update the
 * comparison is against the stored record; for a create (before null)
 * it is against the column default, so a new record carrying the
 * defaults the system would assign anyway is not rejected for
 * columns the caller cannot edit.
 */
export async function firstDeniedWriteColumn(
  db: ActusDb,
  dbKey: string,
  before: Record<string, unknown> | null,
  rec: Record<string, unknown>,
  caller: Caller
): Promise<string | null> {
  if (!caller || caller.role === ADMIN_ROLE) return null;
  const parsed = await parseDbKey(db, dbKey);
  if (!parsed) return null;
  const all = await listColumnAccess(db);
  const rules = all[parsed.key] || {};
  for (const colId of Object.keys(rec)) {
    if (colId === "id") continue;
    if (canEditColumn(rules[colId] || null, caller)) continue;
    if (before) {
      if (!sameValue(before[colId], rec[colId])) return colId;
    } else {
      const def = await defaultForColumn(db, parsed, colId);
      if (!sameValue(def, rec[colId])) return colId;
    }
  }
  return null;
}

/**
 * Restore values this caller may not see from the stored record, so a
 * full-record save from a stripped boot payload cannot delete them.
 * Mutates `rec` in place. No-op for unidentified callers, Admins, and
 * creates (there is no stored record to restore from).
 */
export async function restoreHiddenValues(
  db: ActusDb,
  dbKey: string,
  before: Record<string, unknown> | null,
  rec: Record<string, unknown>,
  caller: Caller
): Promise<void> {
  if (!caller || caller.role === ADMIN_ROLE || !before) return;
  const all = await listColumnAccess(db);
  const rules = all[dbKey] || {};
  for (const [colId, rule] of Object.entries(rules)) {
    if (!canViewColumn(rule, caller) && colId in before) rec[colId] = before[colId];
  }
}
