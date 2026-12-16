// Portable industry templates (Batch D, Dec 14, 2026, IDs 3 and 10).
//
// A template is the setup of one business with none of its records:
// modules and sidebar tabs, database schemas with fields and views,
// process maps and SOPs, automation rules and AI skills, roles and
// permissions, dashboards, and constraint stage mappings. It is one
// JSON file (kind "actus-template", version 1) that exports from one
// business and installs into another, in this install or a fresh one.
//
// Zero customer rows, zero credentials, by construction:
//   - Export reads setup tables only. CRM records, seed rows, journal
//     lines, bank feed, messages, runs, and proposals are never read.
//     The only seed rows carried are allowlisted setup rows:
//     automation rules, SOP guides, roles, and role tab permissions,
//     with run counters, view counts, and member counts reset.
//   - Credential tables (ai_api_keys, social, SimpleFIN, Plaid,
//     payroll originator) are never read. AI settings carry the
//     approval mode only; key ids and the MCP switch stay behind.
//   - People stay behind: column access and page visibility carry
//     roles only, dashboard owners are blanked, and a scrub pass
//     drops credential-shaped keys, email addresses, and record
//     relation markers from everything else (map graphs, page
//     blocks, chart definitions, skill text).
//   - Import refuses a file that carries a credential-shaped key
//     anywhere, or setup rows for a database outside the allowlist,
//     so a hand-edited template cannot smuggle records in.
//
// Install twice, no duplicates: every installed row gets a
// deterministic id from the template id, the target business, and
// the source id, and every write is insert-or-ignore, an upsert of
// the same value, or a union merge. Schemas, views, fields, and
// roles that already exist are kept as they are. A second install
// of the same template into the same business changes nothing and
// reports everything as already present. template_installs
// (migration 0023) records each install per business.
//
// Business names stay user-facing: callers pass the entity tag the
// session may access, and the API layer resolves and returns the
// business name beside it. Entity tags inside the file are replaced
// with the target business on install; the source business name is
// scrubbed out on export.

import { createHash } from "node:crypto";
import type { ActusDb } from "./db";
import { logAuditEvent } from "./audit";
import { normalizeEntityTag } from "./company-access";
import { ensureProcessDesignArchive } from "./process-tree";
import { STARTER_MODULES, type WorkspaceMode } from "./workspace-tabs";
import { SECRET_DB_KEYS, containsSecretValue, redactSecretText } from "./integration-secrets";

export const TEMPLATE_KIND = "actus-template";
export const TEMPLATE_VERSION = 1;

/** Seed databases whose rows are setup, not customer records. */
export const SETUP_ROW_DBS = [
  "workflows:automations",
  "workflows:sop-library-and-knowledge-base",
  "users:roles-and-permissions",
  "users:role-tab-permissions",
] as const;

// Credential-shaped keys. "token" only as a credential word, so AI
// token-cost fields (aiInputTokens, aiOutputTokens) still travel.
const CREDENTIAL_KEY =
  /pass(word|phrase)?|secret|(^|[_-])token($|[_-])|access[_-]?token|auth[_-]?token|refresh[_-]?token|session[_-]?token|api[_-]?key|credential|encrypted|private[_-]?key|routing[_-]?number|account[_-]?number|tax[_-]?id|\bssn\b|signer|access[_-]?url/i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const RELATION_MARKER = /^@(co|ct|dl|sb):/;

export type TemplateCounts = Record<string, number>;

export type PortableTemplate = {
  kind: typeof TEMPLATE_KIND;
  version: number;
  id: string;
  name: string;
  description: string;
  industry: string;
  exportedAt: string;
  sidebar: {
    mode: WorkspaceMode | null;
    modules: string[];
    tabs: Record<string, unknown>[];
  };
  schemas: {
    databases: Record<string, unknown>[];
    userDbs: Record<string, unknown>[];
    customCols: Record<string, unknown>[];
    labels: Record<string, unknown>[];
    hiddenCols: Record<string, unknown>[];
    columnOrders: Record<string, unknown>[];
    views: Record<string, unknown>[];
    activeViews: Record<string, unknown>[];
  };
  maps: Record<string, unknown>[];
  setupRows: { dbKey: string; id: string; cells: unknown[] }[];
  automationsNote?: string;
  skills: Record<string, unknown>[];
  skillVersions: Record<string, unknown>[];
  taskLinks: Record<string, unknown>[];
  aiSettings: { approvalMode: string } | null;
  roles: {
    columnAccess: Record<string, unknown>[];
    pageVisibility: Record<string, unknown>[];
  };
  dashboards: {
    savedSearches: Record<string, unknown>[];
    layouts: Record<string, unknown>[];
  };
  constraintMappings: Record<string, unknown>[];
  // V01: website post types and configurable widget bindings travel
  // as structure only. A binding names a source database and the
  // fields and operations it may use; the business, records, and
  // any widget install are chosen at install time, never carried.
  websitePostTypes?: Record<string, unknown>[];
  widgetBindings?: Record<string, unknown>[];
};

/** Public post types may only point at content databases. Keep in
 *  sync with PUBLIC_POST_TYPE_DB_KEYS in website/post-types.ts. */
export const TEMPLATE_PUBLIC_POST_TYPE_DB_KEYS = new Set([
  "website:pages", "website:posts", "website:testimonials", "website:faqs",
  "website:offers", "website:case-studies", "website:portfolio",
  "website:locations", "website:store-products", "website:categories",
  "website:tags", "hr:job-postings", "crm:referrals-and-reviews",
]);
export const WIDGET_BINDING_OPERATIONS = ["read", "create-task", "request-approval", "start-workflow", "notify"] as const;

function hashId(parts: string[]): string {
  return createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 16);
}

/** Deterministic installed id for one template item in one business. */
export function templateItemId(templateId: string, entity: string, kind: string, sourceId: string): string {
  return `tpl-${hashId([templateId, entity, kind, sourceId])}`;
}

/** Deterministic id for install-wide setup (roles), shared by businesses. */
export function templateGlobalId(templateId: string, kind: string, sourceId: string): string {
  return `tpl-${hashId([templateId, "global", kind, sourceId])}`;
}

export function templateContentHash(template: PortableTemplate): string {
  const { exportedAt: _ignored, ...rest } = template;
  return createHash("sha256").update(JSON.stringify(rest)).digest("hex");
}

/**
 * Deep scrub for export: drop credential-shaped keys, blank record
 * relation markers, and remove email addresses and the source
 * business name from text. Setup text (SOPs, skills, page blocks)
 * otherwise travels as written.
 */
export function scrubTemplateValue(value: unknown, sourceBusinessName = ""): unknown {
  if (typeof value === "string") {
    if (RELATION_MARKER.test(value)) return "";
    let out = redactSecretText(value).replace(EMAIL, "[email removed]");
    if (sourceBusinessName && out.includes(sourceBusinessName)) {
      out = out.split(sourceBusinessName).join("[business]");
    }
    return out;
  }
  if (Array.isArray(value)) return value.map((v) => scrubTemplateValue(v, sourceBusinessName));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (CREDENTIAL_KEY.test(k)) continue;
      out[k] = scrubTemplateValue(v, sourceBusinessName);
    }
    return out;
  }
  return value;
}

function scrubbed<T>(value: T, sourceBusinessName = ""): T {
  return scrubTemplateValue(value, sourceBusinessName) as T;
}

/** First credential-shaped key path in a value, or null. Import gate. */
export function findCredentialKey(value: unknown, path = ""): string | null {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findCredentialKey(value[i], `${path}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (CREDENTIAL_KEY.test(k)) return path ? `${path}.${k}` : k;
      const hit = findCredentialKey(v, path ? `${path}.${k}` : k);
      if (hit) return hit;
    }
  }
  return null;
}

/** First secret-shaped value path in a template, or null. Import gate:
 *  a hand-edited file carrying a live key in any text field is refused,
 *  not just one carrying a credential-shaped key name. */
export function findSecretValue(value: unknown, path = ""): string | null {
  if (typeof value === "string") return containsSecretValue(value) ? path || "value" : null;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findSecretValue(value[i], `${path}[${i}]`);
      if (hit) return hit;
    }
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const hit = findSecretValue(v, path ? `${path}.${k}` : k);
      if (hit) return hit;
    }
  }
  return null;
}

/** A personal tab belongs to one user, not the business: user-scope
 *  widget tabs and any tab carrying an owner identity. */
export function isPersonalTab(tab: Record<string, unknown>): boolean {
  const config = (tab.config && typeof tab.config === "object" ? tab.config : {}) as Record<string, unknown>;
  const widget = (config.widget && typeof config.widget === "object" ? config.widget : {}) as Record<string, unknown>;
  return (
    widget.scope === "user" ||
    config.scope === "user" ||
    typeof widget.ownerEmail === "string" && widget.ownerEmail !== "" ||
    typeof config.ownerEmail === "string" && config.ownerEmail !== ""
  );
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function asArray(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) ? v.filter(isRecord) : [];
}

function text(v: unknown): string {
  return typeof v === "string" ? v : v == null ? "" : String(v);
}

/** Structural validation. Nothing is written until this passes. */
export function validateTemplate(data: unknown): { ok: true; template: PortableTemplate } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!isRecord(data)) return { ok: false, errors: ["Template file is not a JSON object"] };
  if (data.kind !== TEMPLATE_KIND) errors.push(`Not an Actus template (missing kind "${TEMPLATE_KIND}")`);
  if (data.version !== TEMPLATE_VERSION) {
    errors.push(`Unsupported template version ${String(data.version)} (expected ${TEMPLATE_VERSION})`);
  }
  const id = text(data.id).trim();
  if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(id)) errors.push("Template id must be a short slug of letters, numbers, and dashes");
  if (!text(data.name).trim()) errors.push("Template needs a name");
  const credential = findCredentialKey(data);
  if (credential) errors.push(`Template carries a credential-shaped field "${credential}"; templates never carry credentials`);
  const secretValue = findSecretValue(data);
  if (secretValue) errors.push(`Template carries a secret value at "${secretValue}"; templates never carry credentials`);
  const setupRows = Array.isArray(data.setupRows) ? data.setupRows : [];
  for (const row of setupRows) {
    if (!isRecord(row) || !(SETUP_ROW_DBS as readonly string[]).includes(text(row.dbKey))) {
      errors.push(`Setup rows may only come from ${SETUP_ROW_DBS.join(", ")}; customer records never travel in a template`);
      break;
    }
    if (!Array.isArray(row.cells)) errors.push("A setup row is missing its cells");
  }
  const schemas = isRecord(data.schemas) ? data.schemas : {};
  const databases = asArray(schemas.databases);
  if (databases.length > 500) errors.push("Template carries too many databases");
  for (const d of databases) {
    if (!/^[a-z0-9-]+:[a-z0-9-]+$/.test(text(d.key))) errors.push(`Database key "${text(d.key)}" is not a module:database key`);
    if (!Array.isArray(d.cols) || d.cols.length === 0) errors.push(`Database "${text(d.key)}" has no fields`);
  }
  const sidebar = isRecord(data.sidebar) ? data.sidebar : {};
  if (asArray(sidebar.tabs).length > 200) errors.push("Template carries too many sidebar tabs");
  if (asArray(data.maps).length > 100) errors.push("Template carries too many process maps");
  for (const pt of asArray(data.websitePostTypes)) {
    if (!text(pt.label).trim()) errors.push("A website post type needs a label");
    if (!/^[a-z0-9-]+:[a-z0-9-]+$/.test(text(pt.dbKey))) errors.push(`Post type database "${text(pt.dbKey)}" is not a module:database key`);
    if (!/^\/[a-z0-9/:_-]*$/.test(text(pt.slugPattern))) errors.push(`Post type slug pattern "${text(pt.slugPattern)}" is not a site path`);
    if (pt.public !== false && !TEMPLATE_PUBLIC_POST_TYPE_DB_KEYS.has(text(pt.dbKey))) {
      errors.push(`Public post type "${text(pt.label)}" points at ${text(pt.dbKey)}, which is not a publishable content database`);
    }
  }
  for (const wb of asArray(data.widgetBindings)) {
    if (!text(wb.label).trim()) errors.push("A widget binding needs a label");
    if (!/^[a-z0-9-]+:[a-z0-9-]+$/.test(text(wb.sourceDbKey))) errors.push(`Widget binding source "${text(wb.sourceDbKey)}" is not a module:database key`);
    const ops = Array.isArray(wb.operations) ? wb.operations : [];
    for (const op of ops) {
      if (!(WIDGET_BINDING_OPERATIONS as readonly string[]).includes(text(op))) {
        errors.push(`Widget binding operation "${text(op)}" is not supported`);
      }
    }
    if (!Array.isArray(wb.allowedFields) || wb.allowedFields.length === 0) {
      errors.push(`Widget binding "${text(wb.label)}" must name its allowed fields`);
    }
  }
  if (errors.length) return { ok: false, errors };
  const template = data as unknown as PortableTemplate;
  template.sidebar = {
    mode: sidebar.mode === "starter" || sidebar.mode === "full" ? sidebar.mode : null,
    modules: Array.isArray(sidebar.modules) ? sidebar.modules.filter((m): m is string => typeof m === "string") : [],
    // Personal tabs never install from a template, even hand-edited.
    tabs: asArray(sidebar.tabs).filter((t) => !isPersonalTab(t) && !SECRET_DB_KEYS.has(text(t.target))),
  };
  template.schemas = {
    databases: databases.filter((d) => !SECRET_DB_KEYS.has(text(d.key))),
    userDbs: asArray(schemas.userDbs),
    customCols: asArray(schemas.customCols),
    labels: asArray(schemas.labels),
    hiddenCols: asArray(schemas.hiddenCols),
    columnOrders: asArray(schemas.columnOrders),
    views: asArray(schemas.views),
    activeViews: asArray(schemas.activeViews),
  };
  template.maps = asArray(data.maps);
  template.setupRows = setupRows.filter(isRecord) as PortableTemplate["setupRows"];
  // Private skill notes (memory and context) never travel; the
  // recipe itself (instructions, examples, tools) does.
  template.skills = asArray(data.skills).map((sk) => ({ ...sk, contextNotes: "", memoryNotes: "" }));
  template.skillVersions = asArray(data.skillVersions);
  template.taskLinks = asArray(data.taskLinks);
  template.aiSettings = isRecord(data.aiSettings) ? { approvalMode: text(data.aiSettings.approvalMode) || "ask" } : null;
  const roles = isRecord(data.roles) ? data.roles : {};
  template.roles = { columnAccess: asArray(roles.columnAccess), pageVisibility: asArray(roles.pageVisibility) };
  const dashboards = isRecord(data.dashboards) ? data.dashboards : {};
  template.dashboards = { savedSearches: asArray(dashboards.savedSearches), layouts: asArray(dashboards.layouts) };
  template.constraintMappings = asArray(data.constraintMappings);
  template.websitePostTypes = asArray(data.websitePostTypes);
  template.widgetBindings = asArray(data.widgetBindings);
  return { ok: true, template };
}

/** What a template carries, section by section, for preview screens. */
export function templateSummary(t: PortableTemplate): TemplateCounts {
  return {
    tabs: t.sidebar.tabs.length,
    databases: t.schemas.databases.length,
    fields: t.schemas.customCols.length,
    views: t.schemas.views.length,
    maps: t.maps.length,
    setupRows: t.setupRows.length,
    automations: t.setupRows.filter((r) => r.dbKey === "workflows:automations").length,
    sops: t.setupRows.filter((r) => r.dbKey === "workflows:sop-library-and-knowledge-base").length,
    skills: t.skills.length,
    dashboards: t.dashboards.layouts.length,
    charts: t.dashboards.savedSearches.length,
    constraintMappings: t.constraintMappings.length,
    websitePostTypes: (t.websitePostTypes ?? []).length,
    widgetBindings: (t.widgetBindings ?? []).length,
  };
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

async function tryAll<T>(db: ActusDb, sql: string, params: (string | number | null)[] = []): Promise<T[]> {
  try {
    return (await db.prepare(sql).all(...params)) as T[];
  } catch {
    return [];
  }
}

function parseJson(raw: unknown, fallback: unknown): unknown {
  if (raw == null) return fallback;
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return fallback;
  }
}

export type ExportOptions = {
  id: string;
  name: string;
  description?: string;
  industry?: string;
  businessName?: string;
};

/**
 * Export one business's setup as a portable template. Reads setup
 * tables only; see the header for what never travels.
 */
export async function exportTemplate(db: ActusDb, entity: string, opts: ExportOptions): Promise<PortableTemplate> {
  const tag = normalizeEntityTag(entity);
  const biz = opts.businessName ?? "";

  const allTabs = await tryAll<Record<string, unknown>>(
    db,
    "SELECT id, parent_key, kind, label, icon, target, config, position, visible FROM workspace_tabs WHERE entity = ? ORDER BY parent_key ASC, position ASC, label ASC",
    [tag]
  );
  // Personal tabs and secret-settings tabs stay behind (audit Batch 1).
  const tabs = allTabs.filter((t) => {
    const config = parseJson(t.config, {}) as Record<string, unknown>;
    return !isPersonalTab({ ...t, config }) && !SECRET_DB_KEYS.has(text(t.target));
  });
  const modeRows = await tryAll<{ mode: string }>(db, "SELECT mode FROM entity_workspace WHERE entity = ?", [tag]);
  const mode = modeRows[0]?.mode === "starter" || modeRows[0]?.mode === "full" ? (modeRows[0].mode as WorkspaceMode) : null;

  // Databases owned only by another business's custom tabs stay
  // behind: their names and fields are that business's setup, not
  // this one's. A schema this business also points a tab at is
  // shared setup, so it travels with this business's export even
  // when another business uses it too.
  const ownTabTargets = new Set(
    tabs
      .filter((t) => t.kind === "database" || t.kind === "link")
      .map((t) => text(t.target))
      .filter(Boolean)
  );
  const otherTabTargets = new Set(
    (
      await tryAll<{ target: string }>(
        db,
        "SELECT target FROM workspace_tabs WHERE entity <> ? AND kind = 'database'",
        [tag]
      )
    )
      .map((r) => r.target)
      .filter((target) => !ownTabTargets.has(target))
  );
  const deleted = new Set(
    (await tryAll<{ key: string }>(db, "SELECT key FROM meta WHERE key LIKE 'deleted-db:%'")).map((r) =>
      r.key.slice("deleted-db:".length)
    )
  );
  const dbRows = await tryAll<{ key: string; module: string; sub_key: string; cols: string }>(
    db,
    "SELECT key, module, sub_key, cols FROM seed_dbs ORDER BY key ASC"
  );
  const databases = dbRows
    .filter((d) => !otherTabTargets.has(d.key) && !deleted.has(d.key) && !SECRET_DB_KEYS.has(d.key))
    .map((d) => ({ key: d.key, module: d.module, subKey: d.sub_key, cols: parseJson(d.cols, []) }));
  const included = new Set(databases.map((d) => d.key));
  const schemaKey = (key: string) => included.has(key) || key.startsWith("crm:");

  const userDbs = (await tryAll<Record<string, unknown>>(db, "SELECT module, sub_key, label, icon, description FROM user_dbs ORDER BY module ASC, sub_key ASC"))
    .filter((u) => included.has(`${text(u.module)}:${text(u.sub_key)}`))
    .map((u) => ({ module: u.module, subKey: u.sub_key, label: u.label, icon: u.icon, description: u.description }));

  const customCols = (
    await tryAll<Record<string, unknown>>(
      db,
      "SELECT db_key, col_id, label, type, options, target, multi, position FROM custom_cols ORDER BY db_key ASC, position ASC"
    )
  )
    .filter((c) => schemaKey(text(c.db_key)))
    .map((c) => ({
      dbKey: c.db_key, colId: c.col_id, label: c.label, type: c.type,
      options: parseJson(c.options, null), target: c.target ?? null,
      multi: c.multi ? true : false, position: Number(c.position) || 0,
    }));
  const labels = (await tryAll<Record<string, unknown>>(db, "SELECT db_key, col_id, label FROM col_labels ORDER BY db_key ASC, col_id ASC"))
    .filter((l) => schemaKey(text(l.db_key)))
    .map((l) => ({ dbKey: l.db_key, colId: l.col_id, label: l.label }));
  const hiddenCols = (await tryAll<Record<string, unknown>>(db, "SELECT db_key, col_id FROM hidden_cols ORDER BY db_key ASC, col_id ASC"))
    .filter((h) => schemaKey(text(h.db_key)))
    .map((h) => ({ dbKey: h.db_key, colId: h.col_id }));
  const columnOrders = (await tryAll<Record<string, unknown>>(db, "SELECT db_key, col_ids FROM column_orders ORDER BY db_key ASC"))
    .filter((o) => schemaKey(text(o.db_key)))
    .map((o) => ({ dbKey: o.db_key, colIds: parseJson(o.col_ids, []) }));
  const views = (
    await tryAll<Record<string, unknown>>(
      db,
      "SELECT db_key, view_id, name, type, group_by, date_by, end_by, cover_by, address_by, settings, position FROM views ORDER BY db_key ASC, position ASC"
    )
  )
    .filter((v) => schemaKey(text(v.db_key)))
    .map((v) => ({
      dbKey: v.db_key, viewId: v.view_id, name: v.name, type: v.type,
      groupBy: v.group_by ?? null, dateBy: v.date_by ?? null, endBy: v.end_by ?? null,
      coverBy: v.cover_by ?? null, addressBy: v.address_by ?? null,
      settings: parseJson(v.settings, null), position: Number(v.position) || 0,
    }));
  const activeViews = (await tryAll<Record<string, unknown>>(db, "SELECT db_key, view_id FROM active_views ORDER BY db_key ASC"))
    .filter((a) => schemaKey(text(a.db_key)))
    .map((a) => ({ dbKey: a.db_key, viewId: a.view_id }));

  const maps = (
    await tryAll<Record<string, unknown>>(
      db,
      "SELECT id, title, seed_key, current_json FROM process_maps WHERE entity = ? ORDER BY title ASC",
      [tag]
    )
  ).map((m) => ({
    id: m.id, title: m.title, seedKey: m.seed_key ?? null,
    // Current state only: alternate designs are BPIC diagnostic
    // territory and never travel in an Actus template.
    current: parseJson(m.current_json, {}),
  }));

  // Allowlisted setup rows only, counters reset, entity retagged on
  // install. Roles and role permissions are install-wide setup.
  const setupRows: PortableTemplate["setupRows"] = [];
  for (const dbKey of SETUP_ROW_DBS) {
    const schema = databases.find((d) => d.key === dbKey);
    const cols = (schema?.cols as [string, string?][] | undefined) ?? [];
    const entityIdx = cols.findIndex((c) => c[0] === "Entity");
    const rows = await tryAll<{ id: string; cells: string }>(
      db,
      "SELECT id, cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC",
      [dbKey]
    );
    for (const r of rows) {
      const cells = parseJson(r.cells, []) as unknown[];
      if (entityIdx >= 0 && normalizeEntityTag(cells[entityIdx + 1]) !== tag) continue;
      const clean = [...cells];
      cols.forEach((c, i) => {
        if (c[0] === "Entity") clean[i + 1] = "";
        if (c[0] === "Last run") clean[i + 1] = "";
        if (c[0] === "Runs" || c[0] === "Views" || c[0] === "Members") clean[i + 1] = dbKey === "users:roles-and-permissions" ? "0" : 0;
      });
      setupRows.push({ dbKey, id: r.id, cells: scrubbed(clean, biz) });
    }
  }

  const skills = (
    await tryAll<Record<string, unknown>>(
      db,
      "SELECT id, name, instructions, examples, context_notes, memory_notes, tools FROM ai_skills WHERE entity_id = ? ORDER BY name ASC",
      [tag]
    )
  ).map((s) => ({
    id: s.id, name: s.name, instructions: s.instructions, examples: s.examples,
    // Private skill notes stay with the business that wrote them.
    contextNotes: "", memoryNotes: "", tools: s.tools,
  }));
  const skillIds = new Set(skills.map((s) => text(s.id)));
  const skillVersions = (
    await tryAll<Record<string, unknown>>(
      db,
      "SELECT id, skill_id, version_no, snapshot_json, examples_json, approved FROM ai_skill_versions WHERE entity = ? ORDER BY skill_id ASC, version_no ASC",
      [tag]
    )
  )
    .filter((v) => skillIds.has(text(v.skill_id)))
    .map((v) => ({
      id: v.id, skillId: v.skill_id, versionNo: Number(v.version_no) || 1,
      snapshot: parseJson(v.snapshot_json, {}), examples: parseJson(v.examples_json, []),
      approved: Number(v.approved) ? true : false,
    }));
  const taskLinks = (
    await tryAll<Record<string, unknown>>(db, "SELECT task_id, skill_id FROM ai_task_links WHERE entity_id = ? ORDER BY task_id ASC", [tag])
  )
    .filter((l) => skillIds.has(text(l.skill_id)))
    .map((l) => ({ taskId: l.task_id, skillId: l.skill_id }));
  const aiRows = await tryAll<{ approval_mode: string }>(db, "SELECT approval_mode FROM ai_settings WHERE entity_id = ?", [tag]);

  const columnAccess = (
    await tryAll<Record<string, unknown>>(
      db,
      "SELECT db_key, col_id, view_roles, edit_roles FROM column_access ORDER BY db_key ASC, col_id ASC"
    )
  )
    .filter((c) => schemaKey(text(c.db_key)))
    .map((c) => ({
      dbKey: c.db_key, colId: c.col_id,
      viewRoles: parseJson(c.view_roles, []), editRoles: parseJson(c.edit_roles, []),
    }));
  const pageVisibility = (
    await tryAll<Record<string, unknown>>(
      db,
      "SELECT item_key, subject_id, visible FROM page_visibility WHERE entity_id = ? AND subject_type = 'role' ORDER BY item_key ASC, subject_id ASC",
      [tag]
    )
  ).map((p) => ({ itemKey: p.item_key, role: p.subject_id, visible: Number(p.visible) === 1 }));

  const savedSearches = (
    await tryAll<Record<string, unknown>>(
      db,
      "SELECT id, kind, name, definition, schedule, position FROM saved_searches WHERE entity = ? ORDER BY position ASC",
      [tag]
    )
  ).map((s) => ({
    id: s.id, kind: s.kind, name: s.name, definition: parseJson(s.definition, {}),
    schedule: s.schedule ?? "None", position: Number(s.position) || 0,
  }));
  const layouts = (
    await tryAll<Record<string, unknown>>(
      db,
      "SELECT id, name, chart_ids, blocks, position FROM dashboard_layouts WHERE entity = ? ORDER BY position ASC",
      [tag]
    )
  ).map((d) => ({
    id: d.id, name: d.name, chartIds: parseJson(d.chart_ids, []),
    blocks: parseJson(d.blocks, null), position: Number(d.position) || 0,
  }));

  const constraintMappings = (
    await tryAll<Record<string, unknown>>(
      db,
      "SELECT source, stage_key, stage_label, meaning FROM constraint_stage_meanings WHERE entity = ? ORDER BY source ASC, stage_key ASC",
      [tag]
    )
  ).map((c) => ({ source: c.source, stageKey: c.stage_key, stageLabel: c.stage_label, meaning: c.meaning }));

  const modules = new Set<string>(mode === "starter" ? [...STARTER_MODULES] : []);
  for (const t of tabs) {
    const parent = text(t.parent_key);
    if (parent && !parent.startsWith("tab-")) modules.add(parent);
  }

  const template: PortableTemplate = {
    kind: TEMPLATE_KIND,
    version: TEMPLATE_VERSION,
    id: opts.id,
    name: opts.name,
    description: opts.description ?? "",
    industry: opts.industry ?? "",
    exportedAt: new Date().toISOString(),
    sidebar: {
      mode,
      modules: [...modules],
      tabs: tabs.map((t) => ({
        id: t.id, parentKey: t.parent_key, kind: t.kind, label: t.label, icon: t.icon,
        target: t.target, config: parseJson(t.config, {}),
        position: Number(t.position) || 0, visible: Number(t.visible) !== 0,
      })),
    },
    schemas: { databases, userDbs, customCols, labels, hiddenCols, columnOrders, views, activeViews },
    maps,
    setupRows,
    skills,
    skillVersions,
    taskLinks,
    aiSettings: aiRows[0] ? { approvalMode: aiRows[0].approval_mode || "ask" } : null,
    roles: { columnAccess, pageVisibility },
    dashboards: { savedSearches, layouts },
    constraintMappings,
  };
  return scrubbed(template, biz);
}

// ---------------------------------------------------------------------------
// Install
// ---------------------------------------------------------------------------

export type InstallResult = {
  templateId: string;
  templateName: string;
  entity: string;
  created: TemplateCounts;
  alreadyPresent: TemplateCounts;
  contentHash: string;
};

async function exists(db: ActusDb, sql: string, params: (string | number | null)[]): Promise<boolean> {
  try {
    const row = await db.prepare(sql).get(...params);
    return row !== undefined && row !== null;
  } catch {
    return false;
  }
}

function bump(counts: TemplateCounts, key: string): void {
  counts[key] = (counts[key] ?? 0) + 1;
}

function roleList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];
}

/**
 * Install a validated template into one business. Idempotent: a
 * second install creates nothing and reports the same items as
 * already present. Existing schemas, views, fields, roles, column
 * orders, workspace mode, and AI settings are never overwritten.
 */
export type InstallTemplateOptions = {
  /**
   * Role of the person installing. Only an Admin install may widen
   * an existing column-access restriction or flip a hidden page
   * visible; any other role (the default) installs the rest of the
   * template with those widening grants stripped, so a Manager
   * cannot grant their own role access an Admin had restricted.
   */
  actorRole?: string;
};

export async function installTemplate(
  db: ActusDb,
  entity: string,
  template: PortableTemplate,
  actor: string,
  options: InstallTemplateOptions = {}
): Promise<InstallResult> {
  const mayWidenAccess = options.actorRole === "Admin";
  const checked = validateTemplate(template);
  if (!checked.ok) throw new Error("Refusing to install an invalid template: " + checked.errors.join("; "));
  const t = checked.template;
  const tag = normalizeEntityTag(entity);
  const created: TemplateCounts = {};
  const alreadyPresent: TemplateCounts = {};
  const itemId = (kind: string, sourceId: string) => templateItemId(t.id, tag, kind, sourceId);

  // Remaps for cross-references inside the file.
  const skillIdMap = new Map(t.skills.map((s) => [text(s.id), itemId("skill", text(s.id))]));
  const sopIdMap = new Map(
    t.setupRows
      .filter((r) => r.dbKey === "workflows:sop-library-and-knowledge-base")
      .map((r) => [r.id, itemId("setup:workflows:sop-library-and-knowledge-base", r.id)])
  );
  const chartIdMap = new Map(t.dashboards.savedSearches.map((s) => [text(s.id), itemId("chart", text(s.id))]));
  const dashboardIdMap = new Map(t.dashboards.layouts.map((d) => [text(d.id), itemId("dashboard", text(d.id))]));
  const tabIdMap = new Map(t.sidebar.tabs.map((tab) => [text(tab.id), itemId("tab", text(tab.id))]));
  const mapIdMap = new Map(t.maps.map((m) => [text(m.id), itemId("map", text(m.id))]));

  const remapGraph = (graph: unknown): unknown => {
    const walk = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(walk);
      if (isRecord(v)) {
        const out: Record<string, unknown> = {};
        for (const [k, val] of Object.entries(v)) {
          if (k === "skillId" && typeof val === "string" && skillIdMap.has(val)) out[k] = skillIdMap.get(val);
          else if (k === "sopId" && typeof val === "string" && sopIdMap.has(val)) out[k] = sopIdMap.get(val);
          // Sub-process nodes point at another map by its source id.
          // Remap to the installed copy; a sub-map the template does
          // not carry becomes unlinked instead of pointing at the
          // source install's map (another business, or nothing).
          else if (k === "subMapId" && typeof val === "string" && val !== "") out[k] = mapIdMap.get(val) ?? null;
          else out[k] = walk(val);
        }
        return out;
      }
      return v;
    };
    return walk(scrubTemplateValue(graph));
  };

  await db.exec("BEGIN");
  try {
    // Schemas first: tabs, views, and charts point at them.
    for (const d of t.schemas.databases) {
      const key = text(d.key);
      if (await exists(db, "SELECT key FROM seed_dbs WHERE key = ?", [key])) {
        bump(alreadyPresent, "databases");
        continue;
      }
      const [module, subKey] = key.split(":");
      await db
        .prepare("INSERT INTO seed_dbs (key, module, sub_key, cols) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO NOTHING")
        .run(key, text(d.module) || module, text(d.subKey) || subKey, JSON.stringify(d.cols));
      await db.prepare("DELETE FROM meta WHERE key = ?").run("deleted-db:" + key);
      bump(created, "databases");
    }
    for (const u of t.schemas.userDbs) {
      if (await exists(db, "SELECT module FROM user_dbs WHERE module = ? AND sub_key = ?", [text(u.module), text(u.subKey)])) {
        bump(alreadyPresent, "userDbs");
        continue;
      }
      await db
        .prepare("INSERT INTO user_dbs (module, sub_key, label, icon, description) VALUES (?, ?, ?, ?, ?) ON CONFLICT (module, sub_key) DO NOTHING")
        .run(text(u.module), text(u.subKey), text(u.label), text(u.icon) || "table", text(u.description));
      bump(created, "userDbs");
    }
    for (const c of t.schemas.customCols) {
      if (await exists(db, "SELECT col_id FROM custom_cols WHERE db_key = ? AND col_id = ?", [text(c.dbKey), text(c.colId)])) {
        bump(alreadyPresent, "fields");
        continue;
      }
      await db
        .prepare("INSERT INTO custom_cols (db_key, col_id, label, type, options, target, multi, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (db_key, col_id) DO NOTHING")
        .run(
          text(c.dbKey), text(c.colId), text(c.label), text(c.type) || "text",
          c.options == null ? null : JSON.stringify(c.options),
          c.target == null ? null : text(c.target), c.multi ? 1 : 0, Number(c.position) || 0
        );
      bump(created, "fields");
    }
    for (const l of t.schemas.labels) {
      const had = await exists(db, "SELECT col_id FROM col_labels WHERE db_key = ? AND col_id = ?", [text(l.dbKey), text(l.colId)]);
      await db
        .prepare("INSERT INTO col_labels (db_key, col_id, label) VALUES (?, ?, ?) ON CONFLICT (db_key, col_id) DO UPDATE SET label = EXCLUDED.label")
        .run(text(l.dbKey), text(l.colId), text(l.label));
      bump(had ? alreadyPresent : created, "labels");
    }
    for (const h of t.schemas.hiddenCols) {
      const had = await exists(db, "SELECT col_id FROM hidden_cols WHERE db_key = ? AND col_id = ?", [text(h.dbKey), text(h.colId)]);
      await db
        .prepare("INSERT INTO hidden_cols (db_key, col_id) VALUES (?, ?) ON CONFLICT (db_key, col_id) DO NOTHING")
        .run(text(h.dbKey), text(h.colId));
      bump(had ? alreadyPresent : created, "hiddenCols");
    }
    for (const o of t.schemas.columnOrders) {
      // A stored order is the user's own arrangement; never overwrite.
      if (await exists(db, "SELECT db_key FROM column_orders WHERE db_key = ?", [text(o.dbKey)])) {
        bump(alreadyPresent, "columnOrders");
        continue;
      }
      await db
        .prepare("INSERT INTO column_orders (db_key, col_ids) VALUES (?, ?) ON CONFLICT (db_key) DO NOTHING")
        .run(text(o.dbKey), JSON.stringify(roleList(o.colIds)));
      bump(created, "columnOrders");
    }
    for (const v of t.schemas.views) {
      if (await exists(db, "SELECT view_id FROM views WHERE db_key = ? AND view_id = ?", [text(v.dbKey), text(v.viewId)])) {
        bump(alreadyPresent, "views");
        continue;
      }
      await db
        .prepare("INSERT INTO views (db_key, view_id, name, type, group_by, date_by, end_by, cover_by, address_by, settings, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (db_key, view_id) DO NOTHING")
        .run(
          text(v.dbKey), text(v.viewId), text(v.name), text(v.type) || "table",
          v.groupBy == null ? null : text(v.groupBy), v.dateBy == null ? null : text(v.dateBy),
          v.endBy == null ? null : text(v.endBy), v.coverBy == null ? null : text(v.coverBy),
          v.addressBy == null ? null : text(v.addressBy),
          v.settings == null ? null : JSON.stringify(scrubTemplateValue(v.settings)),
          Number(v.position) || 0
        );
      bump(created, "views");
    }
    for (const a of t.schemas.activeViews) {
      if (await exists(db, "SELECT db_key FROM active_views WHERE db_key = ?", [text(a.dbKey)])) {
        bump(alreadyPresent, "activeViews");
        continue;
      }
      await db
        .prepare("INSERT INTO active_views (db_key, view_id) VALUES (?, ?) ON CONFLICT (db_key) DO NOTHING")
        .run(text(a.dbKey), text(a.viewId));
      bump(created, "activeViews");
    }

    // Sidebar: workspace mode only when nobody has chosen yet, so an
    // install never flips a business out of its chosen workspace and
    // the starter logic stands.
    if (t.sidebar.mode) {
      const had = await exists(db, "SELECT entity FROM entity_workspace WHERE entity = ?", [tag]);
      if (!had) {
        await db
          .prepare("INSERT INTO entity_workspace (entity, mode, updated_at) VALUES (?, ?, now()) ON CONFLICT (entity) DO NOTHING")
          .run(tag, t.sidebar.mode);
      }
      bump(had ? alreadyPresent : created, "workspaceMode");
    }
    for (const tab of t.sidebar.tabs) {
      const id = tabIdMap.get(text(tab.id))!;
      if (await exists(db, "SELECT id FROM workspace_tabs WHERE id = ?", [id])) {
        bump(alreadyPresent, "tabs");
        continue;
      }
      const parentRaw = text(tab.parentKey);
      const parentKey = tabIdMap.get(parentRaw) ?? parentRaw;
      let target = text(tab.target);
      if (target.startsWith("dashboard:") && dashboardIdMap.has(target.slice(10))) {
        target = "dashboard:" + dashboardIdMap.get(target.slice(10));
      } else if (target.startsWith("chart:") && chartIdMap.has(target.slice(6))) {
        target = "chart:" + chartIdMap.get(target.slice(6));
      }
      await db
        .prepare("INSERT INTO workspace_tabs (id, entity, parent_key, kind, label, icon, target, config, position, visible, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING")
        .run(
          id, tag, parentKey, text(tab.kind) || "page", text(tab.label), text(tab.icon) || "table",
          target, JSON.stringify(scrubTemplateValue(isRecord(tab.config) ? tab.config : {})),
          Number(tab.position) || 0, tab.visible === false ? 0 : 1, actor
        );
      bump(created, "tabs");
    }

    // Setup rows. Roles are install-wide and skip by name, so a fresh
    // install keeps its seeded Admin and Manager instead of doubling.
    const roleNames = new Set<string>();
    const rolePermNames = new Set<string>();
    for (const dbKey of ["users:roles-and-permissions", "users:role-tab-permissions"] as const) {
      const rows = await tryAll<{ cells: string }>(db, "SELECT cells FROM seed_rows WHERE db_key = ?", [dbKey]);
      for (const r of rows) {
        const cells = parseJson(r.cells, []) as unknown[];
        (dbKey === "users:roles-and-permissions" ? roleNames : rolePermNames).add(text(cells[1]).toLowerCase());
      }
    }
    const schemaCols = new Map(
      t.schemas.databases.map((d) => [text(d.key), (d.cols as [string, string?][]) ?? []])
    );
    for (const row of t.setupRows) {
      const global = row.dbKey === "users:roles-and-permissions" || row.dbKey === "users:role-tab-permissions";
      const id = global ? templateGlobalId(t.id, "setup:" + row.dbKey, row.id) : itemId("setup:" + row.dbKey, row.id);
      const name = text(row.cells[1]).toLowerCase();
      if (row.dbKey === "users:roles-and-permissions" && roleNames.has(name)) {
        bump(alreadyPresent, "roles");
        continue;
      }
      if (row.dbKey === "users:role-tab-permissions" && rolePermNames.has(name)) {
        bump(alreadyPresent, "rolePermissions");
        continue;
      }
      if (await exists(db, "SELECT id FROM seed_rows WHERE db_key = ? AND id = ?", [row.dbKey, id])) {
        bump(alreadyPresent, "setupRows");
        continue;
      }
      const cols = schemaCols.get(row.dbKey) ?? [];
      const cells = [...(scrubTemplateValue(row.cells) as unknown[])];
      cells[0] = id;
      cols.forEach((c, i) => {
        if (c[0] === "Entity") cells[i + 1] = tag;
        if (c[0] === "Last run") cells[i + 1] = "";
        if (c[0] === "Runs" || c[0] === "Views") cells[i + 1] = 0;
        if (c[0] === "Members") cells[i + 1] = "0";
      });
      const pos = (await db
        .prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?")
        .get(row.dbKey)) as { m: number } | undefined;
      await db
        .prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?) ON CONFLICT (db_key, id) DO NOTHING")
        .run(row.dbKey, id, JSON.stringify(cells), (Number(pos?.m) || 0) + 1);
      if (row.dbKey === "users:roles-and-permissions") roleNames.add(name);
      if (row.dbKey === "users:role-tab-permissions") rolePermNames.add(name);
      bump(created, row.dbKey === "users:roles-and-permissions" ? "roles" : "setupRows");
    }

    for (const m of t.maps) {
      const id = itemId("map", text(m.id));
      if (await exists(db, "SELECT id FROM process_maps WHERE id = ?", [id])) {
        bump(alreadyPresent, "maps");
        continue;
      }
      await db
        .prepare("INSERT INTO process_maps (id, title, seed_key, current_json, updated_at, entity) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING")
        .run(
          id, text(m.title), m.seedKey == null ? null : text(m.seedKey),
          JSON.stringify(remapGraph(m.current ?? {})),
          new Date().toISOString(), tag
        );
      // A template exported before collect item 10 may carry legacy
      // alternate designs. They are preserved in the archive, off
      // every screen, never planted as live Actus designs.
      const legacy = m as unknown as Record<string, unknown>;
      for (const key of ["afterA", "afterB", "afterC"]) {
        if (legacy[key] == null) continue;
        try {
          await ensureProcessDesignArchive(db);
          await db
            .prepare(
              "INSERT INTO process_design_archive (id, entity, map_id, map_title, design_key, graph_json, archived_at) " +
                "VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (entity, map_id, design_key) DO NOTHING"
            )
            .run(
              "pda-tpl-" + id + "-" + key, tag, id, text(m.title), key,
              JSON.stringify(remapGraph(legacy[key] as never)),
              new Date().toISOString().slice(0, 10)
            );
        } catch {
          /* archive unavailable: the Current state still installed */
        }
      }
      bump(created, "maps");
    }

    for (const s of t.skills) {
      const id = skillIdMap.get(text(s.id))!;
      if (await exists(db, "SELECT id FROM ai_skills WHERE id = ?", [id])) {
        bump(alreadyPresent, "skills");
        continue;
      }
      await db
        .prepare("INSERT INTO ai_skills (id, entity_id, name, instructions, examples, context_notes, memory_notes, tools, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING")
        .run(id, tag, text(s.name), text(s.instructions), text(s.examples), text(s.contextNotes), text(s.memoryNotes), text(s.tools), actor);
      bump(created, "skills");
    }
    for (const v of t.skillVersions) {
      const skillId = skillIdMap.get(text(v.skillId));
      if (!skillId) continue;
      const id = itemId("skill-version", text(v.id));
      if (await exists(db, "SELECT id FROM ai_skill_versions WHERE id = ?", [id])) {
        bump(alreadyPresent, "skillVersions");
        continue;
      }
      await db
        .prepare("INSERT INTO ai_skill_versions (id, entity, skill_id, version_no, snapshot_json, examples_json, approved, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING")
        .run(
          id, tag, skillId, Number(v.versionNo) || 1,
          JSON.stringify(scrubTemplateValue(v.snapshot ?? {})),
          JSON.stringify(scrubTemplateValue(v.examples ?? [])),
          v.approved ? 1 : 0, actor, new Date().toISOString()
        );
      bump(created, "skillVersions");
    }
    for (const l of t.taskLinks) {
      const skillId = skillIdMap.get(text(l.skillId));
      if (!skillId || !text(l.taskId)) continue;
      const had = await exists(db, "SELECT id FROM ai_task_links WHERE entity_id = ? AND task_id = ?", [tag, text(l.taskId)]);
      if (!had) {
        await db
          .prepare("INSERT INTO ai_task_links (id, entity_id, task_id, skill_id, api_key_id) VALUES (?, ?, ?, ?, '') ON CONFLICT (entity_id, task_id) DO NOTHING")
          .run(itemId("task-link", text(l.taskId)), tag, text(l.taskId), skillId);
      }
      bump(had ? alreadyPresent : created, "taskLinks");
    }
    if (t.aiSettings) {
      // Approval mode only, and only when the business has no AI
      // settings yet: connected keys and the MCP switch are the
      // business's own and are never touched by a template.
      const had = await exists(db, "SELECT entity_id FROM ai_settings WHERE entity_id = ?", [tag]);
      if (!had) {
        await db
          .prepare("INSERT INTO ai_settings (entity_id, approval_mode, default_api_key_id, chatbot_api_key_id, mcp_enabled) VALUES (?, ?, '', '', 0) ON CONFLICT (entity_id) DO NOTHING")
          .run(tag, t.aiSettings.approvalMode === "act" ? "act" : "ask");
      }
      bump(had ? alreadyPresent : created, "aiSettings");
    }

    for (const c of t.roles.columnAccess) {
      const existing = (await db
        .prepare("SELECT view_roles, view_users, edit_roles, edit_users FROM column_access WHERE db_key = ? AND col_id = ?")
        .get(text(c.dbKey), text(c.colId))
        .catch(() => undefined)) as Record<string, unknown> | undefined;
      const union = (a: unknown, b: unknown) => [...new Set([...roleList(a), ...roleList(b)])];
      // Never widen an existing restriction unless an Admin is
      // installing. A dimension (view or edit) is restricted when
      // either its role list or its user list is non-empty; adding
      // template roles to a restricted dimension grants new people
      // access, so a non-Admin install keeps the existing list. An
      // unrestricted dimension may still take the template list,
      // which only narrows it. No existing row means unrestricted,
      // so creating the template row only narrows too.
      const keepUnlessNarrowing = (existingRoles: unknown, existingUsers: unknown, templateRoles: unknown) => {
        if (mayWidenAccess || !existing) return union(existingRoles, templateRoles);
        const restricted = roleList(existingRoles).length > 0 || roleList(existingUsers).length > 0;
        return restricted ? roleList(existingRoles) : roleList(templateRoles);
      };
      const viewRoles = keepUnlessNarrowing(
        parseJson(existing?.view_roles, []), parseJson(existing?.view_users, []), c.viewRoles);
      const editRoles = keepUnlessNarrowing(
        parseJson(existing?.edit_roles, []), parseJson(existing?.edit_users, []), c.editRoles);
      await db
        .prepare("INSERT INTO column_access (db_key, col_id, view_roles, view_users, edit_roles, edit_users) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (db_key, col_id) DO UPDATE SET view_roles = EXCLUDED.view_roles, edit_roles = EXCLUDED.edit_roles")
        .run(
          text(c.dbKey), text(c.colId), JSON.stringify(viewRoles),
          text(existing?.view_users ?? "[]") || "[]", JSON.stringify(editRoles),
          text(existing?.edit_users ?? "[]") || "[]"
        );
      bump(existing ? alreadyPresent : created, "columnAccess");
    }
    for (const p of t.roles.pageVisibility) {
      const existingPage = (await db
        .prepare("SELECT visible FROM page_visibility WHERE entity_id = ? AND item_key = ? AND subject_type = 'role' AND subject_id = ?")
        .get(tag, text(p.itemKey), text(p.role))
        .catch(() => undefined)) as { visible: unknown } | undefined;
      const had = existingPage !== undefined && existingPage !== null;
      // Same rule as column access: a non-Admin install must not
      // flip a page an Admin hid from a role back to visible.
      const widening = had && Number(existingPage.visible) !== 1 && Boolean(p.visible);
      if (!(widening && !mayWidenAccess)) {
        await db
          .prepare("INSERT INTO page_visibility (entity_id, item_key, subject_type, subject_id, visible, updated_at) VALUES (?, ?, 'role', ?, ?, now()) ON CONFLICT (entity_id, item_key, subject_type, subject_id) DO UPDATE SET visible = EXCLUDED.visible, updated_at = now()")
          .run(tag, text(p.itemKey), text(p.role), p.visible ? 1 : 0);
      }
      bump(had ? alreadyPresent : created, "pageVisibility");
    }

    for (const s of t.dashboards.savedSearches) {
      const id = chartIdMap.get(text(s.id))!;
      if (await exists(db, "SELECT id FROM saved_searches WHERE id = ?", [id])) {
        bump(alreadyPresent, "charts");
        continue;
      }
      const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM saved_searches").get()) as { m: number } | undefined;
      await db
        .prepare("INSERT INTO saved_searches (id, kind, name, definition, schedule, last_run, position, entity) VALUES (?, ?, ?, ?, ?, NULL, ?, ?) ON CONFLICT (id) DO NOTHING")
        .run(
          id, text(s.kind) === "report" ? "report" : "chart", text(s.name),
          JSON.stringify(scrubTemplateValue(s.definition ?? {})),
          text(s.schedule) || "None", (Number(pos?.m) || 0) + 1, tag
        );
      bump(created, "charts");
    }
    for (const d of t.dashboards.layouts) {
      const id = dashboardIdMap.get(text(d.id))!;
      if (await exists(db, "SELECT id FROM dashboard_layouts WHERE id = ?", [id])) {
        bump(alreadyPresent, "dashboards");
        continue;
      }
      const remapChart = (v: unknown): unknown => {
        if (Array.isArray(v)) return v.map(remapChart);
        if (isRecord(v)) {
          const out: Record<string, unknown> = {};
          for (const [k, val] of Object.entries(v)) {
            out[k] = k === "chartId" && typeof val === "string" && chartIdMap.has(val) ? chartIdMap.get(val) : remapChart(val);
          }
          return out;
        }
        return v;
      };
      const chartIds = roleList(d.chartIds).map((cid) => chartIdMap.get(cid) ?? cid);
      const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM dashboard_layouts").get()) as { m: number } | undefined;
      await db
        .prepare("INSERT INTO dashboard_layouts (id, name, owner, chart_ids, position, entity, blocks) VALUES (?, ?, '', ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING")
        .run(
          id, text(d.name), JSON.stringify(chartIds), (Number(pos?.m) || 0) + 1, tag,
          d.blocks == null ? null : JSON.stringify(remapChart(scrubTemplateValue(d.blocks)))
        );
      bump(created, "dashboards");
    }

    for (const c of t.constraintMappings) {
      const had = await exists(
        db,
        "SELECT stage_key FROM constraint_stage_meanings WHERE entity = ? AND source = ? AND stage_key = ?",
        [tag, text(c.source), text(c.stageKey)]
      );
      await db
        .prepare("INSERT INTO constraint_stage_meanings (entity, source, stage_key, stage_label, meaning, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (entity, source, stage_key) DO UPDATE SET stage_label = EXCLUDED.stage_label, meaning = EXCLUDED.meaning, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at")
        .run(tag, text(c.source), text(c.stageKey), text(c.stageLabel), text(c.meaning), actor, new Date().toISOString());
      bump(had ? alreadyPresent : created, "constraintMappings");
    }

    // V01 website post types: structure rows in website:post-types
    // (a view over a database, never records). Deterministic ids
    // make repeat installs no-ops; an existing type with the same
    // slug pattern and database is kept as it is.
    for (const pt of t.websitePostTypes ?? []) {
      const id = itemId("post-type", text(pt.id) || text(pt.label));
      const existingTypes = await tryAll<{ id: string; cells: string }>(db, "SELECT id, cells FROM seed_rows WHERE db_key = 'website:post-types'");
      const dupe = existingTypes.some((r) => {
        if (r.id === id) return true;
        const cells = parseJson(r.cells, []) as unknown[];
        return text(cells[2]) === text(pt.dbKey) && text(cells[3]) === text(pt.slugPattern);
      });
      if (dupe) { bump(alreadyPresent, "websitePostTypes"); continue; }
      const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = 'website:post-types'").get().catch(() => undefined)) as { m: number } | undefined;
      const cells = [id, text(pt.label), text(pt.dbKey), text(pt.slugPattern), pt.public === false ? "No" : "Yes", "", text(pt.schema),
        JSON.stringify({ showInSidebar: pt.showInSidebar !== false, templateId: t.id, entity: tag })];
      try {
        await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES ('website:post-types', ?, ?, ?) ON CONFLICT (db_key, id) DO NOTHING")
          .run(id, JSON.stringify(cells), (Number(pos?.m) || 0) + 1);
        bump(created, "websitePostTypes");
      } catch { bump(alreadyPresent, "websitePostTypes"); }
    }
    // V01 widget bindings: a business-scoped tab carrying the
    // binding contract (source, allowed fields, operations). No
    // widget code, records, or personal install travels; a person
    // binds a widget to it in the Widget Library.
    for (const wb of t.widgetBindings ?? []) {
      const id = itemId("widget-binding", text(wb.id) || text(wb.label));
      if (await exists(db, "SELECT id FROM workspace_tabs WHERE id = ?", [id])) {
        bump(alreadyPresent, "widgetBindings"); continue;
      }
      const config = {
        blocks: [{ type: "text", text: `Widget binding: ${text(wb.label)}. Source ${text(wb.sourceDbKey)}. Allowed fields: ${(Array.isArray(wb.allowedFields) ? wb.allowedFields : []).join(", ")}. Operations: ${(Array.isArray(wb.operations) ? wb.operations : []).join(", ")}. Bind a widget to this in the Widget Library.` }],
        widgetBinding: { sourceDbKey: text(wb.sourceDbKey), allowedFields: wb.allowedFields ?? [], operations: wb.operations ?? [], scope: "business" },
      };
      await db.prepare("INSERT INTO workspace_tabs (id, entity, parent_key, kind, label, icon, target, config, position, visible, created_by) VALUES (?, ?, ?, 'page', ?, 'table', '', ?, ?, 1, ?) ON CONFLICT (id) DO NOTHING")
        .run(id, tag, text(wb.parentKey) || "workflows", text(wb.label), JSON.stringify(scrubTemplateValue(config)), Number(wb.position) || 30, actor);
      bump(created, "widgetBindings");
    }

    const contentHash = templateContentHash(t);
    try {
      await db
        .prepare(
          "INSERT INTO template_installs (entity, template_id, template_name, template_version, content_hash, installed_by, installed_at, last_installed_at, counts_json) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (entity, template_id) DO UPDATE SET template_name = EXCLUDED.template_name, " +
            "template_version = EXCLUDED.template_version, content_hash = EXCLUDED.content_hash, last_installed_at = EXCLUDED.last_installed_at, counts_json = EXCLUDED.counts_json"
        )
        .run(tag, t.id, t.name, t.version, contentHash, actor, new Date().toISOString(), new Date().toISOString(),
          JSON.stringify({ created, alreadyPresent }));
    } catch {
      // A database that predates migration 0023 installs the setup
      // the same way; the doctor adds the record table on launch.
    }
    await db.exec("COMMIT");
    try {
      await logAuditEvent(db, {
        dbKey: "users:entities",
        dbLabel: "Entities",
        rowId: t.id,
        title: "Template installed",
        detail: `Installed the "${t.name}" template into ${tag}. Setup only; no records or credentials.`,
        actor,
        entity: tag,
        before: "",
        after: t.id,
      });
    } catch {
      // Audit is best-effort; the install itself is committed.
    }
    return { templateId: t.id, templateName: t.name, entity: tag, created, alreadyPresent, contentHash };
  } catch (err) {
    try {
      await db.exec("ROLLBACK");
    } catch {
      // Nothing to roll back.
    }
    throw err;
  }
}

/** Templates already installed into one business, newest first. */
export async function listTemplateInstalls(db: ActusDb, entity: string): Promise<Record<string, unknown>[]> {
  const rows = await tryAll<Record<string, unknown>>(
    db,
    "SELECT template_id, template_name, template_version, content_hash, installed_by, installed_at, last_installed_at FROM template_installs WHERE entity = ? ORDER BY last_installed_at DESC",
    [normalizeEntityTag(entity)]
  );
  return rows.map((r) => ({
    templateId: r.template_id, templateName: r.template_name, templateVersion: r.template_version,
    contentHash: r.content_hash, installedBy: r.installed_by,
    installedAt: r.installed_at instanceof Date ? r.installed_at.toISOString() : r.installed_at,
    lastInstalledAt: r.last_installed_at instanceof Date ? r.last_installed_at.toISOString() : r.last_installed_at,
  }));
}

/** V01 import preview: what already exists in this business, so a
 *  person sees conflicts before installing. Writes nothing. */
export async function previewTemplateConflicts(
  db: ActusDb, entity: string, template: PortableTemplate
): Promise<{ conflicts: string[]; summary: TemplateCounts }> {
  const checked = validateTemplate(template);
  if (!checked.ok) return { conflicts: checked.errors, summary: {} };
  const t = checked.template;
  const tag = normalizeEntityTag(entity);
  const conflicts: string[] = [];
  for (const d of t.schemas.databases) {
    if (await exists(db, "SELECT key FROM seed_dbs WHERE key = ?", [text(d.key)])) {
      conflicts.push(`Database ${text(d.key)} already exists and will be kept as it is.`);
    }
  }
  const installs = await listTemplateInstalls(db, tag);
  if (installs.some((i) => i.templateId === t.id)) {
    conflicts.push(`"${t.name}" was already installed into this business; installing again creates no duplicates.`);
  }
  for (const pt of t.websitePostTypes ?? []) {
    const rows = await tryAll<{ cells: string }>(db, "SELECT cells FROM seed_rows WHERE db_key = 'website:post-types'");
    if (rows.some((r) => { const c = parseJson(r.cells, []) as unknown[]; return text(c[2]) === text(pt.dbKey) && text(c[3]) === text(pt.slugPattern); })) {
      conflicts.push(`Website post type ${text(pt.slugPattern)} already exists and will be kept as it is.`);
    }
  }
  return { conflicts, summary: templateSummary(t) };
}

/**
 * V01 recovery: undo only configuration this template created in
 * this business (deterministic ids). Records are never deleted:
 * if rows now live in a custom database the template brought, the
 * undo is blocked and names the database. Shared schemas, roles,
 * and pre-existing setup stay.
 */
export async function undoTemplateInstall(
  db: ActusDb, entity: string, template: PortableTemplate
): Promise<{ removed: TemplateCounts; blocked: string[] }> {
  const checked = validateTemplate(template);
  if (!checked.ok) throw new Error("Refusing to undo an invalid template: " + checked.errors.join("; "));
  const t = checked.template;
  const tag = normalizeEntityTag(entity);
  const itemId = (kind: string, sourceId: string) => templateItemId(t.id, tag, kind, sourceId);
  const blocked: string[] = [];
  for (const d of t.schemas.databases) {
    const key = text(d.key);
    if (!key.startsWith("custom:")) continue;
    const rows = await tryAll<{ id: string }>(db, "SELECT id FROM seed_rows WHERE db_key = ? LIMIT 1", [key]);
    if (rows.length) blocked.push(`Records now live in ${key}; remove or move them before undoing this configuration.`);
  }
  if (blocked.length) return { removed: {}, blocked };
  const removed: TemplateCounts = {};
  const del = async (kind: string, sql: string, params: (string | number | null)[]) => {
    try {
      const r = await db.prepare(sql).run(...params) as { changes?: number; rowCount?: number };
      const n = Number(r.changes ?? r.rowCount ?? 0);
      if (n) removed[kind] = (removed[kind] ?? 0) + n;
    } catch { /* table absent on older installs: nothing to undo */ }
  };
  for (const tab of t.sidebar.tabs) await del("tabs", "DELETE FROM workspace_tabs WHERE id = ? AND entity = ?", [itemId("tab", text(tab.id)), tag]);
  for (const wb of t.widgetBindings ?? []) await del("widgetBindings", "DELETE FROM workspace_tabs WHERE id = ? AND entity = ?", [itemId("widget-binding", text(wb.id) || text(wb.label)), tag]);
  for (const m of t.maps) await del("maps", "DELETE FROM process_maps WHERE id = ? AND entity = ?", [itemId("map", text(m.id)), tag]);
  for (const sk of t.skills) await del("skills", "DELETE FROM ai_skills WHERE id = ? AND entity_id = ?", [itemId("skill", text(sk.id)), tag]);
  for (const pt of t.websitePostTypes ?? []) await del("websitePostTypes", "DELETE FROM seed_rows WHERE db_key = 'website:post-types' AND id = ?", [itemId("post-type", text(pt.id) || text(pt.label))]);
  for (const row of t.setupRows) {
    if (row.dbKey.startsWith("users:")) continue; // roles are shared setup, never undone
    await del("setupRows", "DELETE FROM seed_rows WHERE db_key = ? AND id = ?", [row.dbKey, itemId("setup:" + row.dbKey, row.id)]);
  }
  await del("installRecord", "DELETE FROM template_installs WHERE entity = ? AND template_id = ?", [tag, t.id]);
  return { removed, blocked };
}
