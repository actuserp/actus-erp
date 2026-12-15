// Website builder storage, MCP tokens, and the AI change log (builder E).
//
// The website lives in seed databases under the `website:` module, one row
// per page/post/template/media item, with the Puck JSON body stored as a
// JSON string in the row's Body column. The visual editor (builder A),
// the built-in AI, and outside AI tools over MCP/REST all edit the same
// rows, so work never gets trapped in one tool.
//
// STORAGE INTERFACE (the contract other builders code against):
//   website:pages     cols [Page, Slug, Status, Template, Updated, Body]
//                     cells [id, title, slug, "Draft"|"Published", templateId, updatedDate, puckJson]
//   website:posts     cols [Post, Slug, Status, Category, Published, Body]
//                     cells [id, title, slug, "Draft"|"Published", category, publishDate, puckJson]
//   website:templates cols [Template, Description, Updated, Body]
//                     cells [id, name, description, updatedDate, puckJson]
//   website:media     cols [File, URL, Alt text, Size, Uploaded]
//                     cells [id, filename, url, altText, sizeBytes, uploadedDate]
//   website:seo       cols [Target, Type, SEO title, Meta description, Keyphrase, Schema]
//                     cells ["seo-"+targetId, targetId, "page"|"post", seoTitle, metaDescription, keyphrase, schemaJson]
//   website:mcp-tokens cols [Token, Scopes, Publish, Created, Token hash]
//                     cells [id, name, "pages,posts,...", "Yes"|"No", createdDate, sha256Hex]
//                     The hash is one-way: the raw token is shown once at
//                     creation and never stored anywhere.
//   website:ai-change-log cols [Connection, Tool, Target, Change, When]
//                     cells [id, connectionName, tool, targetId, changeSummary, isoTimestamp]
//
// Puck JSON: { content: [...blocks], root: { props: {...} }, zones?: {...} }.
// Only the shape is validated here (content array, root.props object);
// block types come from the block library (builder A). A body that fails
// validation is refused, never stored half-parsed.
//
// Draft-first: create/update always produce Drafts. publish_page needs a
// token with publish permission. Posts have no publish_page equivalent on
// MCP, so update_post accepts a status change only from a token with
// publish permission; without it a status change is refused.
//
// Page versions hook: when a `website:page-versions` database exists
// (builder A owns it), every update snapshots the previous Puck body there
// before overwriting, so an AI change can be restored. Expected columns:
// [Target, Kind, Body, Actor, When]. When the database does not exist the
// hook is a no-op and never blocks the write.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import path from "node:path";
import { insertMeta, localToday, touchMeta } from "./crm-server";
import { uploadToStorageUnique } from "./uploads";
import { withPreservedEntityCell } from "./website/admin";
import { redactSecretText } from "./integration-secrets";
import { validatePuckDataStrict } from "./website/puck-data";
import type { ActusDb } from "./db";


export const WEBSITE_PAGE_DB = "website:pages";
export const WEBSITE_POST_DB = "website:posts";
export const WEBSITE_TEMPLATE_DB = "website:templates";
export const WEBSITE_MEDIA_DB = "website:media";
export const WEBSITE_SEO_DB = "website:seo";
export const WEBSITE_TOKEN_DB = "website:mcp-tokens";
export const WEBSITE_LOG_DB = "website:ai-change-log";
// Builder A owns this database when it lands; until then the version hook
// below is a no-op. Columns the hook writes: [Target, Kind, Body, Actor, When].
export const WEBSITE_VERSION_DB = "website:page-versions";

export const WEBSITE_SCOPES = ["read", "pages", "posts", "media", "seo", "social"] as const;
export type WebsiteScope = (typeof WEBSITE_SCOPES)[number];

export type WebsiteStatus = "Draft" | "Published";

export type PuckData = {
  content: unknown[];
  root: { props: Record<string, unknown> };
  zones?: Record<string, unknown[]>;
};

export type WebsitePage = {
  id: string;
  title: string;
  slug: string;
  status: WebsiteStatus;
  template: string;
  updated: string;
  site?: string;
  entity?: string;
  revision?: string;
  body: PuckData;
};

export type WebsitePost = {
  id: string;
  title: string;
  slug: string;
  status: WebsiteStatus;
  category: string;
  published: string;
  site?: string;
  entity?: string;
  revision?: string;
  body: PuckData;
};

export type WebsiteTemplate = {
  id: string;
  name: string;
  description: string;
  updated: string;
  body: PuckData;
};

export type WebsiteMedia = {
  id: string;
  filename: string;
  url: string;
  /** Same as url for images, "" for other files, so lists can show a thumbnail. */
  thumbnailUrl: string;
  alt: string;
  size: number;
  uploaded: string;
};

export type WebsiteSeo = {
  target: string;
  type: "page" | "post";
  title: string;
  description: string;
  keyphrase: string;
  schema: Record<string, unknown> | null;
  exists: boolean;
};

export type McpTokenAuth = {
  tokenId: string;
  name: string;
  scopes: WebsiteScope[];
  canPublish: boolean;
  /** Business tag the token belongs to, for scoped log rows. */
  entity?: string;
};

export type McpTokenDisplay = {
  id: string;
  name: string;
  scopes: WebsiteScope[];
  canPublish: boolean;
  created: string;
  entity: string;
  ownerName: string;
  ownerEmail: string;
};

export type McpTokenOwner = { userId: string; name: string; email: string; role: string; entities: string[] };

export type AiChangeLogEntry = {
  id: string;
  connection: string;
  tool: string;
  target: string;
  change: string;
  when: string;
};

export class WebsiteHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// Map a thrown error to a JSON error response for the REST routes.
// WebsiteHttpError carries its status; anything else is a 500.
export function websiteErrorResponse(err: unknown): Response {
  if (err instanceof WebsiteHttpError) {
    return Response.json({ error: err.message }, { status: err.status });
  }
  console.error("[website]", redactSecretText(err instanceof Error ? err.message : String(err)));
  return Response.json({ error: "internal error" }, { status: 500 });
}

// ---- Puck JSON ----

export function emptyPuckData(title: string): PuckData {
  return { content: [], root: { props: { title } } };
}

// A body must be an object with a content array and a root object carrying
// props. Anything else is refused before it can reach storage.
export function validatePuckData(value: unknown): PuckData {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new WebsiteHttpError(400, "body must be Puck JSON: an object with content and root.");
  }
  const v = value as Record<string, unknown>;
  if (!Array.isArray(v.content)) {
    throw new WebsiteHttpError(400, "Puck JSON needs a content array of blocks.");
  }
  if (!v.root || typeof v.root !== "object" || Array.isArray(v.root)) {
    throw new WebsiteHttpError(400, "Puck JSON needs a root object.");
  }
  const root = v.root as Record<string, unknown>;
  if (!root.props || typeof root.props !== "object" || Array.isArray(root.props)) {
    throw new WebsiteHttpError(400, "Puck JSON root needs a props object.");
  }
  if (v.zones !== undefined && (typeof v.zones !== "object" || Array.isArray(v.zones) || v.zones === null)) {
    throw new WebsiteHttpError(400, "Puck JSON zones, when present, must be an object.");
  }
  // Saves refuse unknown or malformed blocks explicitly (Builder PR1)
  // instead of silently discarding them on the next read.
  const strict = validatePuckDataStrict(value);
  if (strict.errors.length) throw new WebsiteHttpError(400, strict.errors.join(" "));
  return value as PuckData;
}

function parsePuckCell(cell: unknown, id: string): PuckData {
  if (typeof cell !== "string" || !cell) return emptyPuckData("");
  try {
    return validatePuckData(JSON.parse(cell) as unknown);
  } catch {
    // Tolerate legacy bodies (builder F's { blocks: [...] } format and
    // empty G rows): the MCP list/get readers must not crash the whole
    // listing over one row. Those rows report an empty Puck body; their
    // content still renders through F's own blog/content paths.
    return emptyPuckData("");
  }
}

// ---- Seed-row helpers (cells arrays, position order, record_meta) ----

type SeedRow = { id: string; cells: unknown[] };

async function readSeedRows(db: ActusDb, dbKey: string): Promise<SeedRow[]> {
  const rows = await db
    .prepare("SELECT id, cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC")
    .all(dbKey) as { id: string; cells: string }[];
  return rows.map((r) => ({ id: r.id, cells: JSON.parse(r.cells) as unknown[] }));
}

/** Rows belonging to one business (blank tag reads as the default). */
export async function readSeedRowsForEntity(db: ActusDb, dbKey: string, entity?: string | null): Promise<SeedRow[]> {
  const rows = await readSeedRows(db, dbKey);
  if (!entity) return rows;
  const colsRow = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(dbKey)) as
    | { cols: string }
    | undefined;
  if (!colsRow) return rows;
  const cols = JSON.parse(colsRow.cols) as [string, string?][];
  const idx = cols.findIndex((c) => c[0] === "Entity");
  if (idx < 0) return rows;
  return rows.filter((r) => (String(r.cells[idx + 1] ?? "").trim() || "Entity 1") === entity);
}

async function nextPosition(db: ActusDb, dbKey: string): Promise<number> {
  const row = await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(dbKey) as {
    m: number;
  };
  return row.m + 1;
}

async function insertSeedRow(db: ActusDb, dbKey: string, id: string, cells: unknown[]): Promise<void> {
  cells = await withPreservedEntityCell(db, dbKey, cells, null);
  await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
    dbKey,
    id,
    JSON.stringify(cells),
    await nextPosition(db, dbKey)
  );
  await insertMeta(db, dbKey, id, localToday(), "Ron Burgundy");
}

async function updateSeedRow(db: ActusDb, dbKey: string, id: string, cells: unknown[]): Promise<void> {
  const existing = (await readSeedRows(db, dbKey)).find((r) => r.id === id);
  cells = await withPreservedEntityCell(db, dbKey, cells, existing?.cells ?? null);
  await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(JSON.stringify(cells), dbKey, id);
  await touchMeta(db, dbKey, id, "Ron Burgundy");
}

/** Patch only named columns of one row, preserving every other cell
 *  including Site and Entity ownership (F04). */
async function patchSeedRowByLabel(
  db: ActusDb,
  dbKey: string,
  id: string,
  patch: Record<string, unknown>
): Promise<void> {
  const colsRow = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(dbKey)) as
    | { cols: string }
    | undefined;
  const existing = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get(dbKey, id)) as
    | { cells: string }
    | undefined;
  if (!colsRow || !existing) throw new WebsiteHttpError(404, "not found");
  const cols = (JSON.parse(colsRow.cols) as [string, string?][]).map((c) => c[0]);
  const cells = JSON.parse(existing.cells) as unknown[];
  for (const [label, value] of Object.entries(patch)) {
    const i = cols.indexOf(label);
    if (i >= 0) cells[i + 1] = value;
  }
  await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(JSON.stringify(cells), dbKey, id);
  await touchMeta(db, dbKey, id, "Ron Burgundy");
}

function entityOfCells(dbKey: string, cells: unknown[]): string {
  // Entity is the last ownership cell on pages and posts; blank is Entity 1.
  const idx = dbKey === WEBSITE_PAGE_DB ? 14 : dbKey === WEBSITE_POST_DB ? 16 : -1;
  return String((idx >= 0 ? cells[idx] : "") ?? "").trim() || "Entity 1";
}

function assertAuthEntity(auth: McpTokenAuth, entity: string): void {
  const mine = String(auth.entity ?? "").trim() || "Entity 1";
  if (mine !== entity) throw new WebsiteHttpError(403, "You do not have access to that business.");
}

async function deleteSeedRow(db: ActusDb, dbKey: string, id: string): Promise<void> {
  await db.prepare("DELETE FROM seed_rows WHERE db_key = ? AND id = ?").run(dbKey, id);
  await db.prepare("DELETE FROM custom_values WHERE db_key = ? AND row_id = ?").run(dbKey, id);
  await db.prepare("DELETE FROM record_meta WHERE db_key = ? AND row_id = ?").run(dbKey, id);
}

async function withTx<T>(db: ActusDb, fn: () => Promise<T>): Promise<T> {
  await db.exec("BEGIN");
  try {
    const out = await fn();
    await db.exec("COMMIT");
    return out;
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
}

function newId(prefix: string): string {
  return prefix + Date.now().toString(36) + "-" + randomBytes(3).toString("hex");
}

// ---- Slugs ----

const SLUG_RE = /^\/[a-z0-9\-\/]*[a-z0-9\-]$/;
export function validateSlug(slug: unknown): string {
  if (typeof slug !== "string" || !slug) throw new WebsiteHttpError(400, "slug is required, e.g. /about.");
  const s = slug.trim().toLowerCase();
  if (s !== "/" && !SLUG_RE.test(s)) {
    throw new WebsiteHttpError(400, "slug must start with / and use only lowercase letters, numbers, - and /.");
  }
  if (s.includes("//")) throw new WebsiteHttpError(400, "slug must not contain //.");
  return s;
}

/** Slug uniqueness is per site and business (F13): the same slug on
 *  another site or business is a different page, not a collision. */
async function assertSlugFree(
  db: ActusDb,
  dbKey: string,
  slug: string,
  exceptId?: string,
  entity?: string,
  site?: string
): Promise<void> {
  const siteIdx = dbKey === WEBSITE_PAGE_DB ? 8 : 15;
  for (const row of await readSeedRows(db, dbKey)) {
    if (row.id === exceptId || String(row.cells[2] ?? "") !== slug) continue;
    if (entity && entityOfCells(dbKey, row.cells) !== entity) continue;
    if (site !== undefined && String(row.cells[siteIdx] ?? "") !== site) continue;
    throw new WebsiteHttpError(409, "slug " + slug + " is already used by another " + (dbKey === WEBSITE_PAGE_DB ? "page" : "post") + " on this site.");
  }
}

// ---- Pages ----

function pageFromRow(row: SeedRow): WebsitePage {
  return {
    id: row.id,
    title: String(row.cells[1] ?? ""),
    slug: String(row.cells[2] ?? ""),
    status: (row.cells[3] ?? "Draft") as WebsiteStatus,
    template: String(row.cells[6] ?? ""),
    updated: String(row.cells[7] ?? ""),
    site: String(row.cells[8] ?? ""),
    entity: entityOfCells(WEBSITE_PAGE_DB, row.cells),
    body: parsePuckCell(row.cells[4], row.id),
  };
}

function pageCells(p: WebsitePage, entity = ""): unknown[] {
  // Columns: Page, Slug, Status, Body, Preview token, Template,
  // Updated, Site, Publish at, Unpublish at, Author, Category,
  // Type, Entity. The Entity cell is the owning business; leaving
  // it blank stranded MCP-created pages in Entity 1.
  return [p.id, p.title, p.slug, p.status, JSON.stringify(p.body), "", p.template, p.updated, "", "", "", "", "", "Page", entity];
}

export async function listPages(db: ActusDb, entity?: string | null): Promise<WebsitePage[]> {
  return (await readSeedRowsForEntity(db, WEBSITE_PAGE_DB, entity)).map(pageFromRow);
}

export async function getPage(db: ActusDb, id: string, entity?: string | null): Promise<WebsitePage> {
  const row = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ? AND id = ?").get(WEBSITE_PAGE_DB, id)) as
    | { id: string; cells: string }
    | undefined;
  if (!row) throw new WebsiteHttpError(404, "no page " + id + ".");
  const cells = JSON.parse(row.cells) as unknown[];
  if (entity && entityOfCells(WEBSITE_PAGE_DB, cells) !== entity) {
    throw new WebsiteHttpError(403, "You do not have access to that business.");
  }
  return pageFromRow({ id: row.id, cells });
}

export async function createPage(
  db: ActusDb,
  input: { title: string; slug: string; templateId?: string; body?: unknown; site?: string },
  auth: McpTokenAuth
): Promise<WebsitePage> {
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title) throw new WebsiteHttpError(400, "title is required.");
  const slug = validateSlug(input.slug);
  let body: PuckData;
  if (input.body !== undefined) {
    body = validatePuckData(input.body);
  } else if (input.templateId) {
    body = (await getTemplate(db, input.templateId)).body;
  } else {
    body = emptyPuckData(title);
  }
  const templateId = typeof input.templateId === "string" ? input.templateId : "";
  const entity = String(auth.entity ?? "").trim() || "Entity 1";
  const site = typeof input.site === "string" ? input.site.trim() : "";
  return await withTx(db, async () => {
    await assertSlugFree(db, WEBSITE_PAGE_DB, slug, undefined, entity, site);
    const page: WebsitePage = {
      id: newId("wpg-"),
      title,
      slug,
      status: "Draft",
      template: templateId,
      updated: localToday(),
      body,
    };
    const cells = pageCells(page, entity);
    cells[8] = site;
    await insertSeedRow(db, WEBSITE_PAGE_DB, page.id, cells);
    await logAiChange(db, auth, "create_page", page.id, "Created draft page \"" + title + "\" (" + slug + ").");
    return page;
  });
}

export async function updatePage(
  db: ActusDb,
  id: string,
  input: { title?: string; slug?: string; body?: unknown },
  auth: McpTokenAuth
): Promise<WebsitePage> {
  const existing = await getPage(db, id);
  assertAuthEntity(auth, existing.entity ?? "Entity 1");
  const title = input.title === undefined ? existing.title : input.title.trim();
  if (!title) throw new WebsiteHttpError(400, "title must not be empty.");
  const slug = input.slug === undefined ? existing.slug : validateSlug(input.slug);
  const body = input.body === undefined ? existing.body : validatePuckData(input.body);
  return await withTx(db, async () => {
    await assertSlugFree(db, WEBSITE_PAGE_DB, slug, id, existing.entity, existing.site ?? "");
    await maybeSnapshotPageVersion(db, "page", id, existing.body, auth.name);
    const updated: WebsitePage = { ...existing, title, slug, body, updated: localToday() };
    const patch: Record<string, unknown> = { Updated: updated.updated };
    if (input.title !== undefined) patch.Page = title;
    if (input.slug !== undefined) patch.Slug = slug;
    if (input.body !== undefined) patch.Body = JSON.stringify(body);
    await patchSeedRowByLabel(db, WEBSITE_PAGE_DB, id, patch);
    await logAiChange(db, auth, "update_page", id, "Updated draft page \"" + title + "\" (" + slug + "); still a draft.");
    return updated;
  });
}

export async function publishPage(db: ActusDb, id: string, auth: McpTokenAuth): Promise<WebsitePage> {
  if (!auth.canPublish) {
    throw new WebsiteHttpError(
      403,
      "Token \"" + auth.name + "\" is draft-only. Publishing needs a token with publish permission."
    );
  }
  const existing = await getPage(db, id);
  assertAuthEntity(auth, existing.entity ?? "Entity 1");
  return await withTx(db, async () => {
    await maybeSnapshotPageVersion(db, "page", id, existing.body, auth.name);
    const published: WebsitePage = { ...existing, status: "Published", updated: localToday() };
    await patchSeedRowByLabel(db, WEBSITE_PAGE_DB, id, { Status: "Published", Updated: published.updated });
    await logAiChange(db, auth, "publish_page", id, "Published page \"" + published.title + "\" (" + published.slug + ").");
    return published;
  });
}

// ---- Posts ----

function postFromRow(row: SeedRow): WebsitePost {
  return {
    id: row.id,
    title: String(row.cells[1] ?? ""),
    slug: String(row.cells[2] ?? ""),
    status: (row.cells[5] ?? "Draft") as WebsiteStatus,
    category: String(row.cells[6] ?? ""),
    published: String(row.cells[11] ?? ""),
    site: String(row.cells[15] ?? ""),
    entity: entityOfCells(WEBSITE_POST_DB, row.cells),
    body: parsePuckCell(row.cells[9], row.id),
  };
}

function postCells(p: WebsitePost, entity = ""): unknown[] {
  return [p.id, p.title, p.slug, "", "", p.status, p.category, "", "", JSON.stringify(p.body), "", p.published, "", "", "", "", entity];
}

export async function listPosts(db: ActusDb, entity?: string | null): Promise<WebsitePost[]> {
  return (await readSeedRowsForEntity(db, WEBSITE_POST_DB, entity)).map(postFromRow);
}

export async function getPost(db: ActusDb, id: string, entity?: string | null): Promise<WebsitePost> {
  const row = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ? AND id = ?").get(WEBSITE_POST_DB, id)) as
    | { id: string; cells: string }
    | undefined;
  if (!row) throw new WebsiteHttpError(404, "no post " + id + ".");
  const cells = JSON.parse(row.cells) as unknown[];
  if (entity && entityOfCells(WEBSITE_POST_DB, cells) !== entity) {
    throw new WebsiteHttpError(403, "You do not have access to that business.");
  }
  return postFromRow({ id: row.id, cells });
}

export async function createPost(
  db: ActusDb,
  input: { title: string; slug: string; category?: string; body?: unknown; site?: string },
  auth: McpTokenAuth
): Promise<WebsitePost> {
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title) throw new WebsiteHttpError(400, "title is required.");
  const slug = validateSlug(input.slug);
  const body = input.body === undefined ? emptyPuckData(title) : validatePuckData(input.body);
  const category = typeof input.category === "string" ? input.category.trim() : "";
  const entity = String(auth.entity ?? "").trim() || "Entity 1";
  const site = typeof input.site === "string" ? input.site.trim() : "";
  return await withTx(db, async () => {
    await assertSlugFree(db, WEBSITE_POST_DB, slug, undefined, entity, site);
    const post: WebsitePost = {
      id: newId("wpo-"),
      title,
      slug,
      status: "Draft",
      category,
      published: "",
      body,
    };
    const cells = postCells(post, entity);
    cells[15] = site;
    await insertSeedRow(db, WEBSITE_POST_DB, post.id, cells);
    await logAiChange(db, auth, "create_post", post.id, "Created draft post \"" + title + "\" (" + slug + ").");
    return post;
  });
}

export async function updatePost(
  db: ActusDb,
  id: string,
  input: { title?: string; slug?: string; category?: string; body?: unknown; status?: string },
  auth: McpTokenAuth
): Promise<WebsitePost> {
  const existing = await getPost(db, id);
  assertAuthEntity(auth, existing.entity ?? "Entity 1");
  const title = input.title === undefined ? existing.title : input.title.trim();
  if (!title) throw new WebsiteHttpError(400, "title must not be empty.");
  const slug = input.slug === undefined ? existing.slug : validateSlug(input.slug);
  const body = input.body === undefined ? existing.body : validatePuckData(input.body);
  const category = input.category === undefined ? existing.category : input.category.trim();
  let status = existing.status;
  if (input.status !== undefined) {
    if (input.status !== "Draft" && input.status !== "Published") {
      throw new WebsiteHttpError(400, "status must be Draft or Published.");
    }
    if (!auth.canPublish) {
      throw new WebsiteHttpError(
        403,
        "Token \"" + auth.name + "\" is draft-only. Changing a post to " + input.status + " needs a token with publish permission."
      );
    }
    status = input.status;
  }
  return await withTx(db, async () => {
    await assertSlugFree(db, WEBSITE_POST_DB, slug, id, existing.entity, existing.site ?? "");
    await maybeSnapshotPageVersion(db, "post", id, existing.body, auth.name);
    const updated: WebsitePost = {
      ...existing,
      title,
      slug,
      category,
      body,
      status,
      published: status === "Published" && !existing.published ? localToday() : existing.published,
    };
    const patch: Record<string, unknown> = {};
    if (input.title !== undefined) patch.Post = title;
    if (input.slug !== undefined) patch.Slug = slug;
    if (input.category !== undefined) patch.Category = category;
    if (input.body !== undefined) patch.Body = JSON.stringify(body);
    if (input.status !== undefined) {
      patch.Status = status;
      patch.Published = updated.published;
    }
    await patchSeedRowByLabel(db, WEBSITE_POST_DB, id, patch);
    await logAiChange(
      db,
      auth,
      "update_post",
      id,
      "Updated post \"" + title + "\" (" + slug + "); status " + status + "."
    );
    return { ...updated };
  });
}

export async function publishPost(db: ActusDb, id: string, auth: McpTokenAuth): Promise<WebsitePost> {
  if (!auth.canPublish) {
    throw new WebsiteHttpError(
      403,
      "Token \"" + auth.name + "\" is draft-only. Publishing needs a token with publish permission."
    );
  }
  const existing = await getPost(db, id);
  assertAuthEntity(auth, existing.entity ?? "Entity 1");
  return await withTx(db, async () => {
    await maybeSnapshotPageVersion(db, "post", id, existing.body, auth.name);
    const published: WebsitePost = {
      ...existing,
      status: "Published",
      published: existing.published || localToday(),
    };
    await patchSeedRowByLabel(db, WEBSITE_POST_DB, id, { Status: "Published", Published: published.published });
    await logAiChange(db, auth, "publish_post", id, "Published post \"" + published.title + "\" (" + published.slug + ").");
    return published;
  });
}

// ---- Templates ----

function templateFromRow(row: SeedRow): WebsiteTemplate {
  return {
    id: row.id,
    name: String(row.cells[1] ?? ""),
    description: String(row.cells[2] ?? ""),
    updated: String(row.cells[5] ?? ""),
    body: parsePuckCell(row.cells[6], row.id),
  };
}

export async function listTemplates(db: ActusDb, entity?: string | null): Promise<WebsiteTemplate[]> {
  const rows = await readSeedRows(db, WEBSITE_TEMPLATE_DB);
  return rows
    .filter((r) => !entity || !r.cells[7] || String(r.cells[7]) === entity)
    .map(templateFromRow);
}

export async function getTemplate(db: ActusDb, id: string): Promise<WebsiteTemplate> {
  const row = (await readSeedRows(db, WEBSITE_TEMPLATE_DB)).find((r) => r.id === id);
  if (!row) throw new WebsiteHttpError(404, "no template " + id + ".");
  return templateFromRow(row);
}

// ---- Media ----

function mediaFromRow(row: SeedRow): WebsiteMedia {
  return {
    id: row.id,
    filename: String(row.cells[1] ?? ""),
    url: String(row.cells[7] ?? ""),
    thumbnailUrl: /\.(png|jpe?g|gif|webp|svg|avif)(\?.*)?$/i.test(String(row.cells[7] ?? "")) ? String(row.cells[7] ?? "") : "",
    alt: String(row.cells[4] ?? ""),
    size: Number(row.cells[6] ?? 0) || 0,
    uploaded: String(row.cells[8] ?? ""),
  };
}

export async function listMedia(db: ActusDb, entity?: string | null): Promise<WebsiteMedia[]> {
  return (await readSeedRowsForEntity(db, WEBSITE_MEDIA_DB, entity)).map(mediaFromRow);
}

const MEDIA_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".avif", ".pdf", ".mp4", ".webm", ".mov", ".mp3", ".wav"]);
const MAX_MEDIA_BYTES = 10 * 1024 * 1024;

export async function uploadWebsiteMedia(
  db: ActusDb,
  input: { filename: string; bytes: Buffer; alt?: string },
  auth: McpTokenAuth
): Promise<WebsiteMedia> {
  const raw = typeof input.filename === "string" ? input.filename.trim() : "";
  if (!raw || raw !== path.basename(raw) || raw === "." || raw === "..") {
    throw new WebsiteHttpError(400, "filename must be a bare file name, e.g. hero.jpg.");
  }
  const ext = path.extname(raw).toLowerCase();
  if (!MEDIA_EXTS.has(ext)) {
    throw new WebsiteHttpError(400, "unsupported file type " + (ext || "(none)") + "; images, PDF, video, and audio only.");
  }
  if (input.bytes.length > MAX_MEDIA_BYTES) {
    throw new WebsiteHttpError(400, "file is over the 10 MB limit.");
  }
  if (input.bytes.length === 0) throw new WebsiteHttpError(400, "file is empty.");
  const safe = raw.replace(/[^A-Za-z0-9._-]/g, "_");
  // Store the bytes in Supabase Storage, de-duplicating the name the
  // same way the old disk upload did (-1, -2, ...). The media row is
  // only written after the upload succeeds, so a failed upload leaves
  // no orphan row.
  const name = await uploadToStorageUnique(safe, input.bytes);
  const media: WebsiteMedia = {
    id: newId("wmd-"),
    filename: name,
    url: "/api/uploads/" + encodeURIComponent(name),
    thumbnailUrl: /\.(png|jpe?g|gif|webp|svg|avif)$/i.test(name) ? "/api/uploads/" + encodeURIComponent(name) : "",
    alt: typeof input.alt === "string" ? input.alt.trim() : "",
    size: input.bytes.length,
    uploaded: localToday(),
  };
  await withTx(db, async () => {
    await insertSeedRow(db, WEBSITE_MEDIA_DB, media.id, [media.id, media.filename, media.url, "", media.alt, "", media.size, media.url, media.uploaded, String(auth.entity ?? "").trim() || "Entity 1"]);
    await logAiChange(db, auth, "upload_media", media.id, "Uploaded " + name + " (" + media.size + " bytes).");
  });
  return media;
}

// ---- SEO ----

export async function getSeo(db: ActusDb, targetId: string, entity?: string | null): Promise<WebsiteSeo> {
  let targetTitle = "";
  if (entity) {
    // Authorize the target first; a foreign target refuses even when
    // an SEO row exists for it.
    let authorized = false;
    for (const load of [getPage, getPost]) {
      try {
        await load(db, targetId, entity);
        authorized = true;
        break;
      } catch (err) {
        if (err instanceof WebsiteHttpError && err.status === 403) throw err;
      }
    }
    if (!authorized) {
      // SEO targets also live in marketing pages, jobs, and projects.
      for (const dbKey of ["marketing:website-pages", "hr:job-postings", "projects:projects", "hr:employees", "purchasing:products-and-stock"]) {
        const row = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get(dbKey, targetId)) as
          | { cells: string }
          | undefined;
        if (!row) continue;
        const colsRow = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(dbKey)) as
          | { cols: string }
          | undefined;
        const cols = colsRow ? (JSON.parse(colsRow.cols) as [string, string?][]).map((c) => c[0]) : [];
        const idx = cols.indexOf("Entity");
        const cells = JSON.parse(row.cells) as unknown[];
        const owner = idx >= 0 ? String(cells[idx + 1] ?? "").trim() || "Entity 1" : "Entity 1";
        if (owner !== entity) throw new WebsiteHttpError(403, "You do not have access to that business.");
        targetTitle = String(cells[1] ?? "");
        authorized = true;
        break;
      }
    }
    if (!authorized) throw new WebsiteHttpError(404, "no page or post " + targetId + ".");
  }
  const rows = await readSeedRows(db, WEBSITE_SEO_DB);
  const row = rows.find((r) => String(r.cells[1] ?? "") === targetId);
  if (row) {
    let schema: Record<string, unknown> | null = null;
    const raw = String(row.cells[6] ?? "");
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) schema = parsed as Record<string, unknown>;
      } catch {
        schema = null;
      }
    }
    return {
      target: targetId,
      type: (row.cells[2] ?? "page") as "page" | "post",
      title: String(row.cells[3] ?? ""),
      description: String(row.cells[4] ?? ""),
      keyphrase: String(row.cells[5] ?? ""),
      schema,
      exists: true,
    };
  }
  // No SEO row yet: fall back to the page/post title so get_seo is useful
  // before anything was set. exists:false tells the caller these are defaults.
  let title = "";
  let type: "page" | "post" = "page";
  try {
    title = (await getPage(db, targetId, entity)).title;
  } catch (err) {
    if (err instanceof WebsiteHttpError && err.status === 403) throw err;
    try {
      title = (await getPost(db, targetId, entity)).title;
      type = "post";
    } catch {
      if (!targetTitle) throw new WebsiteHttpError(404, "no page or post " + targetId + " to get SEO for.");
      title = targetTitle;
    }
  }
  return { target: targetId, type, title, description: "", keyphrase: "", schema: null, exists: false };
}

export async function updateSeo(
  db: ActusDb,
  targetId: string,
  input: { title?: string; description?: string; keyphrase?: string; schema?: unknown },
  auth: McpTokenAuth
): Promise<WebsiteSeo> {
  // The target must be a real page or post; its type is recorded on the row.
  let type: "page" | "post";
  const entity = String(auth.entity ?? "").trim() || "Entity 1";
  try {
    await getPage(db, targetId, entity);
    type = "page";
  } catch (err) {
    if (err instanceof WebsiteHttpError && err.status === 403) throw err;
    await getPost(db, targetId, entity);
    type = "post";
  }
  const current = await getSeo(db, targetId, entity);
  const title = input.title === undefined ? current.title : String(input.title);
  const description = input.description === undefined ? current.description : String(input.description);
  const keyphrase = input.keyphrase === undefined ? current.keyphrase : String(input.keyphrase);
  let schemaJson = "";
  if (input.schema !== undefined) {
    if (input.schema === null) {
      schemaJson = "";
    } else if (typeof input.schema === "string") {
      let parsed: unknown;
      try {
        parsed = JSON.parse(input.schema);
      } catch {
        throw new WebsiteHttpError(400, "schema must be a JSON object, e.g. {\"@type\": \"Article\"}.");
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new WebsiteHttpError(400, "schema must be a JSON object, e.g. {\"@type\": \"Article\"}.");
      }
      schemaJson = JSON.stringify(parsed);
    } else if (typeof input.schema === "object" && !Array.isArray(input.schema)) {
      schemaJson = JSON.stringify(input.schema);
    } else {
      throw new WebsiteHttpError(400, "schema must be a JSON object, e.g. {\"@type\": \"Article\"}.");
    }
  } else if (current.schema) {
    schemaJson = JSON.stringify(current.schema);
  }
  const id = "seo-" + targetId;
  return await withTx(db, async () => {
    const cells: unknown[] = [id, targetId, type, title, description, keyphrase, schemaJson];
    const existing = (await readSeedRows(db, WEBSITE_SEO_DB)).find((r) => r.id === id);
    if (existing) await updateSeedRow(db, WEBSITE_SEO_DB, id, cells);
    else await insertSeedRow(db, WEBSITE_SEO_DB, id, cells);
    await logAiChange(db, auth, "update_seo", targetId, "Updated SEO for " + type + " " + targetId + " (title \"" + title + "\").");
    return await getSeo(db, targetId, entity);
  });
}

// ---- MCP tokens ----
//
// A token is `actus_mcp_` + 24 random bytes, base64url. Only its SHA-256
// hash is stored (last column of website:mcp-tokens); the raw token is
// returned once at creation and never again. Validation compares hashes
// in constant time. A token carries scopes (which sections it may write:
// pages, posts, media, seo, social) and a publish flag (draft-only or publish).
// There is no expiry: revoke by deleting the row.

export function hashToken(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

function generateRawToken(): string {
  return "actus_mcp_" + randomBytes(24).toString("base64url");
}

function parseScopes(csv: string): WebsiteScope[] {
  return String(csv || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s): s is WebsiteScope => (WEBSITE_SCOPES as readonly string[]).includes(s));
}

function tokenRowToDisplay(row: SeedRow): McpTokenDisplay {
  return {
    id: row.id,
    name: String(row.cells[1] ?? ""),
    scopes: parseScopes(String(row.cells[2] ?? "")),
    canPublish: String(row.cells[3] ?? "") === "Yes",
    created: String(row.cells[4] ?? ""),
    entity: String(row.cells[6] ?? "Entity 1") || "Entity 1",
    ownerEmail: String(row.cells[7] ?? ""),
    ownerName: String(row.cells[8] ?? ""),
  };
}

/** Grant rule (audit Batch 1): an issuer may only grant what their own
 *  role holds, for a business they are assigned to. Publish and social
 *  are Admin grants; a Manager may mint draft-only website tokens;
 *  every other role mints nothing. */
export function assertMcpGrant(owner: McpTokenOwner, entity: string, scopes: string[], canPublish: boolean): void {
  if (!owner.entities.includes(entity)) {
    throw new WebsiteHttpError(403, "You do not have access to that business.");
  }
  if (owner.role !== "Admin" && owner.role !== "Manager") {
    throw new WebsiteHttpError(403, "Only an Admin or Manager can create MCP tokens.");
  }
  if (canPublish && owner.role !== "Admin") {
    throw new WebsiteHttpError(403, "Only an Admin can grant publish permission.");
  }
  if (scopes.includes("social") && owner.role !== "Admin") {
    throw new WebsiteHttpError(403, "Only an Admin can grant the social scope.");
  }
}

export async function listMcpTokens(
  db: ActusDb,
  viewer?: { role: string; email: string; entities: string[] }
): Promise<McpTokenDisplay[]> {
  const all = (await readSeedRows(db, WEBSITE_TOKEN_DB)).map(tokenRowToDisplay);
  if (!viewer) return all;
  // Admins see their businesses' tokens; anyone else sees only tokens
  // they own. Legacy ownerless tokens show to Admins so they can be
  // revoked and reissued under an owner.
  return all.filter((t) =>
    viewer.role === "Admin"
      ? viewer.entities.includes(t.entity)
      : t.ownerEmail !== "" && t.ownerEmail === viewer.email && viewer.entities.includes(t.entity)
  );
}

export async function createMcpToken(
  db: ActusDb,
  input: { name: string; scopes: string[]; canPublish: boolean; entity?: string; owner?: McpTokenOwner }
): Promise<McpTokenDisplay & { token: string }> {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) throw new WebsiteHttpError(400, "name is required, e.g. Claude Desktop.");
  const scopes = (Array.isArray(input.scopes) ? input.scopes : []).filter((s): s is WebsiteScope =>
    (WEBSITE_SCOPES as readonly string[]).includes(s)
  );
  if (scopes.length === 0) throw new WebsiteHttpError(400, "pick at least one scope: read, pages, posts, media, seo, social.");
  const entity = typeof input.entity === "string" && input.entity ? input.entity : "Entity 1";
  if (input.owner) assertMcpGrant(input.owner, entity, scopes, input.canPublish === true);
  const raw = generateRawToken();
  const token: McpTokenDisplay & { token: string } = {
    id: newId("we-tok-"),
    name,
    scopes,
    canPublish: input.canPublish === true,
    created: localToday(),
    entity,
    ownerEmail: input.owner?.email ?? "",
    ownerName: input.owner?.name ?? "",
    token: raw,
  };
  await withTx(db, async () => {
    await insertSeedRow(db, WEBSITE_TOKEN_DB, token.id, [
      token.id,
      token.name,
      token.scopes.join(","),
      token.canPublish ? "Yes" : "No",
      token.created,
      hashToken(raw),
      entity,
      token.ownerEmail,
      token.ownerName,
      input.owner?.userId ?? "",
    ]);
  });
  return token;
}

export async function revokeMcpToken(
  db: ActusDb,
  id: string,
  actor?: { role: string; email: string; entities: string[] }
): Promise<void> {
  const row = (await readSeedRows(db, WEBSITE_TOKEN_DB)).find((r) => r.id === id);
  if (!row) throw new WebsiteHttpError(404, "no token " + id + ".");
  if (actor) {
    const display = tokenRowToDisplay(row);
    const own = display.ownerEmail !== "" && display.ownerEmail === actor.email;
    const admin = actor.role === "Admin" && actor.entities.includes(display.entity);
    if (!own && !admin) throw new WebsiteHttpError(403, "You can only revoke your own tokens.");
  }
  await withTx(db, async () => await deleteSeedRow(db, WEBSITE_TOKEN_DB, id));
}

/** A token dies with its owner's access: deactivated, unassigned from
 *  the business, or demoted below the grant all stop validation.
 *  Legacy ownerless tokens (minted before Batch 1) still validate so
 *  an upgrade does not break a working connection; Admins see them
 *  in the list and can revoke and reissue under an owner. */
async function tokenOwnerStillAuthorized(db: ActusDb, display: McpTokenDisplay): Promise<boolean> {
  if (!display.ownerEmail && !display.ownerName) return true;
  try {
    const users = await readSeedRows(db, "users:users");
    const owner = users.find((r) => {
      const cells = r.cells.map((c) => String(c ?? ""));
      return cells.includes(display.ownerEmail) || (display.ownerName !== "" && cells[1] === display.ownerName);
    });
    if (!owner) return false;
    const role = String(owner.cells[2] ?? "");
    const status = String(owner.cells[4] ?? "");
    if (status !== "Active") return false;
    if (display.canPublish && role !== "Admin") return false;
    if (display.scopes.includes("social") && role !== "Admin") return false;
    if (role !== "Admin" && role !== "Manager") return false;
    const accessRows = await readSeedRows(db, "users:entity-access");
    const access = accessRows.find((r) => String(r.cells[1] ?? "") === String(owner.cells[1] ?? ""));
    if (!access) return display.entity === "Entity 1";
    const entities = String(access.cells[2] ?? "").split(",").map((e) => e.trim()).filter(Boolean);
    return entities.includes(display.entity);
  } catch {
    return false;
  }
}

// Validate a raw Bearer token against the stored hashes. Returns the auth
// context, or null when the token is missing or unknown. Read-only: it
// never writes, so validating on every request is safe.
export async function validateMcpToken(db: ActusDb, raw: string | null | undefined): Promise<McpTokenAuth | null> {
  if (!raw || typeof raw !== "string") return null;
  const want = Buffer.from(hashToken(raw), "utf8");
  for (const row of await readSeedRows(db, WEBSITE_TOKEN_DB)) {
    const have = Buffer.from(String(row.cells[5] ?? ""), "utf8");
    if (have.length === want.length && timingSafeEqual(have, want)) {
      const display = tokenRowToDisplay(row);
      if (!(await tokenOwnerStillAuthorized(db, display))) return null;
      return { tokenId: display.id, name: display.name, scopes: display.scopes, canPublish: display.canPublish, entity: display.entity };
    }
  }
  return null;
}

export function parseBearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

// ---- Auth for the REST routes ----

// Throws WebsiteHttpError(401) when no token is sent, 401 when it is
// unknown, and 403 when it lacks the scope (or publish permission).
export async function requireWebsiteAuth(db: ActusDb, request: Request, scope: WebsiteScope | "publish"): Promise<McpTokenAuth> {
  const raw = parseBearerToken(request);
  if (!raw) {
    throw new WebsiteHttpError(401, "This operation needs an MCP token: send Authorization: Bearer <token>.");
  }
  const auth = await validateMcpToken(db, raw);
  if (!auth) {
    throw new WebsiteHttpError(401, "Unknown MCP token. Create one in Settings, MCP tokens, and try again.");
  }
  if (scope === "publish") {
    if (!auth.canPublish) {
      throw new WebsiteHttpError(403, "Token \"" + auth.name + "\" is draft-only; publishing needs a token with publish permission.");
    }
  } else if (!auth.scopes.includes(scope)) {
    throw new WebsiteHttpError(403, "Token \"" + auth.name + "\" does not have the \"" + scope + "\" scope.");
  }
  return auth;
}

// ---- Auth for the local admin website routes ----
//
// The admin website routes (settings, publish, backup, revisions,
// preview mint, templates, menus, redirects, comment moderation) are
// called by the local admin UI running in the browser on this computer,
// and that UI holds no token: there is no sign-in until module 11, and
// no client code anywhere sends an Authorization header. Requiring a
// Bearer <redacted> token on those routes would break the admin UI outright
// (the record-panel Publish button, the preview-link button, the template
// importer, comment moderation, and the backup download link all call
// these routes with no token today).
//
// So these routes accept EITHER a valid Bearer <redacted> token (same scopes
// as requireWebsiteAuth; scope "any" means any valid token, for admin
// surfaces that have no scope in the token model) OR a same-origin browser
// request: Origin and/or Referer whose host matches the request Host.
// A page on another origin cannot forge those headers (the browser sets
// them), so a malicious website visited while Actus runs locally cannot
// drive these routes cross-site; plain unauthenticated calls (curl with
// no token and no matching Origin/Referer) get 401.
//
// LIMITS, stated plainly: this is CSRF-grade protection, not full
// authentication. It does not stop a non-browser client that sets headers
// freely (curl can forge Origin/Referer), it does not distinguish the
// admin UI from the public site (both share one origin; there is no
// sign-in until module 11), and it does not cover the generic
// /api/seed-rows/cell write route, which the editor uses today and which
// can write the same website rows without any token. Real per-user auth
// still needs module 11 plus a lockdown of that generic write route.

// True when the request carries an Origin and/or Referer header and every
// one present matches the request Host. At least one must be present:
// a headerless call (plain curl, a server-side fetch like the middleware
// redirects lookup) is not a browser UI request and does not pass.
export function isSameOriginBrowserRequest(request: Request): boolean {
  const host = request.headers.get("host");
  if (!host) return false;
  let seen = false;
  for (const name of ["origin", "referer"] as const) {
    const value = request.headers.get(name);
    if (!value) continue;
    seen = true;
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return false;
    }
    if (url.host !== host) return false;
  }
  return seen;
}

export type WebsiteAdminAuth = { via: "token" | "session"; editor: import("./website/access").WebsiteEditor };

// F01: admin website routes need a verified editor identity: a
// signed-in profile assigned to the business, or an MCP grant for
// that business. Same-origin headers alone prove nothing and are no
// longer accepted. A Bearer <redacted> token present but unknown fails closed.
export async function requireWebsiteAdminAuth(
  db: ActusDb,
  request: Request,
  scope: WebsiteScope | "publish" | "any"
): Promise<WebsiteAdminAuth> {
  const { requireWebsiteEditor } = await import("./website/access");
  const editor = await requireWebsiteEditor(db, request, {
    scope: scope === "publish" ? "any" : scope,
    publish: scope === "publish",
  });
  return { via: editor.via, editor };
}

// ---- Auth for the MCP tools ----
//
// The route handler validates the Bearer token and passes the result to
// the MCP transport as authInfo, so tool handlers see it as
// extra.authInfo. Shape: { token, clientId, scopes, extra } per the SDK's
// AuthInfo. The raw token is never carried in authInfo: token/clientId
// are the token row id.
export type WebsiteAuthInfo = {
  token: string;
  clientId: string;
  scopes: string[];
  extra: { tokenId: string; name: string; canPublish: boolean; entity?: string; invalidToken?: boolean };
};

export async function buildAuthInfo(db: ActusDb, request: Request): Promise<WebsiteAuthInfo | undefined> {
  const raw = parseBearerToken(request);
  if (!raw) return undefined;
  const auth = await validateMcpToken(db, raw);
  if (!auth) {
    // Present but unknown: keep the distinction so the tool can say
    // "invalid token" instead of "missing token".
    return { token: "", clientId: "", scopes: [], extra: { tokenId: "", name: "", canPublish: false, invalidToken: true } };
  }
  return {
    token: auth.tokenId,
    clientId: auth.tokenId,
    scopes: [...auth.scopes, ...(auth.canPublish ? ["publish"] : [])],
    extra: { tokenId: auth.tokenId, name: auth.name, canPublish: auth.canPublish, entity: auth.entity ?? "" },
  };
}

// Read the auth context out of a tool handler's `extra`. Throws a plain
// Error: the MCP server turns it into an isError tool result with this
// message, so the calling AI sees exactly why it was refused.
export function requireMcpAuth(extra: { authInfo?: unknown } | undefined, scope: WebsiteScope | "publish"): McpTokenAuth {
  const info = (extra?.authInfo ?? undefined) as WebsiteAuthInfo | undefined;
  if (!info) {
    throw new Error(
      "This write tool requires a valid MCP token. Create one in Actus (Settings, MCP tokens), then connect with Authorization: Bearer <token>."
    );
  }
  if (info.extra?.invalidToken) {
    throw new Error("Unknown MCP token. Create a new one in Actus (Settings, MCP tokens) and try again.");
  }
  const auth: McpTokenAuth = {
    tokenId: info.extra.tokenId,
    name: info.extra.name,
    scopes: info.scopes.filter((s): s is WebsiteScope => (WEBSITE_SCOPES as readonly string[]).includes(s)),
    canPublish: info.extra.canPublish === true,
    entity: info.extra.entity ?? "",
  };
  if (scope === "publish") {
    if (!auth.canPublish) {
      throw new Error("Token \"" + auth.name + "\" is draft-only. Publishing needs a token with publish permission.");
    }
  } else if (!auth.scopes.includes(scope)) {
    throw new Error("Token \"" + auth.name + "\" does not have the \"" + scope + "\" scope.");
  }
  return auth;
}

// ---- AI change log + page-version hook ----

export async function listAiChangeLog(db: ActusDb): Promise<AiChangeLogEntry[]> {
  return (await readSeedRows(db, WEBSITE_LOG_DB)).map((row) => ({
    id: row.id,
    connection: String(row.cells[1] ?? ""),
    tool: String(row.cells[2] ?? ""),
    target: String(row.cells[3] ?? ""),
    change: String(row.cells[4] ?? ""),
    when: String(row.cells[5] ?? ""),
  }));
}

// Every write tool logs its change. Call inside the same transaction as
// the write, so a failed write leaves no log row behind.
export async function logAiChange(db: ActusDb, auth: McpTokenAuth, tool: string, target: string, change: string): Promise<void> {
  const id = newId("we-log-");
  await insertSeedRow(db, WEBSITE_LOG_DB, id, [id, auth.name, tool, target, change, new Date().toISOString(), auth.entity ?? ""]);
}

// Snapshot the previous Puck body into website:page-versions, when that
// database exists. Builder A owns the versions database and the restore
// UI; until it lands this is a no-op. A hook failure never fails the
// write it snapshots: it is caught and swallowed here on purpose.
export async function maybeSnapshotPageVersion(
  db: ActusDb,
  kind: "page" | "post",
  targetId: string,
  previousBody: PuckData,
  actor: string
): Promise<void> {
  try {
    const exists = await db.prepare("SELECT key FROM seed_dbs WHERE key = ?").get(WEBSITE_VERSION_DB) as { key: string } | undefined;
    if (!exists) return;
    const id = newId("we-ver-");
    await insertSeedRow(db, WEBSITE_VERSION_DB, id, [id, kind, targetId, new Date().toISOString(), "", JSON.stringify(previousBody), actor, ""]);
  } catch {
    // Versions are best-effort until builder A lands the database and
    // the restore UI; the page write itself must not fail over it.
  }
}
