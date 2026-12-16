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
  userKey: string
): Promise<Record<string, Record<string, string>>> {
  if (!userKey || !(await tablesExist(db))) return {};
  const rows = (await db
    .prepare("SELECT entity, db_key, view_id FROM user_active_views WHERE user_key = ?")
    .all(userKey)) as { entity: string; db_key: string; view_id: string }[];
  const out: Record<string, Record<string, string>> = {};
  for (const r of rows) {
    (out[r.entity] = out[r.entity] || {})[r.db_key] = r.view_id;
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
  userKey: string
): Promise<Record<string, PersonalPin[]>> {
  if (!userKey || !(await tablesExist(db))) return {};
  let rows: { entity: string; pinned_json: string }[];
  try {
    rows = (await db
      .prepare("SELECT entity, pinned_json FROM user_layouts WHERE user_key = ?")
      .all(userKey)) as { entity: string; pinned_json: string }[];
  } catch {
    return {};
  }
  const out: Record<string, PersonalPin[]> = {};
  for (const r of rows) {
    try {
      out[r.entity] = cleanPersonalPins(JSON.parse(r.pinned_json || "[]"));
    } catch {
      out[r.entity] = [];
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
