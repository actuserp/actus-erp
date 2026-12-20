// Custom tabs, sub-tabs, and the starter workspace (Dec 13, 2026).
//
// Brendan's decision: a new user starts with a small workspace and
// adds tabs as they go. The standard starter tabs are CRM, Processes
// (process trees and Workflows), Projects, Tasks, Meetings,
// Library, and Constraints, plus My Day and Settings so the app
// stays usable. Constraints joined the starter set Dec 13, 2026:
// the bottleneck verdict is core, so Demo and every new account
// see it without toggling. The defaults live in code, so existing
// installs pick it up on upgrade with no migration, and an
// explicit Off switch for the tab still wins over the default. The
// full tab set still exists. In the starter workspace it starts
// hidden, and each tab comes back on its own from Add or hide tabs
// or all at once by switching the entity to the full workspace.
//
// Which mode an entity is in:
//   1. An explicit row in entity_workspace wins. Switching an entity
//      in Add or hide tabs writes that row.
//   2. With no row, an entity whose Status is Demo uses the starter
//      workspace. A fresh install ships Demo Company, and Brendan's
//      Demo Company (Entity 8) reads the same way, so both open in
//      the starter view with no backfill.
//   3. With no row, every other entity uses the full workspace, so
//      an existing business keeps its current view on upgrade until
//      someone switches it.
//
// Custom tabs live in workspace_tabs, one row per tab per entity.
// Kinds: database (a new table created for the tab), page (free-form
// blocks in config), report (a dashboard or chart), and link (an
// existing database or page placed under this tab). Deleting a tab
// never deletes data unless the caller passes deleteData for a
// database tab. The default keeps the database, hidden from the
// sidebar and still listed in All databases.
//
// A database made for a tab carries Title, Status, Due, Place, and
// Entity columns plus Table, Board, Calendar, Map, and Chart views,
// so every generic database function works on it from the first
// open. The Entity column is what scopes its rows to the entity the
// tab belongs to. No user_dbs row is written for it: the tab is its
// only sidebar entry, so it never shows twice.
//
// A database that predates migration 0014 reads as no custom tabs
// and no explicit modes. The default rule above still applies, so
// Demo opens in the starter view and the doctor brings the tables
// in on launch.

import { withDbTransaction, type ActusDb } from "./db";
import { logAuditEvent } from "./audit";
import { deleteDatabase, isCoreCrmDbKey } from "./delete-database";

export type WorkspaceMode = "starter" | "full";
export type WorkspaceTabKind = "database" | "page" | "report" | "link";

export type WorkspaceTab = {
  id: string;
  entity: string;
  parentKey: string;
  kind: WorkspaceTabKind;
  label: string;
  icon: string;
  target: string;
  config: Record<string, unknown>;
  position: number;
  visible: boolean;
  createdBy?: string;
  updatedAt?: string;
};

/** Rail modules in the starter workspace, in rail order. */
export const STARTER_MODULES = ["crm", "workflows", "projects", "reporting", "website"] as const;

/**
 * Sub-tabs shown in the starter workspace, keyed by module. Tasks
 * sits under Projects. Meetings sits under Library. My Day is the
 * home page behind My Tasks. Settings lives in the account menu and
 * is never hidden.
 */
export const STARTER_SUBS: Record<string, string[]> = {
  crm: ["deals", "contacts", "companies"],
  workflows: ["process-maps", "workflows"],
  projects: ["projects", "tasks"],
  meetings: ["meetings"],
  reporting: ["my-day", "constraint-finder"],
  // Website joins the starter set Dec 16, 2026: Demo's pages were
  // invisible because the whole module started hidden there.
  website: ["website-editor", "wb-dashboard", "wb-pages", "wb-posts"],
};

/** Bottom-of-sidebar items shown in the starter workspace. */
export const STARTER_SIDE = ["side:library", "side:meetings", "side:mytasks"] as const;

/** Built-in modules a custom sub-tab can sit under. */
export const BUILTIN_PARENTS = [
  "crm",
  "sales",
  "accounting",
  "purchasing",
  "reporting",
  "users",
  "projects",
  "hr",
  "workflows",
  "databases",
  "integrations",
  "marketing",
  "website",
  "meetings",
  "library",
  "bpic",
  "research",
  "mbp",
] as const;

/**
 * Icons the add-tab picker offers. Each one exists in icons.json.
 * The picker also offers emoji, stored as "emoji:<grapheme>" in the
 * same icon column, so no schema change is needed and the sidebar
 * renders either form at rail size. Upload is deferred: there is no
 * small per-tab image path yet, and emoji plus named icons cover
 * the Notion-style choice Brendan asked for.
 */
export const TAB_ICONS = [
  "table",
  "doc",
  "pie",
  "folder",
  "checksq",
  "calendar",
  "contacts",
  "projects",
  "workflows",
  "star",
  "target",
  "book",
  "list",
  "grid",
  "map",
  "mic",
] as const;

export function isWorkspaceMode(value: unknown): value is WorkspaceMode {
  return value === "starter" || value === "full";
}

export function isWorkspaceTabKind(value: unknown): value is WorkspaceTabKind {
  return value === "database" || value === "page" || value === "report" || value === "link";
}

/** The mode an entity uses when nobody has switched it yet. */
export function defaultWorkspaceMode(entityStatus: string): WorkspaceMode {
  return entityStatus === "Demo" ? "starter" : "full";
}

/** An explicit choice wins over the default rule. */
export function resolveWorkspaceMode(stored: unknown, entityStatus: string): WorkspaceMode {
  return isWorkspaceMode(stored) ? stored : defaultWorkspaceMode(entityStatus);
}

export function slugifyTabLabel(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

async function tablesExist(db: ActusDb): Promise<boolean> {
  try {
    await db.prepare("SELECT 1 FROM workspace_tabs LIMIT 1").all();
    return true;
  } catch {
    return false;
  }
}

type TabRecord = {
  id: string;
  entity: string;
  parent_key: string;
  kind: string;
  label: string;
  icon: string;
  target: string;
  config: string;
  position: number;
  visible: number;
  created_by?: string;
  updated_at?: string | Date;
};

function rowToTab(r: TabRecord): WorkspaceTab {
  let config: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(r.config || "{}") as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      config = parsed as Record<string, unknown>;
    }
  } catch {
    config = {};
  }
  return {
    id: r.id,
    entity: r.entity,
    parentKey: r.parent_key || "",
    kind: isWorkspaceTabKind(r.kind) ? r.kind : "page",
    label: r.label,
    icon: r.icon || "table",
    target: r.target || "",
    config,
    position: Number(r.position) || 0,
    visible: r.visible !== 0,
    createdBy: r.created_by || "",
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : "",
  };
}

/** Every custom tab in the install, ordered for the sidebar. */
export async function listWorkspaceTabs(db: ActusDb): Promise<WorkspaceTab[]> {
  if (!(await tablesExist(db))) return [];
  const rows = (await db
    .prepare(
      "SELECT id, entity, parent_key, kind, label, icon, target, config, position, visible, created_by, updated_at FROM workspace_tabs ORDER BY entity ASC, parent_key ASC, position ASC, label ASC"
    )
    .all()) as TabRecord[];
  return rows.map(rowToTab);
}

/** Explicit starter or full choices, keyed by entity tag. */
export async function listWorkspaceModes(db: ActusDb): Promise<Record<string, WorkspaceMode>> {
  try {
    const rows = (await db.prepare("SELECT entity, mode FROM entity_workspace").all()) as {
      entity: string;
      mode: string;
    }[];
    const out: Record<string, WorkspaceMode> = {};
    for (const r of rows) {
      if (isWorkspaceMode(r.mode)) out[r.entity] = r.mode;
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Record an explicit mode for one entity. Only writes when the
 * caller asks, so an existing choice is never overwritten by a
 * backfill or a default.
 */
export async function setWorkspaceMode(
  db: ActusDb,
  entity: string,
  mode: WorkspaceMode,
  actor: string
): Promise<{ entity: string; mode: WorkspaceMode }> {
  if (!entity.trim()) throw new Error("Pick an entity first.");
  if (!isWorkspaceMode(mode)) throw new Error("Workspace mode must be starter or full.");
  await db
    .prepare(
      "INSERT INTO entity_workspace (entity, mode, updated_at) VALUES (?, ?, now()) " +
        "ON CONFLICT (entity) DO UPDATE SET mode = EXCLUDED.mode, updated_at = now()"
    )
    .run(entity, mode);
  try {
    await logAuditEvent(db, {
      dbKey: "users:entities",
      dbLabel: "Entities",
      rowId: entity,
      title: "Workspace switched",
      detail: `${entity} now uses the ${mode} workspace.`,
      actor,
      entity,
      before: "",
      after: mode,
    });
  } catch {
    // Audit is best-effort; the setting itself is already saved.
  }
  return { entity, mode };
}

/**
 * Give a brand-new entity the starter workspace, once. The insert
 * does nothing when a row already exists, so onboarding and the demo
 * loader can call it without ever overwriting a choice.
 */
export async function ensureStarterWorkspace(db: ActusDb, entity: string): Promise<void> {
  try {
    await db
      .prepare(
        "INSERT INTO entity_workspace (entity, mode, updated_at) VALUES (?, 'starter', now()) ON CONFLICT (entity) DO NOTHING"
      )
      .run(entity);
  } catch {
    // A database that predates migration 0014 has no table yet. The
    // default rule covers Demo entities, and the doctor applies the
    // migration on launch.
  }
}

export type CreateTabInput = {
  entity: string;
  parentKey: string;
  kind: WorkspaceTabKind;
  label: string;
  icon: string;
  target: string;
  config: Record<string, unknown>;
  actor: string;
};

function cleanLabel(label: string): string {
  const clean = label.trim().slice(0, 80);
  if (!clean) throw new Error("Give the tab a name first.");
  return clean;
}

export function cleanTabIcon(icon: string): string {
  const value = String(icon || "").trim();
  if ((TAB_ICONS as readonly string[]).includes(value)) return value;
  if (value.startsWith("emoji:")) {
    const glyph = value.slice("emoji:".length).trim();
    // One grapheme-ish emoji: short, no ASCII letters, digits, or
    // markup, so the stored value can never smuggle HTML or a word.
    if (glyph && glyph.length <= 8 && !/[A-Za-z0-9<>&"'/\\]/.test(glyph)) {
      return "emoji:" + glyph;
    }
  }
  return "table";
}

function cleanIcon(icon: string): string {
  return cleanTabIcon(icon);
}

/** Page blocks: heading, text, and to-do lines, capped in size. */
export function cleanPageBlocks(value: unknown): { type: string; text: string; done?: boolean }[] {
  if (!Array.isArray(value)) return [{ type: "text", text: "" }];
  const blocks = value
    .slice(0, 200)
    .map((b) => {
      const block = (b || {}) as Record<string, unknown>;
      const type = block.type === "heading" || block.type === "todo" ? block.type : "text";
      const out: { type: string; text: string; done?: boolean } = {
        type,
        text: String(block.text ?? "").slice(0, 4000),
      };
      if (type === "todo") out.done = block.done === true;
      return out;
    })
    .filter((b) => b.text.trim() !== "" || b.type !== "text");
  return blocks.length ? blocks : [{ type: "text", text: "" }];
}

/** Tab color dot palette. Stored as config.color, one of these. */
export const TAB_COLORS = ["", "red", "orange", "yellow", "green", "blue", "purple", "pink", "gray"] as const;
export function cleanTabColor(value: unknown): string {
  const v = typeof value === "string" ? value.trim().toLowerCase() : "";
  return (TAB_COLORS as readonly string[]).includes(v) ? v : "";
}

function cleanConfig(kind: WorkspaceTabKind, config: Record<string, unknown>): Record<string, unknown> {
  const color = cleanTabColor(config.color);
  const locked = config.locked === true;
  const out: Record<string, unknown> =
    kind === "page" ? { blocks: cleanPageBlocks(config.blocks) } : {};
  if (kind === "page" && config.setup === true) out.setup = true;
  if (color) out.color = color;
  if (locked) out.locked = true;
  if (config.favorite === true) out.favorite = true;
  if (config.offline === true) out.offline = true;
  if (typeof config.offlineAt === "string" && config.offlineAt) out.offlineAt = config.offlineAt.slice(0, 40);
  if (["table", "board", "calendar", "chart", "map"].includes(String(config.defaultView))) {
    out.defaultView = String(config.defaultView);
  }
  // A widget tab stamp (exact install and release) survives tab
  // edits and moves; dropping it would orphan the sidebar tab from
  // its install (review G3 reinstall and placement).
  const widget = config.widget;
  if (widget && typeof widget === "object" && !Array.isArray(widget)) {
    const w = widget as Record<string, unknown>;
    const clean: Record<string, string> = {};
    for (const k of ["installId", "releaseId", "slug", "version", "tier", "scope", "ownerEmail"]) {
      if (typeof w[k] === "string" && w[k]) clean[k] = String(w[k]).slice(0, 300);
    }
    if (clean.installId && clean.slug) out.widget = clean;
  }
  return out;
}

export function tabIsLocked(tab: WorkspaceTab): boolean {
  return tab.config.locked === true;
}
const LOCKED_MSG = "This tab is locked. Unlock it at the top of the tab first.";

/** Preconfigured database templates for the inline tab setup. */
export const TAB_TEMPLATES: Record<string, { label: string; cols: [string, string?][] }> = {
  "task-tracker": {
    label: "Task tracker",
    cols: [["Title"], ["Status", "chip"], ["Owner", "person"], ["Due", "date"], ["Priority", "chip"], ["Entity", "chip"]],
  },
  contacts: {
    label: "Contacts",
    cols: [["Title"], ["Email", "email"], ["Phone", "phone"], ["Company"], ["Status", "chip"], ["Entity", "chip"]],
  },
  inventory: {
    label: "Inventory",
    cols: [["Title"], ["SKU"], ["Quantity", "number"], ["Location", "place"], ["Status", "chip"], ["Entity", "chip"]],
  },
  "content-calendar": {
    label: "Content calendar",
    cols: [["Title"], ["Status", "chip"], ["Channel", "chip"], ["Publish date", "date"], ["Owner", "person"], ["Entity", "chip"]],
  },
};

/**
 * The columns and views a database tab starts with. Status drives
 * the Board and Chart views, Due drives Calendar, Place drives Map,
 * and Entity scopes every row to the tab's entity.
 */
export const TAB_DATABASE_COLS: [string, string?][] = [
  ["Title"],
  ["Status", "chip"],
  ["Due", "date"],
  ["Place", "place"],
  ["Entity", "chip"],
];

export const TAB_DATABASE_VIEWS = [
  { id: "v-table", name: "Table", type: "table", groupBy: null, dateBy: null, addressBy: null, settings: null },
  { id: "v-board", name: "Board", type: "board", groupBy: "c1", dateBy: null, addressBy: null, settings: null },
  { id: "v-cal", name: "Calendar", type: "calendar", groupBy: null, dateBy: "c2", addressBy: null, settings: null },
  { id: "v-map", name: "Map", type: "map", groupBy: null, dateBy: null, addressBy: "c3", settings: null },
  {
    id: "v-chart",
    name: "Chart",
    type: "chart",
    groupBy: null,
    dateBy: null,
    addressBy: null,
    settings: { chart: { chartType: "vbar", xCol: "c1", measure: "count", sort: "x-asc" } },
  },
] as const;

/**
 * Views for a tab database, bound to that database's own columns.
 * Templates put their date and place columns at different indexes
 * than the blank database, so copying the blank bindings left the
 * Task tracker and Content calendar calendars reading the Owner
 * and Channel columns. Column ids are c0, c1, c2 in column order.
 */
export function tabDatabaseViews(cols: [string, string?][]) {
  const colId = (pred: (label: string, type: string) => boolean) => {
    const i = cols.findIndex((c) => pred(c[0], c[1] || ""));
    return i === -1 ? null : "c" + i;
  };
  const status = colId((label, type) => type === "chip" && /^status$/i.test(label)) || colId((_l, type) => type === "chip");
  const date = colId((_l, type) => type === "date");
  const place = colId((_l, type) => type === "place");
  return [
    { id: "v-table", name: "Table", type: "table", groupBy: null, dateBy: null, addressBy: null, settings: null },
    { id: "v-board", name: "Board", type: "board", groupBy: status, dateBy: null, addressBy: null, settings: null },
    { id: "v-cal", name: "Calendar", type: "calendar", groupBy: null, dateBy: date, addressBy: null, settings: null },
    { id: "v-map", name: "Map", type: "map", groupBy: null, dateBy: null, addressBy: place, settings: null },
    {
      id: "v-chart",
      name: "Chart",
      type: "chart",
      groupBy: null,
      dateBy: null,
      addressBy: null,
      settings: status ? { chart: { chartType: "vbar", xCol: status, measure: "count", sort: "x-asc" } } : null,
    },
  ];
}

async function createTabDatabase(
  db: ActusDb,
  parentKey: string,
  label: string,
  cols: [string, string?][]
): Promise<string> {
  const namespace =
    parentKey && (BUILTIN_PARENTS as readonly string[]).includes(parentKey) && parentKey !== "library"
      ? parentKey
      : "custom";
  let subKey = slugifyTabLabel(label) || "tab";
  let key = namespace + ":" + subKey;
  let n = 2;
  while (await db.prepare("SELECT key FROM seed_dbs WHERE key = ?").get(key)) {
    subKey = (slugifyTabLabel(label) || "tab") + "-" + n;
    key = namespace + ":" + subKey;
    n += 1;
  }
  await db
    .prepare("INSERT INTO seed_dbs (key, module, sub_key, cols) VALUES (?, ?, ?, ?)")
    .run(key, namespace, subKey, JSON.stringify(cols));
  const insertView = await db.prepare(
    "INSERT INTO views (db_key, view_id, name, type, group_by, date_by, address_by, settings, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  );
  const views = tabDatabaseViews(cols);
  for (let i = 0; i < views.length; i++) {
    const v = views[i];
    await insertView.run(key, v.id, v.name, v.type, v.groupBy, v.dateBy, v.addressBy,
      v.settings ? JSON.stringify(v.settings) : null, i);
  }
  await db
    .prepare("INSERT INTO active_views (db_key, view_id) VALUES (?, 'v-table') ON CONFLICT(db_key) DO UPDATE SET view_id = excluded.view_id")
    .run(key);
  await db.prepare("DELETE FROM meta WHERE key = ?").run("deleted-db:" + key);
  return key;
}

let tabCounter = 0;
function newTabId(): string {
  tabCounter += 1;
  return "tab-" + Date.now().toString(36) + tabCounter.toString(36) + Math.floor(Math.random() * 1296).toString(36);
}

/**
 * Create one custom tab. A database tab also creates its database in
 * the same transaction. A link or report tab must name its target.
 * The parent must be the rail (empty), a built-in module, or a
 * custom tab in the same entity.
 */
export async function createWorkspaceTab(db: ActusDb, input: CreateTabInput): Promise<WorkspaceTab> {
  const entity = input.entity.trim();
  if (!entity) throw new Error("Pick an entity first.");
  if (!isWorkspaceTabKind(input.kind)) throw new Error("Pick a tab kind first.");
  const label = cleanLabel(input.label);
  const icon = cleanIcon(input.icon);
  const parentKey = (input.parentKey || "").trim();
  let target = (input.target || "").trim();
  if (input.kind === "link" && !/^[a-z0-9-]+:[a-z0-9-]+$/.test(target)) {
    throw new Error("Pick the database or page this tab links to.");
  }
  if (input.kind === "report" && !/^(dashboard|chart):.+$/.test(target)) {
    throw new Error("Pick the dashboard or chart this tab shows.");
  }
  if (parentKey && !(BUILTIN_PARENTS as readonly string[]).includes(parentKey)) {
    const parent = (await db
      .prepare("SELECT id FROM workspace_tabs WHERE id = ? AND entity = ?")
      .get(parentKey, entity)) as { id: string } | undefined;
    if (!parent) throw new Error("That parent tab does not exist in this entity.");
  }
  const config = cleanConfig(input.kind, input.config || {});
  const id = newTabId();

  let position = 0;
  await withDbTransaction(db, async (tx) => {
    const db = tx;
    if (input.kind === "database") {
        target = await createTabDatabase(db, parentKey, label, TAB_DATABASE_COLS);
      }
    const maxPos = (await db
      .prepare("SELECT COALESCE(MAX(position), -1) AS m FROM workspace_tabs WHERE entity = ? AND parent_key = ?")
      .get(entity, parentKey)) as { m: number };
    /* Rail tabs sort after the built-in modules unless moved. The
       client maps a small legacy position to the bottom zone, and
       an interleaved position can sit near the top, so a fresh rail
       tab starts past the bottom zone floor instead of max + 1. */
    const rawPosition = Number(maxPos.m) + 1;
    position = parentKey === "" ? Math.max(900000, rawPosition) : rawPosition;
    await db
      .prepare(
        "INSERT INTO workspace_tabs (id, entity, parent_key, kind, label, icon, target, config, position, visible, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)"
      )
      .run(id, entity, parentKey, input.kind, label, icon, target, JSON.stringify(config), position, input.actor);
  });
  try {
    await logAuditEvent(db, {
        dbKey: "users:entities",
        dbLabel: "Entities",
        rowId: id,
        title: "Tab added",
        detail: `Added the ${input.kind} tab "${label}" in ${entity}.`,
        actor: input.actor,
        entity,
        before: "",
        after: label,
      });
    } catch {
      // Audit is best-effort.
    }
  return { id, entity, parentKey, kind: input.kind, label, icon, target, config, position, visible: true };
}

/**
 * Restore a kept database as a tab (Batch E). Deleting a tab keeps
 * its database; repair keeps it too. This is the way back: an
 * explicit click in All databases creates a database tab pointing
 * at the existing records. Nothing is copied and nothing is
 * deleted. If a tab in this entity already points at the database,
 * that tab is returned instead of making a second door.
 */
export async function restoreKeptDatabaseTab(
  db: ActusDb,
  entity: string,
  dbKey: string,
  label: string,
  actor: string
): Promise<WorkspaceTab> {
  const key = dbKey.trim();
  if (!/^[a-z0-9-]+:[a-z0-9-]+$/.test(key)) throw new Error("That database is not recognized.");
  const existing = (await db
    .prepare("SELECT id, entity, parent_key, kind, label, icon, target, config, position, visible, created_by, updated_at FROM workspace_tabs WHERE entity = ? AND target = ? ORDER BY position LIMIT 1")
    .get(entity, key)) as TabRecord | undefined;
  if (existing) return rowToTab(existing);
  const found = (await db
    .prepare("SELECT key FROM seed_dbs WHERE key = ?")
    .get(key)) as { key: string } | undefined;
  if (!found) throw new Error("That database no longer exists.");
  const clean = cleanLabel(label || key.split(":")[1].replace(/-/g, " "));
  const id = newTabId();
  const maxPos = (await db
    .prepare("SELECT COALESCE(MAX(position), -1) AS m FROM workspace_tabs WHERE entity = ? AND parent_key = ''")
    .get(entity)) as { m: number };
  const position = Math.max(900000, Number(maxPos.m) + 1);
  await db
    .prepare(
      "INSERT INTO workspace_tabs (id, entity, parent_key, kind, label, icon, target, config, position, visible, created_by) VALUES (?, ?, '', 'database', ?, 'table', ?, '{}', ?, 1, ?)"
    )
    .run(id, entity, clean, key, position, actor);
  await db.prepare("DELETE FROM meta WHERE key = ?").run("deleted-db:" + key);
  try {
    await logAuditEvent(db, {
      dbKey: "users:entities",
      dbLabel: "Entities",
      rowId: id,
      title: "Kept database restored as tab",
      detail: `Restored the kept database "${clean}" (${key}) as a tab in ${entity}. Its records were kept the whole time.`,
      actor,
      entity,
      before: "",
      after: clean,
    });
  } catch {
    // Audit is best-effort.
  }
  return { id, entity, parentKey: "", kind: "database", label: clean, icon: "table", target: key, config: {}, position, visible: true };
}

export type UpdateTabInput = {
  label?: string;
  icon?: string;
  visible?: boolean;
  position?: number;
  config?: Record<string, unknown>;
  parentKey?: string;
};

/** Rename, re-icon, hide, show, or save page blocks on one tab. */
export async function updateWorkspaceTab(
  db: ActusDb,
  entity: string,
  id: string,
  patch: UpdateTabInput,
  actor: string
): Promise<WorkspaceTab> {
  const row = (await db
    .prepare(
      "SELECT id, entity, parent_key, kind, label, icon, target, config, position, visible, created_by, updated_at FROM workspace_tabs WHERE id = ? AND entity = ?"
    )
    .get(id, entity)) as TabRecord | undefined;
  if (!row) throw new Error("That tab does not exist in this entity.");
  const tab = rowToTab(row);
  if (tabIsLocked(tab)) {
    const unlocking = patch.config !== undefined && patch.config.locked === false &&
      patch.label === undefined && patch.icon === undefined && patch.visible === undefined && patch.position === undefined && patch.parentKey === undefined;
    if (!unlocking) throw new Error(LOCKED_MSG);
  }
  if (patch.label !== undefined) tab.label = cleanLabel(patch.label);
  if (patch.icon !== undefined) tab.icon = cleanIcon(patch.icon);
  if (patch.visible !== undefined) tab.visible = patch.visible === true;
  if (patch.position !== undefined && Number.isFinite(patch.position)) {
    tab.position = Math.max(-1000000, Math.min(1000000, Math.round(patch.position)));
  }
  if (patch.parentKey !== undefined) {
    const parentKey = patch.parentKey.trim();
    if (parentKey === id) throw new Error("A tab cannot move under itself.");
    if (parentKey && !(BUILTIN_PARENTS as readonly string[]).includes(parentKey)) {
      const parent = (await db
        .prepare("SELECT id, parent_key FROM workspace_tabs WHERE id = ? AND entity = ?")
        .get(parentKey, entity)) as { id: string; parent_key: string } | undefined;
      if (!parent) throw new Error("That destination tab does not exist in this entity.");
      // Walk ancestors so a tab cannot move under its own descendant.
      let cursor = parent.parent_key || "";
      const seen = new Set<string>();
      while (cursor && !seen.has(cursor)) {
        if (cursor === id) throw new Error("A tab cannot move under its own sub-tab.");
        seen.add(cursor);
        const up = (await db
          .prepare("SELECT parent_key FROM workspace_tabs WHERE id = ? AND entity = ?")
          .get(cursor, entity)) as { parent_key: string } | undefined;
        cursor = up?.parent_key || "";
      }
    }
    tab.parentKey = parentKey;
    const max = (await db
      .prepare("SELECT COALESCE(MAX(position), -1) AS m FROM workspace_tabs WHERE entity = ? AND parent_key = ?")
      .get(entity, parentKey)) as { m: number };
    tab.position = parentKey === "" ? Math.max(900000, Number(max.m) + 1) : Number(max.m) + 1;
  }
  if (patch.config !== undefined) {
    tab.config = cleanConfig(tab.kind, { ...tab.config, ...patch.config });
  }
  await db
    .prepare("UPDATE workspace_tabs SET label = ?, icon = ?, visible = ?, config = ?, position = ?, parent_key = ?, updated_at = now() WHERE id = ? AND entity = ?")
    .run(tab.label, tab.icon, tab.visible ? 1 : 0, JSON.stringify(tab.config), tab.position, tab.parentKey, id, entity);
  try {
    await logAuditEvent(db, {
      dbKey: "users:entities",
      dbLabel: "Entities",
      rowId: id,
      title: "Tab changed",
      detail: `Changed the tab "${tab.label}" in ${entity}.`,
      actor,
      entity,
      before: row.label,
      after: tab.label,
    });
  } catch {
    // Audit is best-effort.
  }
  return tab;
}

/**
 * Save a new order for the tabs under one parent. Ids that are not
 * tabs of this entity and parent are ignored, so a stale client can
 * never move another entity's tabs.
 */
export async function reorderWorkspaceTabs(
  db: ActusDb,
  entity: string,
  parentKey: string,
  ids: string[],
  actor: string
): Promise<WorkspaceTab[]> {
  await withDbTransaction(db, async (tx) => {
    for (let i = 0; i < ids.length; i++) {
      await tx
        .prepare("UPDATE workspace_tabs SET position = ?, updated_at = now() WHERE id = ? AND entity = ? AND parent_key = ?")
        .run(i, ids[i], entity, parentKey);
    }
  });
  try {
    await logAuditEvent(db, {
      dbKey: "users:entities",
      dbLabel: "Entities",
      rowId: parentKey || "rail",
      title: "Tabs reordered",
      detail: `Reordered tabs in ${entity}.`,
      actor,
      entity,
      before: "",
      after: ids.join(","),
    });
  } catch {
    // Audit is best-effort.
  }
  return (await listWorkspaceTabs(db)).filter((t) => t.entity === entity);
}


/**
 * Duplicate a tab setup without its records, Notion-style. A page
 * copies its blocks, a database tab gets a fresh empty database with
 * the same columns, a link or report points at the same target.
 * Sub-tabs duplicate under the copy, setup only, no records.
 */
export async function duplicateWorkspaceTab(
  db: ActusDb,
  entity: string,
  id: string,
  actor: string
): Promise<{ tab: WorkspaceTab; tabs: WorkspaceTab[] }> {
  const created: WorkspaceTab[] = [];
  async function copyOne(sourceId: string, parentKey: string, isRoot: boolean): Promise<WorkspaceTab> {
    const row = (await db
      .prepare("SELECT id, entity, parent_key, kind, label, icon, target, config, position, visible, created_by, updated_at FROM workspace_tabs WHERE id = ? AND entity = ?")
      .get(sourceId, entity)) as TabRecord | undefined;
    if (!row) throw new Error("That tab does not exist in this entity.");
    const src = rowToTab(row);
    const label = cleanLabel(isRoot ? src.label + " copy" : src.label);
    let target = src.target;
    let tab: WorkspaceTab | null = null;
    await withDbTransaction(db, async (tx) => {
      const db = tx;
      /* A database tab, and a link tab pointing at a custom
         database, both duplicate into a fresh empty database with
         the same columns. Sharing the original target would let
         delete-data on the copy destroy the original records. */
      const linkToCustomDb = src.kind === "link" && src.target.startsWith("custom:");
      if (src.kind === "database" || linkToCustomDb) {
        let cols: [string, string?][] = TAB_DATABASE_COLS;
        if (src.target) {
          const sd = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(src.target)) as { cols: string } | undefined;
          if (sd) { try { cols = JSON.parse(sd.cols) as [string, string?][]; } catch { /* default cols */ } }
        }
        target = await createTabDatabase(db, parentKey, label, cols);
      }
      const copyKind = linkToCustomDb ? "database" : src.kind;
      const newId = newTabId();
      const maxPos = (await db
        .prepare("SELECT COALESCE(MAX(position), -1) AS m FROM workspace_tabs WHERE entity = ? AND parent_key = ?")
        .get(entity, parentKey)) as { m: number };
      const rawPosition = Number(maxPos.m) + 1;
      const position = parentKey === "" ? Math.max(900000, rawPosition) : rawPosition;
      const config = cleanConfig(copyKind, src.config);
      // Audit Dec 14: duplicating a locked tab keeps the lock on the copy.
      await db
        .prepare("INSERT INTO workspace_tabs (id, entity, parent_key, kind, label, icon, target, config, position, visible, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)")
        .run(newId, entity, parentKey, copyKind, label, src.icon, copyKind === "page" ? "" : target, JSON.stringify(config), position, actor);
      tab = { id: newId, entity, parentKey, kind: copyKind, label, icon: src.icon, target: copyKind === "page" ? "" : target, config, position, visible: true };
    });
    const made = tab as unknown as WorkspaceTab;
    created.push(made);
    const children = (await db
      .prepare("SELECT id FROM workspace_tabs WHERE parent_key = ? AND entity = ? ORDER BY position")
      .all(sourceId, entity)) as { id: string }[];
    for (const child of children) await copyOne(child.id, made.id, false);
    return made;
  }
  const rootRow = (await db
    .prepare("SELECT parent_key FROM workspace_tabs WHERE id = ? AND entity = ?")
    .get(id, entity)) as { parent_key: string } | undefined;
  if (!rootRow) throw new Error("That tab does not exist in this entity.");
  const tab = await copyOne(id, rootRow.parent_key || "", true);
  try {
    await logAuditEvent(db, {
      dbKey: "users:entities", dbLabel: "Entities", rowId: tab.id,
      title: "Tab duplicated",
      detail: `Duplicated the tab "${tab.label}" in ${entity}, setup only, no records.`,
      actor, entity, before: "", after: tab.label,
    });
  } catch { /* audit best-effort */ }
  return { tab, tabs: created };
}

/**
 * Delete one custom tab and any sub-tabs under it. Data is kept by
 * default, exactly as before. When the caller chooses deleteData,
 * the database behind this tab and behind every database sub-tab
 * under it is deleted first, records, views, chart views, and
 * saved charts included, through the shared database delete path.
 * Only then do the tab rows go, so a failed data delete never
 * leaves a database behind with its tab already gone.
 */
export async function deleteWorkspaceTab(
  db: ActusDb,
  entity: string,
  id: string,
  actor: string,
  options: { deleteData?: boolean } = {}
): Promise<{
  deleted: WorkspaceTab;
  childIds: string[];
  childTabs: WorkspaceTab[];
  dataDeleted: boolean;
  deletedTargets: string[];
}> {
  // One transaction on a checked-out client for the whole delete:
  // the tab rows, any database data the caller chose to delete, and
  // the gone-check inside commit or roll back together, so Move to
  // Trash confirming can never report success while the tab stays.
  const out = await withDbTransaction(db, (tx) => deleteWorkspaceTabInTx(tx, entity, id, actor, options));
  try {
    await logAuditEvent(db, {
      dbKey: "users:entities",
      dbLabel: "Entities",
      rowId: id,
      title: "Tab deleted",
      detail:
        out.deletedTargets.length > 0
          ? `Deleted the tab "${out.deleted.label}" in ${entity} and its database data.`
          : `Deleted the tab "${out.deleted.label}" in ${entity}. Its data was kept.`,
      actor,
      entity,
      before: out.deleted.label,
      after: "",
    });
  } catch {
    // Audit is best-effort, and it runs after the commit on purpose:
    // a caught database error inside the transaction would poison it
    // and turn the commit into a silent rollback.
  }
  return out;
}

async function deleteWorkspaceTabInTx(
  db: ActusDb,
  entity: string,
  id: string,
  actor: string,
  options: { deleteData?: boolean } = {}
): Promise<{
  deleted: WorkspaceTab;
  childIds: string[];
  childTabs: WorkspaceTab[];
  dataDeleted: boolean;
  deletedTargets: string[];
}> {
  void actor;
  // Legacy tabs can carry the legal name instead of the entity tag;
  // resolve by id first, then prove the row belongs to the requested
  // business by tag or legal name, and delete under the row's own
  // stored entity value so Move to Trash actually removes it.
  let row = (await db
    .prepare(
      "SELECT id, entity, parent_key, kind, label, icon, target, config, position, visible, created_by, updated_at FROM workspace_tabs WHERE id = ? AND entity = ?"
    )
    .get(id, entity)) as TabRecord | undefined;
  if (!row) {
    row = (await db
      .prepare(
        "SELECT id, entity, parent_key, kind, label, icon, target, config, position, visible, created_by, updated_at FROM workspace_tabs WHERE id = ?"
      )
      .get(id)) as TabRecord | undefined;
  }
  if (!row) throw new Error("That tab does not exist in this entity.");
  if (row.entity !== entity) {
    const entities = (await db
      .prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:entities'")
      .all()) as { cells: string }[];
    const belongs = entities.some((r) => {
      try {
        const cells = JSON.parse(r.cells) as unknown[];
        return String(cells[1] ?? "") === entity && String(cells[2] ?? "") === row.entity;
      } catch { return false; }
    });
    if (!belongs) throw new Error("That tab does not exist in this entity.");
    entity = row.entity;
  }
  const tab = rowToTab(row);
  if (tabIsLocked(tab)) throw new Error(LOCKED_MSG);
  /* Sub-tabs can hold sub-tabs. Collect every descendant first so
     deleting a tab never leaves an orphan behind, and so the
     delete-data choice covers database sub-tabs too. */
  const descendants: WorkspaceTab[] = [];
  const queue = [id];
  while (queue.length) {
    const parent = queue.shift() as string;
    const children = (await db
      .prepare(
        "SELECT id, entity, parent_key, kind, label, icon, target, config, position, visible, created_by, updated_at FROM workspace_tabs WHERE parent_key = ? AND entity = ?"
      )
      .all(parent, entity)) as TabRecord[];
    for (const child of children) {
      descendants.push(rowToTab(child));
      queue.push(child.id);
    }
  }
  if (descendants.some((t) => tabIsLocked(t))) throw new Error(LOCKED_MSG);
  const childIds = descendants.map((t) => t.id);
  const deletedTargets: string[] = [];
  if (options.deleteData === true) {
    for (const t of [tab, ...descendants]) {
      if (t.kind === "database" && t.target && !deletedTargets.includes(t.target)) {
        deletedTargets.push(t.target);
      }
    }
    for (const target of deletedTargets) {
      if (isCoreCrmDbKey(target)) {
        throw new Error("The core CRM databases cannot be deleted.");
      }
    }
    /* A target another tab still points at is shared, never
       exclusive to this delete. Legacy duplicates made before
       fresh-database duplication share the original target;
       deleting the copy must not destroy the original. */
    const deletingIds = new Set([id, ...childIds]);
    for (let i = deletedTargets.length - 1; i >= 0; i--) {
      const refs = (await db
        .prepare("SELECT id FROM workspace_tabs WHERE target = ? AND kind IN ('database', 'link')")
        .all(deletedTargets[i])) as { id: string }[];
      if (refs.some((r) => !deletingIds.has(r.id))) deletedTargets.splice(i, 1);
    }
    for (const target of deletedTargets) {
      const exists = await db.prepare("SELECT key FROM seed_dbs WHERE key = ?").get(target);
      if (exists) await deleteDatabase(db, target);
    }
  }
  for (const childId of childIds) {
    await db.prepare("DELETE FROM workspace_tabs WHERE id = ? AND entity = ?").run(childId, entity);
  }
  // Delete-data cleanup in deleteDatabase already removes tabs
  // pointing at the deleted database, including this one, so the
  // row count here can be zero. The gone-check below is the proof.
  await db.prepare("DELETE FROM workspace_tabs WHERE id = ? AND entity = ?").run(id, entity);
  const stillThere = await db
    .prepare("SELECT id FROM workspace_tabs WHERE id = ? AND entity = ?")
    .get(id, entity);
  const orphanChildren = (await db
    .prepare("SELECT id FROM workspace_tabs WHERE parent_key = ? AND entity = ?")
    .all(id, entity)) as { id: string }[];
  if (stillThere || orphanChildren.length) {
    throw new Error("That tab could not be deleted. It is still in " + entity + ".");
  }
  return {
    deleted: tab,
    childIds,
    childTabs: descendants,
    dataDeleted: deletedTargets.length > 0,
    deletedTargets,
  };
}

export type ConfigureTabInput = {
  kind: WorkspaceTabKind;
  label?: string;
  icon?: string;
  target?: string;
  template?: string;
  config?: Record<string, unknown>;
};

/**
 * Configure a tab in place from its inline setup panel. Adding a
 * tab creates an untitled page tab immediately; choosing Empty
 * database, a template, a report, or an existing source here turns
 * that same tab into the chosen kind. Setup flag clears on any
 * choice, and abandoning setup leaves a usable page tab.
 */
export async function configureWorkspaceTab(
  db: ActusDb,
  entity: string,
  id: string,
  input: ConfigureTabInput,
  actor: string
): Promise<WorkspaceTab> {
  const row = (await db
    .prepare(
      "SELECT id, entity, parent_key, kind, label, icon, target, config, position, visible, created_by, updated_at FROM workspace_tabs WHERE id = ? AND entity = ?"
    )
    .get(id, entity)) as TabRecord | undefined;
  if (!row) throw new Error("That tab does not exist in this entity.");
  if (!isWorkspaceTabKind(input.kind)) throw new Error("Pick what this tab shows first.");
  const tab = rowToTab(row);
  if (tabIsLocked(tab)) throw new Error(LOCKED_MSG);
  if (input.label !== undefined && input.label.trim()) tab.label = cleanLabel(input.label);
  if (input.icon !== undefined) tab.icon = cleanIcon(input.icon);
  let target = (input.target || "").trim();
  if (input.kind === "link" && !/^[a-z0-9-]+:[a-z0-9-]+$/.test(target)) {
    throw new Error("Pick the database or page this tab links to.");
  }
  if (input.kind === "report" && !/^(dashboard|chart):.+$/.test(target)) {
    throw new Error("Pick the dashboard or chart this tab shows.");
  }
  const template = input.template ? TAB_TEMPLATES[input.template] : undefined;
  if (input.template && !template) throw new Error("That template does not exist.");
  await withDbTransaction(db, async (tx) => {
    const db = tx;
    if (input.kind === "database") {
      target = await createTabDatabase(db, tab.parentKey, tab.label, template ? template.cols : TAB_DATABASE_COLS);
    }
    tab.kind = input.kind;
    tab.target = input.kind === "page" ? "" : target;
    tab.config = cleanConfig(input.kind, input.config || (input.kind === "page" ? tab.config : {}));
    if (input.kind === "page") delete tab.config.setup;
    await db
      .prepare(
        "UPDATE workspace_tabs SET kind = ?, label = ?, icon = ?, target = ?, config = ?, updated_at = now() WHERE id = ? AND entity = ?"
      )
      .run(tab.kind, tab.label, tab.icon, tab.target, JSON.stringify(tab.config), id, entity);
  });
  try {
    await logAuditEvent(db, {
      dbKey: "users:entities", dbLabel: "Entities", rowId: id,
      title: "Tab configured",
      detail: `Set the tab "${tab.label}" in ${entity} to ${tab.kind}${template ? " from the " + template.label + " template" : ""}.`,
      actor, entity, before: row.kind, after: tab.kind,
    });
  } catch { /* audit best-effort */ }
  return tab;
}

// A-plan 21 guards (Dec 20, 2026): revision checks, undo, and
// personal-over-business precedence for tabs and views.

/** A tab edit carries the revision it was based on. A race loses
 * cleanly with the current revision named, never a silent overwrite. */
export function tabRevisionGuard(input: { expectedRevision: number; currentRevision: number }) {
  const ok = Number.isSafeInteger(input.expectedRevision) && input.expectedRevision === input.currentRevision;
  return ok
    ? { ok: true, nextRevision: input.currentRevision + 1 }
    : { ok: false, reason: "This tab changed since you opened it. Reload to see the current version.", currentRevision: input.currentRevision };
}

export type TabSnapshot = { tabId: string; revision: number; label: string; hidden: boolean; position: number; parentId: string };
/** Undo restores the prior snapshot as a new revision, so history
 * stays append-only and a second undo cannot resurrect stale state
 * over a newer edit without a revision check. */
export function planTabUndo(input: { history: TabSnapshot[]; currentRevision: number }) {
  const prior = [...input.history].sort((a, b) => b.revision - a.revision).find((s) => s.revision < input.currentRevision);
  if (!prior) return { ok: false, reason: "Nothing to undo." };
  return { ok: true, restore: prior, nextRevision: input.currentRevision + 1 };
}

/** Personal overrides win for that person only; business defaults
 * stay intact for everyone else. */
export function resolveTabVisibility(input: {
  businessHidden: boolean;
  personalHidden?: boolean | null;
  businessLabel: string;
  personalLabel?: string | null;
}) {
  return {
    hidden: input.personalHidden ?? input.businessHidden,
    label: input.personalLabel?.trim() ? input.personalLabel.trim() : input.businessLabel,
    personalOverride: input.personalHidden != null || !!input.personalLabel?.trim(),
    businessDefaultIntact: true,
  };
}

/** Duplicate and restore keep stable identity rules: a copy gets a
 * new id, a restore keeps the original id and its records. */
export function tabCopyDecision(input: { sourceId: string; mode: "duplicate" | "restore"; trashed: boolean }) {
  if (input.mode === "restore" && !input.trashed) return { ok: false, reason: "Only a trashed tab can be restored." };
  return {
    ok: true,
    keepId: input.mode === "restore",
    keepRecords: true,
    sourceId: input.sourceId,
  };
}
