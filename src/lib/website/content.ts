// Website builder (builder F): content rules shared by the API routes,
// the public site renderer and the admin UI.
// Features: 1 revisions, 2 scheduling, 4 bulk actions, 5 duplicate,
// 9 trash/restore, 10 site-wide search, 12 table of contents, 14 embeds,
// 15 related posts, 29 form-to-CRM, 30 conditional logic.

import crypto from "node:crypto";
import {
  listSeedRows, getSeedRow, insertSeedRow, updateSeedRow, setSeedCell,
  ensureWebsiteTables,
} from "./store";
import { WEBSITE_DBS, newWfId, type ContentKind, type PageContent, type RevisionRow, type SearchHit, type WebsiteBlock } from "./types";
import type { ActusDb } from "../db";


// ---- Scheduling (feature 2) ----
// A page/post is live when its status is Published or Scheduled AND the
// current time is inside [publish_at, unpublish_at). Draft and Trashed
// are never live. The public renderer calls this on every render, so a
// scheduled item flips live (or disappears) without an editor visit.

export function isLiveNow(status: string, publishAt: string, unpublishAt: string, now = new Date()): boolean {
  if (status !== "Published" && status !== "Scheduled") return false;
  if (publishAt) {
    const from = new Date(publishAt + (publishAt.length === 10 ? "T00:00:00" : ""));
    if (!Number.isNaN(from.getTime()) && now < from) return false;
  }
  if (unpublishAt) {
    const to = new Date(unpublishAt + (unpublishAt.length === 10 ? "T23:59:59" : ""));
    if (!Number.isNaN(to.getTime()) && now >= to) return false;
  }
  return true;
}

// ---- Revisions (feature 1) ----
// Revisions are rows in website:page-versions (wf-* ids), one per saved
// version, holding the full page content JSON as a snapshot. Builder A
// owns the editor's page-versions; this is the documented fallback the
// task asked for when A is unreachable: same table, same row shape, so
// either side can read the other's rows. See INTERFACES.md.

export async function listRevisions(db: ActusDb, pageId: string): Promise<RevisionRow[]> {
  const table = await listSeedRows(db, WEBSITE_DBS.versions);
  return table.rows
    .filter((r) => r.get("Page") === pageId)
    .map((r) => {
      let snapshot: PageContent = { blocks: [] };
      try { snapshot = JSON.parse(r.get("Snapshot")) as PageContent; } catch { /* keep empty */ }
      return { id: r.id, pageId: r.get("Page"), version: r.get("Version"), created: r.get("Created"), author: r.get("Author"), snapshot, note: r.get("Note") };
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
  try { snapshot = JSON.parse(rev.get("Snapshot")) as PageContent; } catch { return null; }
  const current = page.get("Content");
  if (current) {
    try { await createRevision(db, pageId, JSON.parse(current) as PageContent, author, `Before restoring ${rev.get("Version")}`); } catch { /* ignore */ }
  }
  await setSeedCell(db, WEBSITE_DBS.pages, pageId, "Content", JSON.stringify(snapshot), author);
  return snapshot;
}

// ---- Duplicate / trash / bulk (features 5, 9, 4) ----

const KIND_KEY: Record<ContentKind, string> = { pages: WEBSITE_DBS.pages, posts: WEBSITE_DBS.posts };

export async function duplicateItem(db: ActusDb, kind: ContentKind, id: string): Promise<string | null> {
  const row = await getSeedRow(db, KIND_KEY[kind], id);
  if (!row) return null;
  const table = await listSeedRows(db, KIND_KEY[kind]);
  const titleIdx = table.cols.indexOf("Title");
  const slugIdx = table.cols.indexOf("Slug");
  const statusIdx = table.cols.indexOf("Status");
  const cells = row.cells.slice();
  const newId = newWfId(kind === "pages" ? "p" : "post");
  cells[0] = newId;
  // cells[0] is the row id; column i lives at cells[i + 1].
  if (titleIdx >= 0) cells[titleIdx + 1] = `Copy of ${String(cells[titleIdx + 1])}`;
  if (slugIdx >= 0) cells[slugIdx + 1] = `${String(cells[slugIdx + 1])}-copy`;
  if (statusIdx >= 0) cells[statusIdx + 1] = "Draft";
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

export async function bulkAction(db: ActusDb, kind: ContentKind, ids: string[], action: BulkAction, category?: string): Promise<{ done: number; missing: string[] }> {
  let done = 0;
  const missing: string[] = [];
  for (const id of ids) {
    const row = await getSeedRow(db, KIND_KEY[kind], id);
    if (!row) { missing.push(id); continue; }
    if (action === "publish") await setSeedCell(db, KIND_KEY[kind], id, "Status", "Published");
    else if (action === "trash") await setSeedCell(db, KIND_KEY[kind], id, "Status", "Trashed");
    else if (action === "restore") await setSeedCell(db, KIND_KEY[kind], id, "Status", "Draft");
    else if (action === "categorize" && category) await setSeedCell(db, KIND_KEY[kind], id, "Category", category);
    done += 1;
  }
  return { done, missing };
}

// ---- Site-wide admin search (feature 10) ----

export async function searchAll(db: ActusDb, query: string): Promise<SearchHit[]> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: SearchHit[] = [];
  const scan = async (dbKey: string, label: string, urlFor: (row: { id: string; get: (l: string) => string }) => string) => {
    const table = await listSeedRows(db, dbKey);
    for (const row of table.rows) {
      const hay = table.cols.map((c) => row.get(c)).join(" ").toLowerCase();
      if (!hay.includes(q)) continue;
      const title = row.get(table.cols[0]) || row.id;
      hits.push({ kind: label, dbKey, id: row.id, title, snippet: row.get(table.cols[1] ?? table.cols[0]).slice(0, 120), url: urlFor(row) });
    }
  };
  await scan(WEBSITE_DBS.pages, "Page", (r) => `/site${r.get("Slug")}`);
  await scan(WEBSITE_DBS.posts, "Post", (r) => `/site/blog/${r.get("Slug")}`);
  await scan(WEBSITE_DBS.testimonials, "Testimonial", () => "/site");
  await scan(WEBSITE_DBS.faqs, "FAQ", () => "/site");
  await scan(WEBSITE_DBS.jobs, "Job", (r) => "/site/jobs");
  await scan(WEBSITE_DBS.products, "Product", () => "/site/products");
  await scan(WEBSITE_DBS.events, "Event", () => "/site/events");
  await scan(WEBSITE_DBS.caseStudies, "Case study", () => "/site/case-studies");
  await scan(WEBSITE_DBS.portfolio, "Portfolio", () => "/site/portfolio");
  await scan(WEBSITE_DBS.locations, "Location", () => "/site/locations");
  return hits.slice(0, 50);
}

// ---- Related posts (feature 15) ----

export async function relatedPosts(db: ActusDb, postId: string, limit = 3): Promise<{ id: string; title: string; slug: string; excerpt: string }[]> {
  const table = await listSeedRows(db, WEBSITE_DBS.posts);
  const self = table.rows.find((r) => r.id === postId);
  if (!self) return [];
  const selfTags = new Set(self.get("Tags").split(",").map((t) => t.trim().toLowerCase()).filter(Boolean));
  const selfCat = self.get("Category");
  const scored = table.rows
    .filter((r) => r.id !== postId && r.get("Status") === "Published")
    .map((r) => {
      const tags = r.get("Tags").split(",").map((t) => t.trim().toLowerCase());
      const shared = tags.filter((t) => selfTags.has(t)).length;
      return { row: r, score: shared * 2 + (r.get("Category") === selfCat ? 1 : 0) };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
  return scored.map((s) => ({ id: s.row.id, title: s.row.get("Title"), slug: s.row.get("Slug"), excerpt: s.row.get("Excerpt") }));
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
  await db.exec("BEGIN");
  try {
    for (const [table, rec] of [["contacts", contact], ["deals", deal]] as const) {
      await db.prepare("UPDATE crm_records SET position = position + 1 WHERE db = ?").run(table);
      await db.prepare("INSERT INTO crm_records (db, id, data, position) VALUES (?, ?, ?, 0)").run(table, rec.id, JSON.stringify(rec));
      await db.prepare(
        "INSERT INTO record_meta (db_key, row_id, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)"
      ).run("crm:" + table, rec.id, today, "Ron Burgundy", today, "Ron Burgundy");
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

export async function createPreviewToken(db: ActusDb, kind: ContentKind, itemId: string): Promise<string> {
  await ensureWebsiteTables(db);
  const token = crypto.randomBytes(16).toString("hex");
  const now = new Date();
  const expires = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  await db.prepare("INSERT INTO website_preview_tokens (token, kind, item_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)").run(
    token, kind, itemId, now.toISOString(), expires.toISOString()
  );
  return token;
}

export async function validatePreviewToken(db: ActusDb, token: string, kind: ContentKind, itemId: string): Promise<boolean> {
  await ensureWebsiteTables(db);
  const row = await db.prepare("SELECT expires_at FROM website_preview_tokens WHERE token = ? AND kind = ? AND item_id = ?").get(token, kind, itemId) as
    | { expires_at: string }
    | undefined;
  if (!row) return false;
  return new Date(row.expires_at).getTime() > Date.now();
}
