// Website builder (builder F): content rules shared by the API routes,
// the public site renderer and the admin UI.
// Features: 1 revisions, 2 scheduling, 4 bulk actions, 5 duplicate,
// 9 trash/restore, 10 site-wide search, 12 table of contents, 14 embeds,
// 15 related posts, 29 form-to-CRM, 30 conditional logic.

import crypto from "node:crypto";
import {
  listSeedRows, listSeedRowMetadata, getSeedRow, insertSeedRow, updateSeedRow, setSeedCell,
  patchSeedCells, ensureWebsiteTables,
} from "./store";
import { entityTag, isPublicContent, rowBelongsToSite, type SiteRecord, type WebsiteEditor } from "./access";
import { WEBSITE_DBS, newWfId, type ContentKind, type PageContent, type RevisionRow, type SearchHit, type WebsiteBlock } from "./types";
import type { ActusDb } from "../db";
import { enqueueOutboxEvent, ensureOutboxTables, type OutboxEventInput } from "../event-outbox";


// ---- Scheduling (feature 2) ----
// A page/post is live when its status is Published or Scheduled AND the
// current time is inside [publish_at, unpublish_at). Draft and Trashed
// are never live. The public renderer calls this on every render, so a
// scheduled item flips live (or disappears) without an editor visit.

export function isLiveNow(status: string, publishAt: string, unpublishAt: string, now = new Date()): boolean {
  return isPublicContent({ status, publishAt, unpublishAt }, now);
}

// ---- Revisions (feature 1) ----
// Revisions are rows in website:page-versions (wf-* ids), one per saved
// version, holding the full page content JSON as a snapshot. Builder A
// owns the editor's page-versions; this is the documented fallback the
// task asked for when A is unreachable: same table, same row shape, so
// either side can read the other's rows. See INTERFACES.md.

export async function listRevisions(db: ActusDb, pageId: string): Promise<RevisionRow[]> {
  // Keyed revision read (F38): only this page's version rows leave the
  // database, matched on the Page cell in SQL.
  const def = await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(WEBSITE_DBS.versions) as
    | { cols: string }
    | undefined;
  if (!def) return [];
  const cols = (JSON.parse(def.cols) as [string, string?][]).map((c) => c[0]);
  const pageIdx = cols.indexOf("Page");
  const rows = pageIdx >= 0
    ? await db
        .prepare(`SELECT id, cells FROM seed_rows WHERE db_key = ? AND cells::jsonb ->> ${pageIdx + 1} = ? ORDER BY position ASC`)
        .all(WEBSITE_DBS.versions, pageId) as { id: string; cells: string }[]
    : [];
  const get = (cells: unknown[], label: string) => {
    const i = cols.indexOf(label);
    return i < 0 ? "" : String(cells[i + 1] ?? "");
  };
  return rows
    .map((r) => {
      const cells = JSON.parse(r.cells) as unknown[];
      let snapshot: PageContent = { blocks: [] };
      try { snapshot = JSON.parse(get(cells, "Body") || get(cells, "Snapshot")) as PageContent; } catch { /* keep empty */ }
      return {
        id: r.id,
        pageId: get(cells, "Page"),
        version: get(cells, "Version"),
        created: get(cells, "Created"),
        author: get(cells, "Author"),
        snapshot,
        note: get(cells, "Note"),
      };
    })
    .sort((a, b) => a.version.localeCompare(b.version));
}

export async function createRevision(db: ActusDb, pageId: string, content: PageContent, author: string, note: string): Promise<RevisionRow> {
  const existing = await listRevisions(db, pageId);
  const version = `v${existing.length + 1}`;
  const id = newWfId("v");
  const today = new Date().toISOString().slice(0, 10);
  await insertSeedRow(db, WEBSITE_DBS.versions, [id, version, pageId, today, "", JSON.stringify(content), author, note], author);
  return { id, pageId, version, created: today, author, snapshot: content, note };
}

/** Restore a revision: writes its snapshot back onto the page and records
 *  a new revision for the pre-restore content, so a restore is itself
 *  undoable (visual restore, feature 1). */
export async function restoreRevision(db: ActusDb, revisionId: string, author = "Ron Burgundy"): Promise<PageContent | null> {
  const rev = await getSeedRow(db, WEBSITE_DBS.versions, revisionId);
  if (!rev) return null;
  const pageId = rev.get("Page");
  const page = await getSeedRow(db, WEBSITE_DBS.pages, pageId);
  if (!page) return null;
  let snapshot: PageContent = { blocks: [] };
  try { snapshot = JSON.parse(rev.get("Body") || rev.get("Snapshot")) as PageContent; } catch { return null; }
  const current = page.get("Body") || page.get("Content");
  if (current) {
    try { await createRevision(db, pageId, JSON.parse(current) as PageContent, author, `Before restoring ${rev.get("Version")}`); } catch { /* ignore */ }
  }
  await patchSeedCells(db, WEBSITE_DBS.pages, pageId, { Body: JSON.stringify(snapshot) }, author);
  return snapshot;
}

// ---- Duplicate / trash / bulk (features 5, 9, 4) ----

const KIND_KEY: Record<ContentKind, string> = { pages: WEBSITE_DBS.pages, posts: WEBSITE_DBS.posts };

export async function duplicateItem(db: ActusDb, kind: ContentKind, id: string): Promise<string | null> {
  const row = await getSeedRow(db, KIND_KEY[kind], id);
  if (!row) return null;
  const table = await listSeedRowMetadata(db, KIND_KEY[kind]);
  const titleIdx = Math.max(table.cols.indexOf("Title"), table.cols.indexOf(kind === "pages" ? "Page" : "Post"));
  const slugIdx = table.cols.indexOf("Slug");
  const statusIdx = table.cols.indexOf("Status");
  const cells = row.cells.slice();
  const newId = newWfId(kind === "pages" ? "p" : "post");
  cells[0] = newId;
  // cells[0] is the row id; column i lives at cells[i + 1].
  if (titleIdx >= 0) cells[titleIdx + 1] = `Copy of ${String(cells[titleIdx + 1])}`;
  if (slugIdx >= 0) {
    const base = `${String(cells[slugIdx + 1])}-copy`;
    const taken = new Set(table.rows.map((r) => r.get("Slug")));
    let slug = base;
    let n = 2;
    while (taken.has(slug)) slug = `${base}-${n++}`;
    cells[slugIdx + 1] = slug;
  }
  if (statusIdx >= 0) cells[statusIdx + 1] = "Draft";
  const previewIdx = table.cols.indexOf("Preview token");
  if (previewIdx >= 0) cells[previewIdx + 1] = "";
  await insertSeedRow(db, KIND_KEY[kind], cells);
  return newId;
}

export async function trashItem(db: ActusDb, kind: ContentKind, id: string): Promise<boolean> {
  return await setSeedCell(db, KIND_KEY[kind], id, "Status", "Trashed");
}

export async function restoreItem(db: ActusDb, kind: ContentKind, id: string): Promise<boolean> {
  return await setSeedCell(db, KIND_KEY[kind], id, "Status", "Draft");
}

export type BulkAction = "publish" | "trash" | "restore" | "categorize";

export async function bulkAction(
  db: ActusDb,
  kind: ContentKind,
  ids: string[],
  action: BulkAction,
  category?: string,
  editor?: WebsiteEditor
): Promise<{ done: number; missing: string[] }> {
  // F04: authorize every target first, then write in one transaction.
  // A foreign or missing id rolls the whole batch back: no partial
  // publish, trash, or categorize across businesses.
  const rows = [];
  const missing: string[] = [];
  for (const id of ids) {
    const row = await getSeedRow(db, KIND_KEY[kind], id);
    if (!row) { missing.push(id); continue; }
    if (editor && !editor.entities.includes(entityTag(row.get("Entity")))) {
      const err = new Error("You do not have access to that business.") as Error & { status: number };
      err.status = 403;
      throw err;
    }
    rows.push(row);
  }
  if (action === "publish" && editor && !editor.canPublish) {
    const err = new Error("Publishing needs an Admin or Manager.") as Error & { status: number };
    err.status = 403;
    throw err;
  }
  if (missing.length) return { done: 0, missing };
  await db.exec("BEGIN");
  try {
    for (const row of rows) {
      if (action === "publish") await patchSeedCells(db, KIND_KEY[kind], row.id, { Status: "Published" });
      else if (action === "trash") await patchSeedCells(db, KIND_KEY[kind], row.id, { Status: "Trashed" });
      else if (action === "restore") await patchSeedCells(db, KIND_KEY[kind], row.id, { Status: "Draft" });
      else if (action === "categorize" && category) await patchSeedCells(db, KIND_KEY[kind], row.id, { Category: category });
    }
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  return { done: rows.length, missing };
}

// ---- Site-wide admin search (feature 10) ----

export async function searchAll(
  db: ActusDb,
  query: string,
  opts: { entity?: string | null; site?: SiteRecord | null; publicOnly?: boolean } = {}
): Promise<SearchHit[]> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: SearchHit[] = [];
  const scan = async (dbKey: string, label: string, urlFor: (row: { id: string; get: (l: string) => string }) => string) => {
    // Metadata only (F38): titles and slugs match without loading
    // bodies, and preview tokens never enter a search response.
    const table = await listSeedRowMetadata(db, dbKey);
    for (const row of table.rows) {
      if (opts.entity && table.cols.includes("Entity") && entityTag(row.get("Entity")) !== opts.entity) continue;
      if (opts.site && (dbKey === WEBSITE_DBS.pages || dbKey === WEBSITE_DBS.posts)) {
        if (!rowBelongsToSite({ site: row.get("Site"), entity: row.get("Entity") }, opts.site)) continue;
      }
      if (opts.publicOnly) {
        const status = row.get("Status");
        const live = dbKey === WEBSITE_DBS.pages || dbKey === WEBSITE_DBS.posts
          ? isPublicContent({ status, publishAt: row.get("Publish at"), unpublishAt: row.get("Unpublish at") })
          : ["Published", "Live", "Open", "Active", "Review", "In progress", "In stock"].includes(status);
        if (!live) continue;
      }
      const hay = table.cols
        .filter((c) => c !== "Body" && c !== "Preview token")
        .map((c) => row.get(c))
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) continue;
      const title = row.get(table.cols[0]) || row.id;
      hits.push({ kind: label, dbKey, id: row.id, title, snippet: row.get("Slug") || row.get(table.cols[1] ?? table.cols[0]).slice(0, 120), url: urlFor(row) });
      if (hits.length >= 50) return;
    }
  };
  await scan(WEBSITE_DBS.pages, "Page", (r) => `/site/${r.get("Slug").replace(/^\/+/, "")}`);
  await scan(WEBSITE_DBS.posts, "Post", (r) => `/site/${r.get("Slug").replace(/^\/+/, "")}`);
  if (!opts.publicOnly) {
    await scan(WEBSITE_DBS.testimonials, "Testimonial", () => "/site");
    await scan(WEBSITE_DBS.faqs, "FAQ", () => "/site");
    await scan(WEBSITE_DBS.jobs, "Job", (r) => "/site/jobs");
    await scan(WEBSITE_DBS.products, "Product", () => "/site/products");
    await scan(WEBSITE_DBS.events, "Event", () => "/site/events");
    await scan(WEBSITE_DBS.caseStudies, "Case study", () => "/site/case-studies");
    await scan(WEBSITE_DBS.portfolio, "Portfolio", () => "/site/portfolio");
    await scan(WEBSITE_DBS.locations, "Location", () => "/site/locations");
  }
  return hits.slice(0, 50);
}

// ---- Related posts (feature 15) ----

export async function relatedPosts(db: ActusDb, postId: string, limit = 3): Promise<{ id: string; title: string; slug: string; excerpt: string }[]> {
  const table = await listSeedRowMetadata(db, WEBSITE_DBS.posts);
  const self = table.rows.find((r) => r.id === postId);
  if (!self) return [];
  const selfTags = new Set(self.get("Tags").split(",").map((t) => t.trim().toLowerCase()).filter(Boolean));
  const selfCat = self.get("Category");
  const scored = table.rows
    .filter((r) => r.id !== postId
      && entityTag(r.get("Entity")) === entityTag(self.get("Entity"))
      && r.get("Site") === self.get("Site")
      && isPublicContent({ status: r.get("Status"), publishAt: r.get("Publish at"), unpublishAt: r.get("Unpublish at") }))
    .map((r) => {
      const tags = r.get("Tags").split(",").map((t) => t.trim().toLowerCase());
      const shared = tags.filter((t) => selfTags.has(t)).length;
      return { row: r, score: shared * 2 + (r.get("Category") === selfCat ? 1 : 0) };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
  return scored.map((s) => ({ id: s.row.id, title: s.row.get("Post") || s.row.get("Title"), slug: s.row.get("Slug"), excerpt: s.row.get("Excerpt") }));
}

// ---- Table of contents (feature 12) ----

export function tocFromBlocks(blocks: WebsiteBlock[]): { level: number; text: string; anchor: string }[] {
  return blocks
    .filter((b) => b.type === "heading" && typeof b.text === "string")
    .map((b) => {
      const text = String(b.text);
      const anchor = text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      return { level: Number(b.level ?? 2), text, anchor };
    });
}

// ---- Embeds (feature 14) ----
// Pure helper lives in ./embeds.ts (no Node imports) so client
// components can use it too; re-exported here for server callers.
export { embedFor } from "./embeds";

// ---- Conditional form logic (feature 30) ----

export function visibleFields<T extends { showIf?: { field: string; equals: string } }>(
  fields: T[], values: Record<string, string>
): T[] {
  return fields.filter((f) => !f.showIf || String(values[f.showIf.field] ?? "") === f.showIf.equals);
}

// ---- Form submission -> CRM lead (features 28, 29, 31) ----
// Mirrors POST /api/records exactly: a contact row and a deal row in
// crm_records, with record_meta, at position 0. Form uploads arrive as
// already-stored /api/uploads/<name> URLs (feature 31) and are kept on
// the submission row, not in the CRM record.

export interface LeadInput {
  name: string;
  email: string;
  message: string;
  formName: string;
  phone?: string;
  uploadUrls?: string[];
  entity?: string;
  /** Form submission row written in the same transaction (F15):
   *  submission, contact, and deal land together or not at all. The
   *  CRM deal cell is filled with the new deal id before insert. */
  submission?: { id: string; cells: unknown[]; dealCellIndex: number };
  /** R05: immutable form-submitted outbox event, enqueued inside
   *  the same transaction as the submission, contact, and deal. */
  outboxEvent?: OutboxEventInput;
}

export async function createCrmLead(db: ActusDb, input: LeadInput): Promise<{ contactId: string; dealId: string }> {
  const today = new Date().toISOString().slice(0, 10);
  const contactId = newWfId("c");
  const dealId = newWfId("d");
  const contact = {
    id: contactId, name: input.name, company: "", companyId: "", role: "",
    status: "Lead", email: input.email, follow: today, owner: 0,
    entity: input.entity || "Entity 1", location: "", department: "Sales",
  };
  const deal = {
    id: dealId, name: `${input.formName}: ${input.name}`, company: "", companyId: "",
    contact: input.name, contactId, stage: "New lead", value: 0, next: today,
    owner: 0, entity: input.entity || "Entity 1", location: "", department: "Sales",
    project: input.message.slice(0, 200),
  };
  if (input.outboxEvent) await ensureOutboxTables(db);
  await db.exec("BEGIN");
  try {
    if (input.submission) {
      const cells = [...input.submission.cells];
      cells[input.submission.dealCellIndex] = dealId;
      const pos = await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(WEBSITE_DBS.submissions) as { m: number };
      await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
        WEBSITE_DBS.submissions, input.submission.id, JSON.stringify(cells), pos.m + 1
      );
      await db.prepare(
        "INSERT INTO record_meta (db_key, row_id, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)"
      ).run(WEBSITE_DBS.submissions, input.submission.id, today, "Ron Burgundy", today, "Ron Burgundy");
    }
    for (const [table, rec] of [["contacts", contact], ["deals", deal]] as const) {
      await db.prepare("UPDATE crm_records SET position = position + 1 WHERE db = ?").run(table);
      await db.prepare("INSERT INTO crm_records (db, id, data, position) VALUES (?, ?, ?, 0)").run(table, rec.id, JSON.stringify(rec));
      await db.prepare(
        "INSERT INTO record_meta (db_key, row_id, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)"
      ).run("crm:" + table, rec.id, today, "Ron Burgundy", today, "Ron Burgundy");
    }
    if (input.outboxEvent) {
      await enqueueOutboxEvent(db, input.outboxEvent, { alreadyInTransaction: true });
    }
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  return { contactId, dealId };
}

// ---- Draft preview tokens (feature 3) ----
// Token = 32 random hex chars, stored with kind + item + 7-day expiry.
// The public renderer accepts ?preview=<token> and serves the draft
// without a login; the token reveals nothing about the content.

export async function createPreviewToken(
  db: ActusDb,
  kind: ContentKind,
  itemId: string,
  binding: { siteId?: string; entity?: string } = {}
): Promise<string> {
  await ensureWebsiteTables(db);
  const token = crypto.randomBytes(32).toString("hex");
  const now = new Date();
  const expires = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  await db.prepare(
    "INSERT INTO website_preview_tokens (token, kind, item_id, created_at, expires_at, site_id, entity) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run(token, kind, itemId, now.toISOString(), expires.toISOString(), binding.siteId ?? "", binding.entity ?? "");
  return token;
}

export async function validatePreviewToken(
  db: ActusDb,
  token: string,
  kind: ContentKind,
  itemId: string,
  binding: { siteId?: string; entity?: string } = {}
): Promise<boolean> {
  await ensureWebsiteTables(db);
  const row = await db.prepare(
    "SELECT expires_at, site_id, entity FROM website_preview_tokens WHERE token = ? AND kind = ? AND item_id = ?"
  ).get(token, kind, itemId) as
    | { expires_at: string; site_id: string; entity: string }
    | undefined;
  if (!row) return false;
  if (new Date(row.expires_at).getTime() <= Date.now()) return false;
  // One correct site and business (F33): when the caller names a
  // site/business, the token must be bound to exactly that site and
  // business. Legacy unbound tokens no longer open a named site;
  // mint a fresh bound token instead.
  if (binding.siteId && row.site_id !== binding.siteId) return false;
  if (binding.entity && row.entity !== binding.entity) return false;
  return true;
}

/** Revoke preview tokens for one item (F33). Returns rows removed. */
export async function revokePreviewTokens(db: ActusDb, kind: ContentKind, itemId: string): Promise<number> {
  await ensureWebsiteTables(db);
  const res = (await db.prepare(
    "DELETE FROM website_preview_tokens WHERE kind = ? AND item_id = ?"
  ).run(kind, itemId)) as { changes?: number };
  return Number(res.changes ?? 0);
}
