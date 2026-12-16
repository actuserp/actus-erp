// Personal vs team customization (review C1, Dec 16, 2026).
//
// Two layers, deliberately separate:
// - Team defaults: active_views (one default view per database)
//   and workspace_tabs (the shared sidebar). Only workspace
//   editors (Admin, Finance, Manager, Field lead) change these,
//   through the existing routes.
// - My layout: user_active_views (my chosen view per business,
//   user, and database) and user_layouts (my private pins and
//   their order per business). Any signed-in employee may change
//   only their own rows; the server keys every read and write by
//   the session user, never by a client-supplied name.
//
// Resolution order for the view a database opens on: my choice
// for this business wins, then the team default, then the first
// view. Two people selecting different views of the same database
// in the same business keep both choices across sign-ins.

import type { ActusDb } from "./db";

/** Roles that may change the shared team layout. */
export const TEAM_LAYOUT_EDITOR_ROLES = ["Admin", "Finance", "Manager", "Field lead"] as const;

export function canEditTeamLayout(role: string): boolean {
  return (TEAM_LAYOUT_EDITOR_ROLES as readonly string[]).includes(role);
}

/** Stable per-user key: email when known, else the display name. */
export function personalUserKey(user: { email?: string; name?: string } | null | undefined): string {
  return String(user?.email || user?.name || "").trim().toLowerCase();
}

/**
 * Read keys for one person, canonical first: the current
 * email-or-name key, then the legacy display-name key (rows saved
 * before an email was known, or by the old SSR payload that keyed
 * by name), then the stable profile id. Writes still use the
 * single canonical personalUserKey, so no stored row is rewritten
 * and no migration is needed for parity; reads merge the keys
 * with the canonical key winning. A shared display name is not a
 * read key when an email key exists (nameUnique=false), so a
 * second person with the same name never inherits the first
 * person's layout.
 */
export function personalUserKeys(
  user: { email?: string; name?: string; userId?: string } | null | undefined,
  opts?: { nameUnique?: boolean }
): string[] {
  if (!user) return [];
  const canonical = personalUserKey(user);
  const nameKey = String(user.name || "").trim().toLowerCase();
  const raw = [
    canonical,
    opts?.nameUnique === false && canonical !== nameKey ? "" : nameKey,
    String(user.userId || "").trim(),
  ];
  return [...new Set(raw.filter(Boolean))];
}

function readKeys(userKey: string | string[]): string[] {
  const list = Array.isArray(userKey) ? userKey : [userKey];
  return [...new Set(list.map((k) => String(k || "").trim()).filter(Boolean))];
}

async function tablesExist(db: ActusDb): Promise<boolean> {
  try {
    await db.prepare("SELECT 1 FROM user_active_views LIMIT 1").all();
    return true;
  } catch {
    return false;
  }
}

/**
 * My active views, keyed entity -> dbKey -> viewId. Empty when the
 * migration has not run yet, so the team default still applies.
 */
export async function listPersonalActiveViews(
  db: ActusDb,
  userKey: string | string[]
): Promise<Record<string, Record<string, string>>> {
  const keys = readKeys(userKey);
  if (!keys.length || !(await tablesExist(db))) return {};
  const rows = (await db
    .prepare(
      "SELECT entity, user_key, db_key, view_id FROM user_active_views WHERE user_key IN (" +
        keys.map(() => "?").join(", ") +
        ")"
    )
    .all(...keys)) as { entity: string; user_key: string; db_key: string; view_id: string }[];
  const out: Record<string, Record<string, string>> = {};
  // Legacy keys first, canonical key last so it wins a conflict.
  for (const key of [...keys].reverse()) {
    for (const r of rows) {
      if (r.user_key !== key) continue;
      (out[r.entity] = out[r.entity] || {})[r.db_key] = r.view_id;
    }
  }
  return out;
}

/** Save my view choice for one business and database. */
export async function setPersonalActiveView(
  db: ActusDb,
  input: { entity: string; userKey: string; dbKey: string; viewId: string }
): Promise<void> {
  if (!input.entity.trim()) throw new Error("Pick a business first.");
  if (!input.userKey) throw new Error("Sign in to save your layout.");
  if (!/^[a-z0-9-]+:[a-z0-9-]+$/.test(input.dbKey)) throw new Error("That database is not recognized.");
  if (!input.viewId.trim()) throw new Error("Pick a view first.");
  if (!(await tablesExist(db))) {
    throw new Error("Personal layouts are not migrated yet. Run the doctor, then try again.");
  }
  await db
    .prepare(
      "INSERT INTO user_active_views (entity, user_key, db_key, view_id, updated_at) VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT (entity, user_key, db_key) DO UPDATE SET view_id = EXCLUDED.view_id, updated_at = EXCLUDED.updated_at"
    )
    .run(input.entity, input.userKey, input.dbKey, input.viewId, new Date().toISOString());
}

/** The view a database opens on for one person: mine, then team. */
export function resolveActiveViewId(
  teamActiveViews: Record<string, string>,
  personalActiveViews: Record<string, Record<string, string>>,
  entity: string,
  dbKey: string
): string {
  return personalActiveViews?.[entity]?.[dbKey] || teamActiveViews?.[dbKey] || "";
}

/* ---------------- private pins ---------------- */

export type PersonalPin = { key: string; label: string; href: string; icon: string };

/** Clean a pin list from the client: bounded, deduped, order kept. */
export function cleanPersonalPins(value: unknown): PersonalPin[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: PersonalPin[] = [];
  for (const raw of value.slice(0, 60)) {
    const p = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const key = String(p.key ?? "").trim().slice(0, 160);
    const label = String(p.label ?? "").trim().slice(0, 80);
    const href = String(p.href ?? "").trim().slice(0, 300);
    const icon = String(p.icon ?? "star").trim().slice(0, 40) || "star";
    if (!key || !label || seen.has(key)) continue;
    // Pins only ever point inside Actus.
    if (!href.startsWith("/erp") && !href.startsWith("/widgets")) continue;
    seen.add(key);
    out.push({ key, label, href, icon });
  }
  return out;
}

/** My pins per business: entity -> ordered pin list. */
export async function listPersonalLayouts(
  db: ActusDb,
  userKey: string | string[]
): Promise<Record<string, PersonalPin[]>> {
  const keys = readKeys(userKey);
  if (!keys.length || !(await tablesExist(db))) return {};
  let rows: { entity: string; user_key: string; pinned_json: string }[];
  try {
    rows = (await db
      .prepare(
        "SELECT entity, user_key, pinned_json FROM user_layouts WHERE user_key IN (" +
          keys.map(() => "?").join(", ") +
          ")"
      )
      .all(...keys)) as { entity: string; user_key: string; pinned_json: string }[];
  } catch {
    return {};
  }
  const out: Record<string, PersonalPin[]> = {};
  // Legacy keys first, canonical key last so it wins a conflict.
  for (const key of [...keys].reverse()) {
    for (const r of rows) {
      if (r.user_key !== key) continue;
      try {
        out[r.entity] = cleanPersonalPins(JSON.parse(r.pinned_json || "[]"));
      } catch {
        out[r.entity] = [];
      }
    }
  }
  return out;
}

/** Replace my pin list (pin, unpin, and rearrange all land here). */
export async function setPersonalLayout(
  db: ActusDb,
  input: { entity: string; userKey: string; pins: unknown }
): Promise<PersonalPin[]> {
  if (!input.entity.trim()) throw new Error("Pick a business first.");
  if (!input.userKey) throw new Error("Sign in to save your layout.");
  if (!(await tablesExist(db))) {
    throw new Error("Personal layouts are not migrated yet. Run the doctor, then try again.");
  }
  const pins = cleanPersonalPins(input.pins);
  await db
    .prepare(
      "INSERT INTO user_layouts (entity, user_key, pinned_json, updated_at) VALUES (?, ?, ?, ?) " +
        "ON CONFLICT (entity, user_key) DO UPDATE SET pinned_json = EXCLUDED.pinned_json, updated_at = EXCLUDED.updated_at"
    )
    .run(input.entity, input.userKey, JSON.stringify(pins), new Date().toISOString());
  return pins;
}

/** Move one pin up or down inside my list; returns the new order. */
export function movePersonalPin(pins: PersonalPin[], key: string, dir: -1 | 1): PersonalPin[] {
  const idx = pins.findIndex((p) => p.key === key);
  if (idx === -1) return pins.slice();
  const next = idx + dir;
  if (next < 0 || next >= pins.length) return pins.slice();
  const out = pins.slice();
  [out[idx], out[next]] = [out[next], out[idx]];
  return out;
}

/* ---------------- home preference (R03) ---------------- */

export type HomePreference = "process-tree" | "my-day";

/** Roles whose day starts on the one process tree by default. */
export const OPS_LEAD_ROLES = ["Admin", "Manager", "Field lead", "Operations lead", "Owner"] as const;

export function isOpsLeadRole(role: string): boolean {
  return (OPS_LEAD_ROLES as readonly string[]).includes((role ?? "").trim());
}

/** Saved choice wins; otherwise operations leads land on the
 *  process tree and everyone else on My Day. */
export function resolveHomePreference(
  role: string,
  saved?: string | null
): HomePreference {
  if (saved === "process-tree" || saved === "my-day") return saved;
  return isOpsLeadRole(role) ? "process-tree" : "my-day";
}

export async function getHomePreference(
  db: ActusDb,
  input: { entity: string; userKey: string; role: string }
): Promise<{ home: HomePreference; saved: HomePreference | null }> {
  try {
    const row = (await db
      .prepare("SELECT home FROM user_home_preferences WHERE entity=? AND user_key=?")
      .get(input.entity, input.userKey)) as { home: string } | undefined;
    const saved = row?.home === "process-tree" || row?.home === "my-day" ? row.home : null;
    return { home: resolveHomePreference(input.role, saved), saved };
  } catch {
    // Pre-migration install: the role default still applies.
    return { home: resolveHomePreference(input.role, null), saved: null };
  }
}

export async function setHomePreference(
  db: ActusDb,
  input: { entity: string; userKey: string; home: string }
): Promise<HomePreference> {
  if (!input.entity.trim()) throw new Error("Pick a business first.");
  if (!input.userKey) throw new Error("Sign in to save your home preference.");
  if (input.home !== "process-tree" && input.home !== "my-day") {
    throw new Error("Home is the process tree or My Day.");
  }
  await db
    .prepare(
      "INSERT INTO user_home_preferences (entity, user_key, home, updated_at) VALUES (?, ?, ?, ?) " +
        "ON CONFLICT (entity, user_key) DO UPDATE SET home = EXCLUDED.home, updated_at = EXCLUDED.updated_at"
    )
    .run(input.entity, input.userKey, input.home, new Date().toISOString());
  return input.home;
}
