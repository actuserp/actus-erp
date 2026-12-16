// Server data layer for website builder V2: custom post types, field
// groups and templates are rows in the website:* seed databases, and a
// post type is a view over an existing Actus database (seed_rows or the
// three CRM tables). No website data is ever duplicated: listing and
// single-item reads go straight to the source database plus its
// custom_cols / custom_values rows.

import { parseDbKey } from "../crm-server";
import { CRM_COLS } from "../seed";
import { slugifyLabel } from "./tokens";
import type { FieldGroup, PostItem, PostType, QueryFilter, WebsiteTemplate } from "./types";
import { isPuckData } from "./types";
import type { ActusDb } from "../db";


export function slugify(text: string): string {
  return slugifyLabel(text);
}

/**
 * Databases a PUBLIC post type may point at (security review
 * high 7). A public type serves its Active rows on the public
 * site, so the source must be a content database, never an
 * operational one: pointing a type at hr:employees exposed pay
 * rate, email, and phone. Non-public types may still view any
 * database inside the admin. Adding a database here is a
 * deliberate decision that its rows are safe to publish.
 */
export const PUBLIC_POST_TYPE_DB_KEYS = new Set([
  "website:pages",
  "website:posts",
  "website:testimonials",
  "website:faqs",
  "website:offers",
  "website:case-studies",
  "website:portfolio",
  "website:locations",
  "website:store-products",
  "website:categories",
  "website:tags",
  "hr:job-postings",
  "crm:referrals-and-reviews",
]);

export function isPublicPostTypeDbKey(dbKey: string): boolean {
  return PUBLIC_POST_TYPE_DB_KEYS.has(dbKey);
}

// ---- Seed-table readers (website:post-types / field-groups / templates) ----

type SeedRow = { id: string; cells: unknown[] };

async function readSeedTable(db: ActusDb, key: string): Promise<{ cols: [string, string?][]; rows: SeedRow[] }> {
  const dbRow = await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(key) as { cols: string } | undefined;
  if (!dbRow) return { cols: [], rows: [] };
  const cols = JSON.parse(dbRow.cols) as [string, string?][];
  const rows = await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC").all(key) as {
    id: string;
    cells: string;
  }[];
  return { cols, rows: rows.map((r) => ({ id: r.id, cells: JSON.parse(r.cells) as unknown[] })) };
}

function colIndex(cols: [string, string?][], label: string): number {
  return cols.findIndex((c) => c[0].toLowerCase() === label.toLowerCase());
}

export async function loadPostTypes(db: ActusDb): Promise<PostType[]> {
  const { cols, rows } = await readSeedTable(db, "website:post-types");
  const i = {
    label: colIndex(cols, "Post type"),
    dbKey: colIndex(cols, "Database"),
    slug: colIndex(cols, "Slug pattern"),
    pub: colIndex(cols, "Public"),
    tpl: colIndex(cols, "Single template"),
    schema: colIndex(cols, "Schema"),
    settings: colIndex(cols, "Settings"),
  };
  return rows.map((r) => ({
    id: r.id,
    label: String(r.cells[i.label + 1] ?? r.id),
    dbKey: String(r.cells[i.dbKey + 1] ?? ""),
    slugPattern: String(r.cells[i.slug + 1] ?? "/:slug"),
    public: String(r.cells[i.pub + 1] ?? "Yes").toLowerCase() !== "no",
    singleTemplateId: (r.cells[i.tpl + 1] as string) || null,
    schema: (r.cells[i.schema + 1] as string) || null,
    settings: (() => {
      try { return JSON.parse(String(r.cells[i.settings + 1] ?? "{}")) as PostType["settings"]; }
      catch { return {}; }
    })(),
  }));
}

export async function loadFieldGroups(db: ActusDb): Promise<FieldGroup[]> {
  const { cols, rows } = await readSeedTable(db, "website:field-groups");
  const i = { name: colIndex(cols, "Group"), pt: colIndex(cols, "Post type"), fields: colIndex(cols, "Fields") };
  return rows.map((r) => {
    let fields: FieldGroup["fields"] = [];
    try {
      const parsed = JSON.parse(String(r.cells[i.fields + 1] ?? "[]")) as unknown;
      if (Array.isArray(parsed)) fields = parsed as FieldGroup["fields"];
    } catch {
      fields = [];
    }
    return { id: r.id, name: String(r.cells[i.name + 1] ?? r.id), postTypeId: String(r.cells[i.pt + 1] ?? ""), fields };
  });
}

export async function loadTemplates(db: ActusDb): Promise<WebsiteTemplate[]> {
  const { cols, rows } = await readSeedTable(db, "website:templates");
  const i = { name: colIndex(cols, "Template"), kind: colIndex(cols, "Kind"), pt: colIndex(cols, "Post type"), puck: colIndex(cols, "Body") };
  const out: WebsiteTemplate[] = [];
  for (const r of rows) {
    let puck: unknown = null;
    try {
      puck = JSON.parse(String(r.cells[i.puck + 1] ?? ""));
    } catch {
      puck = null;
    }
    if (!isPuckData(puck)) continue;
    const kind = String(r.cells[i.kind + 1] ?? "").toLowerCase();
    out.push({
      id: r.id,
      name: String(r.cells[i.name + 1] ?? r.id),
      kind: kind === "archive" ? "archive" : "single",
      postTypeId: String(r.cells[i.pt + 1] ?? ""),
      puck,
    });
  }
  return out;
}

export async function getPostType(db: ActusDb, ref: string): Promise<PostType | null> {
  const all = await loadPostTypes(db);
  return all.find((p) => p.id === ref || p.dbKey === ref) ?? null;
}

// Match a post type by the first segment of its slug pattern, so the
// public route /site/jobs resolves the Jobs post type (/jobs/:slug)
// without exposing the wc-* id in the URL. Falls back to the id.
export async function getPostTypeByPathSegment(db: ActusDb, segment: string): Promise<PostType | null> {
  const all = await loadPostTypes(db);
  return (
    all.find((p) => p.slugPattern.split("/").filter(Boolean)[0] === segment) ??
    all.find((p) => p.id === segment) ??
    null
  );
}

export async function listDatabases(db: ActusDb): Promise<{ key: string; label: string; module: string }[]> {
  const out = [
    { key: "crm:deals", label: "Deals", module: "crm" },
    { key: "crm:contacts", label: "Contacts", module: "crm" },
    { key: "crm:companies", label: "Companies", module: "crm" },
  ];
  const rows = await db.prepare("SELECT key, module FROM seed_dbs ORDER BY key ASC").all() as { key: string; module: string }[];
  for (const r of rows) {
    const sub = r.key.slice(r.key.indexOf(":") + 1);
    out.push({ key: r.key, label: sub.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()), module: r.module });
  }
  return out;
}

// ---- Relation markers ----
// "@co:co1" (company), "@ct:ct1" (contact), "@dl:d1" (deal),
// "@sb:<module>:<key>:<id>" (seeded row). Resolves to the record title.
export async function resolveMarker(db: ActusDb, marker: string): Promise<{ name: string; dbKey: string; rowId: string } | null> {
  if (typeof marker !== "string" || !marker.startsWith("@")) return null;
  const parts = marker.slice(1).split(":");
  if (parts[0] === "co" || parts[0] === "ct" || parts[0] === "dl") {
    const table = parts[0] === "co" ? "companies" : parts[0] === "ct" ? "contacts" : "deals";
    const row = await db.prepare("SELECT data FROM crm_records WHERE db = ? AND id = ?").get(table, parts[1]) as
      | { data: string }
      | undefined;
    if (!row) return null;
    const rec = JSON.parse(row.data) as { name?: string };
    return { name: String(rec.name ?? parts[1]), dbKey: "crm:" + table, rowId: parts[1] };
  }
  if (parts[0] === "sb" && parts.length === 4) {
    const dbKey = parts[1] + ":" + parts[2];
    const row = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get(dbKey, parts[3]) as
      | { cells: string }
      | undefined;
    if (!row) return null;
    const cells = JSON.parse(row.cells) as unknown[];
    return { name: String(cells[1] ?? parts[3]), dbKey, rowId: parts[3] };
  }
  return null;
}

// Public URL of a related record when its database is itself a post
// type; otherwise null (the token renders the name with no link).
export async function relatedUrl(db: ActusDb, marker: string): Promise<string | null> {
  const rel = await resolveMarker(db, marker);
  if (!rel) return null;
  const pt = (await loadPostTypes(db)).find((p) => p.dbKey === rel.dbKey);
  if (!pt) return null;
  const item = await getPostItemById(db, pt, rel.rowId);
  return item ? item.url : null;
}

// ---- Source rows for a post type ----

type SourceRow = { id: string; cells: unknown[]; meta: PostItem["meta"] };

async function sourceRows(db: ActusDb, postType: PostType): Promise<{ cols: [string, string?][]; rows: SourceRow[] }> {
  const parsed = await parseDbKey(db, postType.dbKey);
  if (!parsed) return { cols: [], rows: [] };
  // One bounded meta query for the whole source (F38), not one per row.
  const metaRows = await db
    .prepare("SELECT row_id, created_at, created_by, updated_at, updated_by FROM record_meta WHERE db_key = ?")
    .all(postType.dbKey)
    .catch(() => []) as { row_id: string; created_at: string; created_by: string; updated_at: string; updated_by: string }[];
  const metaById = new Map(metaRows.map((m) => [m.row_id, m]));
  const metaOf = async (rowId: string): Promise<PostItem["meta"]> => {
    const m = metaById.get(rowId);
    return m
      ? { createdAt: m.created_at, createdBy: m.created_by, updatedAt: m.updated_at, updatedBy: m.updated_by }
      : { createdAt: "", createdBy: "", updatedAt: "", updatedBy: "" };
  };
  if (parsed.kind === "crm") {
    const recs = await db.prepare("SELECT id, data FROM crm_records WHERE db = ? ORDER BY position ASC").all(parsed.db) as {
      id: string;
      data: string;
    }[];
    // CRM columns as pseudo seed-cols so the item builder below is shared.
    const cols: [string, string?][] = CRM_COLS[parsed.db].map((c) => [c.label, c.type] as [string, string?]);
    return {
      cols,
      rows: await Promise.all(
        recs.map(async (r) => {
          const rec = JSON.parse(r.data) as Record<string, unknown>;
          const cells: unknown[] = [r.id, ...CRM_COLS[parsed.db].map((c) => rec[c.id] ?? "")];
          return { id: r.id, cells, meta: await metaOf(r.id) };
        })
      ),
    };
  }
  const { cols, rows } = await readSeedTable(db, parsed.key);
  return { cols, rows: await Promise.all(rows.map(async (r) => ({ ...r, meta: await metaOf(r.id) }))) };
}

export async function buildPostItem(
  db: ActusDb,
  postType: PostType,
  cols: [string, string?][],
  row: SourceRow,
  customCols: { col_id: string; label: string; type: string; options: string | null; target: string | null }[],
  customByRow: Record<string, Record<string, unknown>>
): Promise<PostItem> {
  const cells = row.cells;
  // Title: first base column. A relation marker there (e.g. the
  // testimonials DB titles by company) resolves to the company name.
  const rawTitle = String(cells[1] ?? row.id);
  const titleMarker = await resolveMarker(db, rawTitle);
  const title = titleMarker ? titleMarker.name : rawTitle;
  const dateIdx = cols.findIndex((c) => c[1] === "date");
  const statusIdx = cols.findIndex((c) => c[1] === "chip");
  const date = dateIdx >= 0 ? String(cells[dateIdx + 1] ?? "") || null : null;
  const status = statusIdx >= 0 ? String(cells[statusIdx + 1] ?? "") || null : null;
  const fields: Record<string, unknown> = {};
  const display: Record<string, unknown> = {};
  for (let i = 0; i < cols.length; i++) {
    const c = cols[i];
    const key = slugifyLabel(c[0]);
    const v = cells[i + 1];
    fields[key] = v;
    const m = typeof v === "string" ? await resolveMarker(db, v) : null;
    display[key] = m ? m.name : v;
  }
  const rowCustom = customByRow[row.id] ?? {};
  for (const c of customCols) {
    const v = rowCustom[c.col_id];
    fields[c.col_id] = v ?? "";
    fields[slugifyLabel(c.label)] = v ?? "";
    if (c.type === "relation" && typeof v === "string" && v.startsWith("@")) {
      const m = await resolveMarker(db, v);
      display[c.col_id] = m ? m.name : v;
    } else {
      display[c.col_id] = v ?? "";
    }
    display[slugifyLabel(c.label)] = display[c.col_id];
  }
  const storedSlug = String(fields.slug ?? fields.path ?? "").replace(/^\/+|\/+$/g, "");
  const slug = (storedSlug ? storedSlug.split("/").pop() : slugify(title)) || row.id;
  const url = storedSlug.includes("/")
    ? "/" + storedSlug
    : postType.slugPattern.includes(":slug")
      ? postType.slugPattern.replace(":slug", slug)
      : postType.slugPattern.replace(/\/?$/, "") + "/" + slug;
  return {
    id: row.id,
    dbKey: postType.dbKey,
    postTypeId: postType.id,
    title,
    slug,
    url,
    date,
    author: row.meta.createdBy || null,
    status,
    fields,
    display,
    meta: row.meta,
  };
}

async function customColsFor(db: ActusDb, dbKey: string) {
  const cols = await db.prepare("SELECT col_id, label, type, options, target FROM custom_cols WHERE db_key = ? ORDER BY position ASC").all(dbKey) as {
    col_id: string;
    label: string;
    type: string;
    options: string | null;
    target: string | null;
  }[];
  const vals = await db.prepare("SELECT col_id, row_id, value FROM custom_values WHERE db_key = ?").all(dbKey) as {
    col_id: string;
    row_id: string;
    value: string | null;
  }[];
  const byRow: Record<string, Record<string, unknown>> = {};
  for (const v of vals) {
    let parsed: unknown = "";
    try {
      parsed = v.value == null ? "" : JSON.parse(v.value);
    } catch {
      parsed = v.value ?? "";
    }
    (byRow[v.row_id] = byRow[v.row_id] || {})[v.col_id] = parsed;
  }
  return { cols, byRow };
}

export async function listPostItems(db: ActusDb, postType: PostType, filter: QueryFilter = {}): Promise<{ items: PostItem[]; total: number }> {
  const { cols, rows } = await sourceRows(db, postType);
  const { cols: customCols, byRow } = await customColsFor(db, postType.dbKey);
  const deptIdx = cols.findIndex((c) => /^(department|category)$/i.test(c[0]));
  const locIdx = cols.findIndex((c) => /^(location|tags?)$/i.test(c[0]));
  const statusIdx = cols.findIndex((c) => c[1] === "chip");
  let items = await Promise.all(rows.map((r) => buildPostItem(db, postType, cols, r, customCols, byRow)));
  const match = (item: PostItem, row: SourceRow): boolean => {
    if (filter.category) {
      const cat = deptIdx >= 0 ? String(row.cells[deptIdx + 1] ?? "") : "";
      const st = statusIdx >= 0 ? String(row.cells[statusIdx + 1] ?? "") : "";
      if (cat !== filter.category && st !== filter.category) return false;
    }
    if (filter.tag) {
      const tag = locIdx >= 0 ? String(row.cells[locIdx + 1] ?? "") : "";
      if (tag !== filter.tag) return false;
    }
    if (filter.status && item.status !== filter.status) return false;
    if (filter.author && item.author !== filter.author) return false;
    if (filter.dateFrom && item.date && item.date < filter.dateFrom) return false;
    if (filter.dateTo && item.date && item.date > filter.dateTo) return false;
    if (filter.search) {
      const hay = [item.title, ...Object.values(item.display).map((v) => (typeof v === "string" ? v : ""))].join(" ").toLowerCase();
      if (!hay.includes(filter.search.toLowerCase())) return false;
    }
    if (filter.field) {
      for (const [colId, want] of Object.entries(filter.field)) {
        const got = item.fields[colId];
        const gotStr = Array.isArray(got) ? got.join(", ") : String(got ?? "");
        if (gotStr !== want) return false;
      }
    }
    return true;
  };
  const kept: PostItem[] = [];
  rows.forEach((r, i) => {
    if (match(items[i], r)) kept.push(items[i]);
  });
  items = kept;
  const total = items.length;
  // Newest first by the first date column, then source order.
  items.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
  const offset = filter.offset ?? 0;
  const limit = filter.limit ?? items.length;
  return { items: items.slice(offset, offset + limit), total };
}

export const PUBLIC_POST_STATUSES = new Set(["Published", "Live", "Open", "Active", "Review", "In progress", "In stock"]);
/** F09: missing visibility denies. A row with no public status is
 *  internal until an owner publishes it. */
export function isPublicPostItem(item: PostItem): boolean {
  return item.status != null && item.status !== "" && PUBLIC_POST_STATUSES.has(item.status);
}
const PRIVATE_FIELD = /(body|content|preview|token|password|secret|design|customcss|entity|site|internal|private|salary|routing|account)/i;
/** Declared public fields only: when the caller names the public
 *  field set (field-group columns), everything else is dropped. */
export function publicPostFields(item: PostItem, allowed?: string[]): Record<string, unknown> {
  const entries = Object.entries(item.display).filter(([k]) => !PRIVATE_FIELD.test(k));
  if (!allowed) return Object.fromEntries(entries);
  const keep = new Set(allowed);
  return Object.fromEntries(entries.filter(([k]) => keep.has(k)));
}
export async function getPostItemBySlug(db: ActusDb, postType: PostType, slug: string): Promise<PostItem | null> {
  const { items } = await listPostItems(db, postType, { limit: 10000 });
  const want = slug.replace(/^\/+|\/+$/g, "");
  return items.find((i) => i.slug === want || i.id === want || String(i.fields.slug ?? "").replace(/^\/+|\/+$/g, "") === want || String(i.fields.path ?? "").replace(/^\/+|\/+$/g, "") === want) ?? null;
}

export async function getPostItemById(db: ActusDb, postType: PostType, id: string): Promise<PostItem | null> {
  const { cols, rows } = await sourceRows(db, postType);
  const { cols: customCols, byRow } = await customColsFor(db, postType.dbKey);
  const row = rows.find((r) => r.id === id);
  return row ? await buildPostItem(db, postType, cols, row, customCols, byRow) : null;
}

// Distinct values for the filterable-grid filter controls.
export async function listingFacets(db: ActusDb, postType: PostType): Promise<{ categories: string[]; tags: string[]; statuses: string[] }> {
  const { cols, rows } = await sourceRows(db, postType);
  const deptIdx = cols.findIndex((c) => /^(department|category)$/i.test(c[0]));
  const locIdx = cols.findIndex((c) => /^(location|tags?)$/i.test(c[0]));
  const statusIdx = cols.findIndex((c) => c[1] === "chip");
  const uniq = (vals: string[]) => [...new Set(vals.filter(Boolean))].sort();
  return {
    categories: uniq(rows.map((r) => (deptIdx >= 0 ? String(r.cells[deptIdx + 1] ?? "") : ""))),
    tags: uniq(rows.map((r) => (locIdx >= 0 ? String(r.cells[locIdx + 1] ?? "") : ""))),
    statuses: uniq(rows.map((r) => (statusIdx >= 0 ? String(r.cells[statusIdx + 1] ?? "") : ""))),
  };
}

// Resolve the related records of one item for token context:
// {{related.<colId>.name}} / {{related.<colId>.url}}.
export async function relatedForItem(db: ActusDb, item: PostItem): Promise<Record<string, { name: string; url: string | null }>> {
  const out: Record<string, { name: string; url: string | null }> = {};
  for (const [key, v] of Object.entries(item.fields)) {
    if (typeof v === "string" && v.startsWith("@")) {
      const rel = await resolveMarker(db, v);
      if (rel) out[key] = { name: rel.name, url: await relatedUrl(db, v) };
    }
  }
  return out;
}

// Hiring-organization name for JobPosting JSON-LD: the CRM company typed
// "Own business", else "Actus".
export async function businessName(db: ActusDb): Promise<string> {
  try {
    const rows = await db.prepare("SELECT data FROM crm_records WHERE db = 'companies'").all() as { data: string }[];
    for (const r of rows) {
      const rec = JSON.parse(r.data) as { name?: string; type?: string };
      if (rec.type === "Own business" && rec.name) return String(rec.name);
    }
  } catch {
    // No companies table yet.
  }
  return "Actus";
}
