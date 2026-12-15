// Website content model: read access to the website:* seed databases.
// Server only (reads SQLite directly through getDb). The public site under
// src/app/site and the publish API use this; the ERP admin lists use the
// generic seeded-table UI over the same databases.
//
// Column layouts (seed-data/seed.json) — row cells are positional, first
// cell is the id:
//   website:sites      Site, Domain, Entity, Status
//   website:pages      Page, Slug, Status, Body, Preview token
//   website:posts      Post, Slug, Author, Publish date, Status, Category,
//                      Tags, Featured image, Body, Preview token
//   website:categories Category, Slug, Parent, Description
//   website:tags       Tag, Slug
//   website:media      Name, File, Alt text, Folder
//   website:redirects  From, To
//
// A post's Category cell holds a relation marker
// "@sb:website:categories:<id>" (the same marker the ERP record panel
// writes through its relation picker). A category's Parent cell holds the
// same kind of marker to its parent category, or "" for a top-level one.
// A post's Tags cell holds comma-separated tag labels, e.g.
// "Remodeling, Budget".

import { getDb } from "@/lib/db";
import { entityTag, isPublicContent, loadSites, resolveSite, rowBelongsToSite, type SiteRecord } from "./access";
import { getSeedRow, listSeedRowMetadata } from "./store";

export const WEBSITE_DBS = {
  sites: "website:sites",
  pages: "website:pages",
  posts: "website:posts",
  categories: "website:categories",
  tags: "website:tags",
  media: "website:media",
  redirects: "website:redirects",
} as const;

export type WebsiteSite = {
  id: string;
  name: string;
  domain: string;
  entity: string;
  status: string;
};

export type WebsitePage = {
  id: string;
  title: string;
  slug: string;
  status: string;
  body: string;
  previewToken: string;
  site: string;
  entity: string;
  publishAt: string;
  unpublishAt: string;
};

export type WebsitePost = {
  id: string;
  title: string;
  slug: string;
  author: string;
  publishDate: string;
  status: string;
  category: string;
  tags: string;
  featuredImage: string;
  body: string;
  previewToken: string;
  site: string;
  entity: string;
  publishAt: string;
  unpublishAt: string;
};

export type WebsiteCategory = {
  id: string;
  name: string;
  slug: string;
  parent: string;
  description: string;
  entity?: string;
};

export type WebsiteTag = { id: string; name: string; slug: string };

export type WebsiteMedia = {
  id: string;
  name: string;
  file: string;
  alt: string;
  folder: string;
};

export type WebsiteRedirect = { id: string; from: string; to: string };

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

async function readRows(dbKey: string): Promise<unknown[][]> {
  const db = getDb();
  const rows = await db
    .prepare("SELECT cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC")
    .all(dbKey) as { cells: string }[];
  return rows.map((r) => JSON.parse(r.cells) as unknown[]);
}

const str = (v: unknown): string => (v == null ? "" : String(v));

export async function listSites(): Promise<WebsiteSite[]> {
  return (await loadSites(getDb())).map((site) => ({ ...site }));
}

/** Resolve the public site by host, else the one Published site (F13). */
export async function getPublicSite(host?: string | null): Promise<SiteRecord | null> {
  return resolveSite(await loadSites(getDb()), { host, publicOnly: true });
}

/** The public site for a host; with no host, the one Published site.
 *  Several Published sites and no host match resolve to null rather
 *  than guessing the first row (F13). */
export async function getSite(host?: string | null): Promise<WebsiteSite | null> {
  return await getPublicSite(host);
}

export async function listPages(site?: SiteRecord | null): Promise<WebsitePage[]> {
  const table = await listSeedRowMetadata(getDb(), WEBSITE_DBS.pages);
  return table.rows
    .map((r) => ({
      id: r.id,
      title: r.get("Page"),
      slug: r.get("Slug"),
      status: r.get("Status"),
      body: "",
      previewToken: "",
      site: r.get("Site"),
      entity: entityTag(r.get("Entity")),
      publishAt: r.get("Publish at"),
      unpublishAt: r.get("Unpublish at"),
    }))
    .filter((page) => !site || rowBelongsToSite(page, site));
}

export async function listPosts(site?: SiteRecord | null): Promise<WebsitePost[]> {
  const table = await listSeedRowMetadata(getDb(), WEBSITE_DBS.posts);
  return table.rows
    .map((r) => ({
      id: r.id,
      title: r.get("Post"),
      slug: r.get("Slug"),
      author: r.get("Author"),
      publishDate: r.get("Publish date") || r.get("Published"),
      status: r.get("Status"),
      category: r.get("Category"),
      tags: r.get("Tags"),
      featuredImage: r.get("Featured image"),
      body: "",
      previewToken: "",
      site: r.get("Site"),
      entity: entityTag(r.get("Entity")),
      publishAt: r.get("Publish at"),
      unpublishAt: r.get("Unpublish at"),
    }))
    .filter((post) => !site || rowBelongsToSite(post, site));
}

export async function listCategories(entity?: string | null): Promise<WebsiteCategory[]> {
  return (await readRows(WEBSITE_DBS.categories)).map((c) => ({
    id: str(c[0]),
    name: str(c[1]),
    slug: str(c[2]),
    parent: str(c[3]),
    description: str(c[4]),
    entity: entityTag(c[5]),
  })).filter((c) => !entity || c.entity === entity);
}

export async function listTags(): Promise<WebsiteTag[]> {
  return (await readRows(WEBSITE_DBS.tags)).map((c) => ({
    id: str(c[0]),
    name: str(c[1]),
    slug: str(c[2]),
  }));
}

export async function listMedia(): Promise<WebsiteMedia[]> {
  return (await readRows(WEBSITE_DBS.media)).map((c) => ({
    id: str(c[0]),
    name: str(c[1]),
    file: str(c[2]),
    alt: str(c[3]),
    folder: str(c[4]),
  }));
}

export async function listRedirects(): Promise<WebsiteRedirect[]> {
  return (await readRows(WEBSITE_DBS.redirects)).map((c) => ({
    id: str(c[0]),
    from: str(c[1]),
    to: str(c[2]),
  }));
}

/** The one public predicate (F13), shared with search and sitemap. */
export function isPublished(status: string, publishAt = "", unpublishAt = ""): boolean {
  return isPublicContent({ status, publishAt, unpublishAt });
}

async function withBody<T extends WebsitePage | WebsitePost>(item: T, dbKey: string): Promise<T> {
  const row = await getSeedRow(getDb(), dbKey, item.id);
  return { ...item, body: row?.get("Body") ?? "", previewToken: "" };
}

export async function findPublishedPage(slug: string, site?: SiteRecord | null): Promise<WebsitePage | null> {
  const page = (await listPages(site)).find(
    (p) => p.slug.replace(/^\/+/, "") === slug.replace(/^\/+/, "") && isPublished(p.status, p.publishAt, p.unpublishAt)
  );
  return page ? await withBody(page, WEBSITE_DBS.pages) : null;
}

export async function findPublishedPost(slug: string, site?: SiteRecord | null): Promise<WebsitePost | null> {
  const post = (await listPosts(site)).find(
    (p) => p.slug.replace(/^\/+/, "") === slug.replace(/^\/+/, "") && isPublished(p.status, p.publishAt, p.unpublishAt)
  );
  return post ? await withBody(post, WEBSITE_DBS.posts) : null;
}

/**
 * A published page or post by slug. Pages win on a slug collision: a post
 * can never shadow a page, and the publish API refuses to publish a
 * second record under a slug that is already live.
 */
export async function findPublishedBySlug(
  slug: string,
  site?: SiteRecord | null
): Promise<{ kind: "page"; page: WebsitePage } | { kind: "post"; post: WebsitePost } | null> {
  const page = await findPublishedPage(slug, site);
  if (page) return { kind: "page", page };
  const post = await findPublishedPost(slug, site);
  if (post) return { kind: "post", post };
  return null;
}

/**
 * A page or post by slug whose preview token matches, whatever its status.
 * This is the draft-preview path: /site/[slug]?preview=<token>. A wrong
 * or missing token returns null, so drafts stay invisible.
 */
export async function findBySlugForPreview(
  slug: string,
  token: string,
  site?: SiteRecord | null
): Promise<{ kind: "page"; page: WebsitePage } | { kind: "post"; post: WebsitePost } | null> {
  if (!token) return null;
  const { validatePreviewToken } = await import("./content");
  const db = getDb();
  const bare = slug.replace(/^\/+/, "");
  const page = (await listPages(site)).find((p) => p.slug.replace(/^\/+/, "") === bare);
  if (page && await validatePreviewToken(db, token, "pages", page.id, { siteId: site?.id, entity: site?.entity })) {
    return { kind: "page", page: await withBody(page, WEBSITE_DBS.pages) };
  }
  const post = (await listPosts(site)).find((p) => p.slug.replace(/^\/+/, "") === bare);
  if (post && await validatePreviewToken(db, token, "posts", post.id, { siteId: site?.id, entity: site?.entity })) {
    return { kind: "post", post: await withBody(post, WEBSITE_DBS.posts) };
  }
  return null;
}

/** Parse "@sb:website:categories:<id>" to the category id; "" otherwise. */
export function parseCategoryMarker(marker: string): string {
  const m = /^@sb:website:categories:(.+)$/.exec(marker.trim());
  return m ? m[1] : "";
}

export async function categoryById(id: string): Promise<WebsiteCategory | null> {
  return (await listCategories()).find((c) => c.id === id) ?? null;
}

export async function categoryBySlug(slug: string): Promise<WebsiteCategory | null> {
  return (await listCategories()).find((c) => c.slug === slug) ?? null;
}

export async function tagBySlug(slug: string): Promise<WebsiteTag | null> {
  return (await listTags()).find((t) => t.slug === slug) ?? null;
}

/** The primary category of a post, resolved from its marker cell. */
export async function postCategory(post: WebsitePost): Promise<WebsiteCategory | null> {
  const id = parseCategoryMarker(post.category);
  return id ? await categoryById(id) : null;
}

/** Tag labels on a post, split from its comma-separated Tags cell. */
export function postTagLabels(post: WebsitePost): string[] {
  return post.tags
    .split(",")
    .map((t) => t.trim())
    .filter((t) => t !== "");
}

/** Published posts, newest first by publish date. */
export async function listPublishedPosts(site?: SiteRecord | null): Promise<WebsitePost[]> {
  const posts = (await listPosts(site))
    .filter((p) => isPublished(p.status, p.publishAt, p.unpublishAt))
    .sort((a, b) => (a.publishDate < b.publishDate ? 1 : a.publishDate > b.publishDate ? -1 : 0))
    .slice(0, 50);
  return await Promise.all(posts.map((p) => withBody(p, WEBSITE_DBS.posts)));
}

/**
 * Published posts in a category, including posts in its child categories
 * (a child category's Parent marker points at the parent). Pass
 * includeChildren: false for direct members only.
 */
export async function postsInCategory(
  category: WebsiteCategory,
  opts: { includeChildren?: boolean; site?: SiteRecord | null } = {}
): Promise<WebsitePost[]> {
  const ids = new Set([category.id]);
  if (opts.includeChildren !== false) {
    for (const c of await listCategories()) {
      if (parseCategoryMarker(c.parent) === category.id) ids.add(c.id);
    }
  }
  return (await listPublishedPosts(opts.site)).filter((p) => ids.has(parseCategoryMarker(p.category)));
}

/** Published posts carrying a tag (matched on the slugified tag label). */
export async function postsWithTag(tagSlug: string, site?: SiteRecord | null): Promise<WebsitePost[]> {
  return (await listPublishedPosts(site)).filter((p) =>
    postTagLabels(p).some((t) => slugify(t) === tagSlug)
  );
}

/** Open job postings from hiring, for the JobsList block. */
export async function listOpenJobs(entity?: string | null): Promise<{ id: string; title: string; department: string; location: string; posted: string; description: string }[]> {
  const db = getDb();
  const has = await db
    .prepare("SELECT key FROM seed_dbs WHERE key = ?")
    .get("hr:job-postings") as { key: string } | undefined;
  if (!has) return [];
  const colsRow = await db.prepare("SELECT cols FROM seed_dbs WHERE key = 'hr:job-postings'").get() as { cols: string } | undefined;
  const cols = colsRow ? (JSON.parse(colsRow.cols) as [string, string?][]).map((c) => c[0]) : [];
  const entityIdx = cols.indexOf("Entity");
  return (await readRows("hr:job-postings"))
    .filter((c) => str(c[4]) === "Open" && (!entity || entityIdx < 0 || entityTag(c[entityIdx + 1]) === entity))
    .map((c) => ({
      id: str(c[0]),
      title: str(c[1]),
      department: str(c[2]),
      location: str(c[3]),
      posted: str(c[5]),
      description: str(c[6]),
    }));
}

/** Public URL of a published page or post. */
export function publicUrl(slug: string): string {
  return "/site/" + slug;
}

// ---------------------------------------------------------------------------
// Dashboard and display helpers (Dec 12, 2026 sweep). One definition
// each, so the dashboard, the tables, and the API agree.
// ---------------------------------------------------------------------------

export type WebsiteStatusCounts = {
  total: number;
  draft: number;
  published: number;
  scheduled: number;
  inReview: number;
  other: number;
};

/** Count pages or posts by their real status. Only "Draft" counts as
 * a draft: a scheduled page and an in-review post are not drafts. */
export function countWebsiteStatuses(items: { status: string }[]): WebsiteStatusCounts {
  const counts: WebsiteStatusCounts = { total: items.length, draft: 0, published: 0, scheduled: 0, inReview: 0, other: 0 };
  for (const item of items) {
    const s = item.status.trim().toLowerCase();
    if (s === "draft") counts.draft += 1;
    else if (s === "published" || s === "publish") counts.published += 1;
    else if (s === "scheduled" || s === "schedule" || s === "future") counts.scheduled += 1;
    else if (s === "in review" || s === "in-review" || s === "pending" || s === "pending review") counts.inReview += 1;
    else counts.other += 1;
  }
  return counts;
}

/** A page or post with the preview token removed, for table and API
 * responses. The token is a credential for draft preview and must
 * never ride along in list data. */
export function withoutPreviewToken<T extends { previewToken?: string }>(item: T): Omit<T, "previewToken"> {
  const { previewToken: _removed, ...rest } = item;
  return rest;
}

/** Collapse the duplicate publish fields a row can carry ("Published",
 * "Publish date", "Publish at") into one publish date. The first
 * non-empty value wins, in that order. */
export function dedupePublishFields(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...row };
  const candidates = [row["Publish date"], row["Publish at"], row["Published"]];
  const publishDate = candidates.find((v) => typeof v === "string" && v.trim() !== "") ?? "";
  delete out["Publish at"];
  delete out["Published"];
  out["Publish date"] = publishDate;
  return out;
}

/** Thumbnail URL for a media row, or "" when the file is not an image.
 * The stored file value is already a served path or URL for images. */
export function mediaThumbnailUrl(media: { file: string }): string {
  const file = (media.file || "").trim();
  if (!/\.(png|jpe?g|gif|webp|svg|avif)(\?.*)?$/i.test(file)) return "";
  return file;
}

/** The one site name every surface shows: the site row wins, then the
 * SEO setting, then a plain fallback. SEO records must not carry a
 * different name from the dashboard. */
export function resolveSiteName(site: { name: string } | null, seoSettingName: string): string {
  const fromSite = (site?.name || "").trim();
  if (fromSite) return fromSite;
  const fromSeo = (seoSettingName || "").trim();
  if (fromSeo) return fromSeo;
  return "Actus Demo Site";
}
