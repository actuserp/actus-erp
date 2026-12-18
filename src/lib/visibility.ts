// Page visibility settings (Dec 10, 2026, constraint feature;
// expanded Dec 11, 2026, Batch 3: AI, Usage, Backups, Audit log, and
// System health are governed too, so the owner can hide any standalone
// page per role or per user, not just Constraints).
//
// Which standalone pages a role or a user may see, as set by the
// owner. The data lives in the page_visibility table (migration
// 0007), one row per page per role or user, so a reseed never wipes
// it and other pages can use the same mechanism later. The
// Constraints tab was the first governed item.
//
// Rules, in order:
//   1. An explicit user row wins over a role row, so the owner can
//      hide a page for a role and still show it to one person in
//      that role (or the reverse).
//   2. A role row applies when there is no user row.
//   3. No row means visible. A new page, a new role, or a new user
//      is never hidden by accident.
//
// This is a different layer from the in-app role permissions matrix
// (users:role-tab-permissions, feature f72), which governs the
// seed-database tabs client-side. This one governs standalone pages
// server-side: the page and its API route refuse a caller the setting
// hides, and the app shell hides the tab. Only an Admin (the owner)
// may change settings.
//
// Roles come from the users:roles-and-permissions database; users
// from users:users. Both are read through seed_rows with the column
// index found by label, the same pattern src/lib/auth.ts uses.

import type { ActusDb } from "./db";
import { logAuditEvent } from "./audit";

export type GovernedItem = {
  key: string;
  label: string;
  description: string;
};

export const GOVERNED_ITEMS: GovernedItem[] = [
  {
    key: "constraints",
    label: "Constraints",
    description:
      "The Constraints tab in the dashboards section: the supply or demand verdict, the bottleneck stage, and the chat that prescribes fixes.",
  },
  {
    key: "ai",
    label: "AI",
    description:
      "The AI section: the skills the business writes, the MCP connection details, the connected AI providers and keys, and the chatbot.",
  },
  {
    key: "drive",
    label: "Drive",
    description:
      "Actus Drive: the business file manager, with folders, record-linked files, versions, and expiring share links.",
  },
  {
    key: "usage",
    label: "Usage",
    description: "The Usage tab: the hosted plan reference and the meters that will appear there.",
  },
  {
    key: "backup",
    label: "Backups",
    description: "The Backups page: download the whole install as one file, or restore one.",
  },
  {
    key: "audit",
    label: "Audit log",
    description: "The Audit log page: every record change, newest first, with search and filters.",
  },
  {
    key: "health",
    label: "System health",
    description: "The System health page: one row per check, pass or fail, plus one line of detail.",
  },
];

export function isGovernedItem(key: string): boolean {
  return GOVERNED_ITEMS.some((i) => i.key === key);
}

export type VisibilitySubjectType = "role" | "user";

export type VisibilityRow = {
  itemKey: string;
  subjectType: VisibilitySubjectType;
  subjectId: string;
  visible: boolean;
};

type VisibilityRecord = {
  item_key: string;
  subject_type: string;
  subject_id: string;
  visible: number;
};

async function tableExists(db: ActusDb): Promise<boolean> {
  try {
    await db.prepare("SELECT 1 FROM page_visibility LIMIT 1").all();
    return true;
  } catch {
    return false;
  }
}

/** Every visibility row for one item, in one company. */
export async function listItemVisibility(db: ActusDb, entityId: string, itemKey: string): Promise<VisibilityRow[]> {
  if (!(await tableExists(db))) return [];
  const rows = (await db
    .prepare("SELECT item_key, subject_type, subject_id, visible FROM page_visibility WHERE entity_id = ? AND item_key = ? ORDER BY subject_type, subject_id")
    .all(entityId, itemKey)) as VisibilityRecord[];
  return rows.map((r) => ({
    itemKey: r.item_key,
    subjectType: r.subject_type === "user" ? "user" : "role",
    subjectId: r.subject_id,
    visible: r.visible === 1,
  }));
}

/**
 * Whether one person may see one governed page. Role and user id are
 * the caller's own: the role from the session, the user id from the
 * users:users row. A database that predates migration 0007 answers
 * visible, so an old install never locks anyone out of a page by
 * accident.
 */
export async function isItemVisible(
  db: ActusDb,
  entityId: string,
  itemKey: string,
  role: string,
  userId: string
): Promise<boolean> {
  if (!isGovernedItem(itemKey)) return true;
  if (!(await tableExists(db))) return true;
  const rows = await listItemVisibility(db, entityId, itemKey);
  const userRow = rows.find((r) => r.subjectType === "user" && r.subjectId === userId);
  if (userRow) return userRow.visible;
  const roleRow = rows.find((r) => r.subjectType === "role" && r.subjectId === role);
  if (roleRow) return roleRow.visible;
  return true;
}

/** Set one visibility row. Upserts; returns the stored row. */
export async function setItemVisibility(
  db: ActusDb,
  entityId: string,
  itemKey: string,
  subjectType: VisibilitySubjectType,
  subjectId: string,
  visible: boolean,
  actor: string
): Promise<VisibilityRow> {
  if (!isGovernedItem(itemKey)) throw new Error("Unknown page: " + itemKey);
  if (subjectType !== "role" && subjectType !== "user") throw new Error("Subject must be a role or a user.");
  if (subjectId.trim() === "") throw new Error("Pick a role or a user first.");
  await db
    .prepare(
      "INSERT INTO page_visibility (entity_id, item_key, subject_type, subject_id, visible, updated_at) VALUES (?, ?, ?, ?, ?, now()) " +
        "ON CONFLICT (entity_id, item_key, subject_type, subject_id) DO UPDATE SET visible = EXCLUDED.visible, updated_at = now()"
    )
    .run(entityId, itemKey, subjectType, subjectId, visible ? 1 : 0);
  try {
    await logAuditEvent(db, {
      dbKey: "users:roles-and-permissions",
      dbLabel: "Roles and permissions",
      rowId: itemKey,
      title: "Page visibility changed",
      detail: `${subjectType === "role" ? "Role" : "User"} ${subjectId} may ${visible ? "see" : "no longer see"} the ${itemKey} page.`,
      actor,
      entity: entityId,
      before: "",
      after: visible ? "visible" : "hidden",
    });
  } catch {
    // Audit is best-effort; the setting itself is already saved.
  }
  return { itemKey, subjectType, subjectId, visible };
}

// ---------------------------------------------------------------------------
// Roles and users for the settings page. Read through seed_rows with the
// column index found by label, the same pattern src/lib/auth.ts uses
// for users:users. A missing database reads as the fallback list, so
// the settings page never breaks on a fresh install.
// ---------------------------------------------------------------------------

const FALLBACK_ROLES = ["Admin", "Manager", "Staff", "Viewer"];

async function seedColIndex(db: ActusDb, dbKey: string, label: string): Promise<number> {
  const row = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(dbKey)) as { cols: string } | undefined;
  if (!row) return -1;
  const cols = JSON.parse(row.cols) as [string, string?][];
  return cols.findIndex((c) => c[0] === label);
}

export async function listRoles(db: ActusDb): Promise<string[]> {
  try {
    const idx = await seedColIndex(db, "users:roles-and-permissions", "Role");
    if (idx < 0) return FALLBACK_ROLES;
    const rows = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC").all("users:roles-and-permissions")) as {
      cells: string;
    }[];
    const names = rows
      .map((r) => {
        const cells = JSON.parse(r.cells) as unknown[];
        return String(cells[idx + 1] ?? "").trim();
      })
      .filter((n) => n !== "");
    return names.length > 0 ? names : FALLBACK_ROLES;
  } catch {
    return FALLBACK_ROLES;
  }
}

export type VisibilityUser = { id: string; name: string; role: string };

export async function listVisibilityUsers(db: ActusDb): Promise<VisibilityUser[]> {
  try {
    const roleIdx = await seedColIndex(db, "users:users", "Role");
    const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC").all("users:users")) as {
      id: string;
      cells: string;
    }[];
    return rows
      .map((r) => {
        const cells = JSON.parse(r.cells) as unknown[];
        return {
          id: String(cells[0] ?? ""),
          name: String(cells[1] ?? ""),
          role: roleIdx >= 0 ? String(cells[roleIdx + 1] ?? "") : "",
        };
      })
      .filter((u) => u.id !== "" && u.name !== "");
  } catch {
    return [];
  }
}
