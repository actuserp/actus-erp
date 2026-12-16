import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { callerFromSession, callerOwnsPersonal, isDisplayNameUnique, resolveActingUser } from "@/lib/column-access";
import {
  configureWorkspaceTab,
  createWorkspaceTab,
  deleteWorkspaceTab,
  duplicateWorkspaceTab,
  isWorkspaceMode,
  isWorkspaceTabKind,
  listWorkspaceModes,
  listWorkspaceTabs,
  reorderWorkspaceTabs,
  restoreKeptDatabaseTab,
  setWorkspaceMode,
  updateWorkspaceTab,
} from "@/lib/workspace-tabs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Custom tabs and the starter workspace (Dec 13, 2026).
//
// GET returns every custom tab and every explicit workspace mode.
// The boot payload carries the same data, so this route is for
// checks and repairs rather than the first render.
//
// POST takes one action:
//   create     { entity, parentKey, kind, label, icon, target, config }
//   update     { entity, id, label, icon, visible, config }
//   reorder    { entity, parentKey, ids }
//   delete     { entity, id, deleteData }
//   set-mode   { entity, mode }
//
// Delete keeps data by default. deleteData removes the database
// behind a database tab and its database sub-tabs, through the
// same shared delete path All databases uses, and only when the
// caller asks for it in plain terms. A link or report tab never
// deletes the thing it points at.
//
// Changing tabs is an editor action: Admin, Finance, Manager, and
// Field lead may do it. The entity must be a real entity, so a tab
// can never land in a workspace that does not exist.

const EDITOR_ROLES = ["Admin", "Finance", "Manager", "Field lead"];

/**
 * Resolve a business reference to its entity tag. Tabs created by
 * older builds can carry the legal name ("Demo Company") instead of
 * the tag ("Entity 8"); accepting both is what lets right-click
 * Move to Trash delete a legacy Untitled tab instead of failing
 * with "business not recognized" and leaving it in the sidebar.
 */
async function resolveEntityTag(entity: string): Promise<string | null> {
  const db = getDb();
  const rows = (await db
    .prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:entities'")
    .all()) as { cells: string }[];
  if (!rows.length) return entity;
  for (const r of rows) {
    try {
      const cells = JSON.parse(r.cells) as unknown[];
      const tag = String(cells[1] ?? "");
      const legalName = String(cells[2] ?? "");
      if (tag === entity || (legalName && legalName === entity)) return tag;
    } catch { /* skip unparseable row */ }
  }
  return null;
}

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const db = getDb();
  // Same shared caller and owner rule as the boot payload (C01):
  // email or stable profile id always match, a legacy
  // display-name owner matches only when that name is unique.
  // The old email-or-name check hid legacy name-owned tabs here
  // while loadState showed them.
  const caller = callerFromSession(session);
  const nameUnique = await isDisplayNameUnique(db, caller.name);
  const tabs = (await listWorkspaceTabs(db)).filter((t) => {
    if (!session.entities.includes(t.entity)) return false;
    const w = (t.config as { widget?: { scope?: string; ownerEmail?: string } }).widget;
    return w?.scope !== "user" || callerOwnsPersonal(w.ownerEmail, caller, { nameUnique });
  });
  return authJson({ ok: true, tabs, modes: await listWorkspaceModes(db) });
}

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return authJson({ error: "Invalid JSON body" }, 400);
  }
  const db = getDb();
  const session = await getSessionUser(request);
  const actor = typeof body.actor === "string" ? body.actor : null;
  const caller = await resolveActingUser(db, session, actor);
  if (!caller) return authJson({ error: "Not signed in" }, 401);
  if (!EDITOR_ROLES.includes(caller.role)) {
    return authJson({ error: "Your role cannot change tabs. Ask an admin or manager." }, 403);
  }
  const entityRef = typeof body.entity === "string" ? body.entity.trim() : "";
  if (!entityRef) return authJson({ error: "Pick an entity first." }, 400);
  const entity = await resolveEntityTag(entityRef);
  if (!entity) return authJson({ error: "That business is not recognized." }, 400);
  const action = typeof body.action === "string" ? body.action : "";
  try {
    if (action === "set-mode") {
      if (!isWorkspaceMode(body.mode)) return authJson({ error: "Workspace mode must be starter or full." }, 400);
      const out = await setWorkspaceMode(db, entity, body.mode, caller.name);
      return authJson({ ok: true, ...out });
    }
    if (action === "create") {
      if (!isWorkspaceTabKind(body.kind)) return authJson({ error: "Pick a tab kind first." }, 400);
      const tab = await createWorkspaceTab(db, {
        entity,
        parentKey: typeof body.parentKey === "string" ? body.parentKey : "",
        kind: body.kind,
        label: typeof body.label === "string" ? body.label : "",
        icon: typeof body.icon === "string" ? body.icon : "table",
        target: typeof body.target === "string" ? body.target : "",
        config:
          body.config && typeof body.config === "object" && !Array.isArray(body.config)
            ? (body.config as Record<string, unknown>)
            : {},
        actor: caller.name,
      });
      return authJson({ ok: true, tab });
    }
    if (action === "restore-database") {
      const tab = await restoreKeptDatabaseTab(
        db,
        entity,
        typeof body.dbKey === "string" ? body.dbKey : "",
        typeof body.label === "string" ? body.label : "",
        caller.name
      );
      return authJson({ ok: true, tab });
    }
    if (action === "update") {
      const id = typeof body.id === "string" ? body.id : "";
      if (!id) return authJson({ error: "Pick a tab first." }, 400);
      const tab = await updateWorkspaceTab(
        db,
        entity,
        id,
        {
          label: typeof body.label === "string" ? body.label : undefined,
          icon: typeof body.icon === "string" ? body.icon : undefined,
          visible: typeof body.visible === "boolean" ? body.visible : undefined,
          position: typeof body.position === "number" ? body.position : undefined,
          parentKey: typeof body.parentKey === "string" ? body.parentKey : undefined,
          config:
            body.config && typeof body.config === "object" && !Array.isArray(body.config)
              ? (body.config as Record<string, unknown>)
              : undefined,
        },
        caller.name
      );
      return authJson({ ok: true, tab });
    }
    if (action === "configure") {
      const id = typeof body.id === "string" ? body.id : "";
      if (!id) return authJson({ error: "Pick a tab first." }, 400);
      if (!isWorkspaceTabKind(body.kind)) return authJson({ error: "Pick what this tab shows first." }, 400);
      const tab = await configureWorkspaceTab(db, entity, id, {
        kind: body.kind,
        label: typeof body.label === "string" ? body.label : undefined,
        icon: typeof body.icon === "string" ? body.icon : undefined,
        target: typeof body.target === "string" ? body.target : undefined,
        template: typeof body.template === "string" ? body.template : undefined,
        config:
          body.config && typeof body.config === "object" && !Array.isArray(body.config)
            ? (body.config as Record<string, unknown>)
            : undefined,
      }, caller.name);
      return authJson({ ok: true, tab });
    }
    if (action === "reorder") {
      const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === "string") : [];
      const tabs = await reorderWorkspaceTabs(
        db,
        entity,
        typeof body.parentKey === "string" ? body.parentKey : "",
        ids,
        caller.name
      );
      return authJson({ ok: true, tabs });
    }
    if (action === "duplicate") {
      const id = typeof body.id === "string" ? body.id : "";
      if (!id) return authJson({ error: "Pick a tab first." }, 400);
      const out = await duplicateWorkspaceTab(db, entity, id, caller.name);
      return authJson({ ok: true, tab: out.tab, tabs: out.tabs });
    }
    if (action === "delete") {
      const id = typeof body.id === "string" ? body.id : "";
      if (!id) return authJson({ error: "Pick a tab first." }, 400);
      const { deleted, childIds, dataDeleted, deletedTargets } = await deleteWorkspaceTab(
        db,
        entity,
        id,
        caller.name,
        { deleteData: body.deleteData === true }
      );
      return authJson({ ok: true, deleted, childIds, dataDeleted, deletedTargets });
    }
    return authJson({ error: "Unknown action: " + action }, 400);
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Could not save that tab change." }, 400);
  }
}
