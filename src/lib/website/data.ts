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
};

export type WebsiteCategory = {
  id: string;
  name: string;
  slug: string;
  parent: string;
  description: string;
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
  return (await readRows(WEBSITE_DBS.sites)).map((c) => ({
    id: str(c[0]),
    name: str(c[1]),
    domain: str(c[2]),
    entity: str(c[3]),
    status: str(c[4]),
  }));
}

/** The one seeded site ("Main site"); null when no site row exists yet. */
export async function getSite(): Promise<WebsiteSite | null> {
  return (await listSites())[0] ?? null;
}

export async function listPages(): Promise<WebsitePage[]> {
  return (await readRows(WEBSITE_DBS.pages)).map((c) => ({
    id: str(c[0]),
    title: str(c[1]),
    slug: str(c[2]),
    status: str(c[3]),
    body: str(c[4]),
    previewToken: str(c[5]),
  }));
}

export async function listPosts(): Promise<WebsitePost[]> {
  return (await readRows(WEBSITE_DBS.posts)).map((c) => ({
    id: str(c[0]),
    title: str(c[1]),
    slug: str(c[2]),
    author: str(c[3]),
    publishDate: str(c[4]),
    status: str(c[5]),
    category: str(c[6]),
    tags: str(c[7]),
    featuredImage: str(c[8]),
    body: str(c[9]),
    previewToken: str(c[10]),
  }));
}

export async function listCategories(): Promise<WebsiteCategory[]> {
  return (await readRows(WEBSITE_DBS.categories)).map((c) => ({
    id: str(c[0]),
    name: str(c[1]),
    slug: str(c[2]),
    parent: str(c[3]),
    description: str(c[4]),
  }));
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

/** "Published" is the only status the public site shows without a token. */
export function isPublished(status: string): boolean {
  return status === "Published";
}

export async function findPublishedPage(slug: string): Promise<WebsitePage | null> {
  return (await listPages()).find((p) => p.slug === slug && isPublished(p.status)) ?? null;
}

export async function findPublishedPost(slug: string): Promise<WebsitePost | null> {
  return (await listPosts()).find((p) => p.slug === slug && isPublished(p.status)) ?? null;
}

/**
 * A published page or post by slug. Pages win on a slug collision: a post
 * can never shadow a page, and the publish API refuses to publish a
 * second record under a slug that is already live.
 */
export async function findPublishedBySlug(
  slug: string
): Promise<{ kind: "page"; page: WebsitePage } | { kind: "post"; post: WebsitePost } | null> {
  const page = await findPublishedPage(slug);
  if (page) return { kind: "page", page };
  const post = await findPublishedPost(slug);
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
  token: string
): Promise<{ kind: "page"; page: WebsitePage } | { kind: "post"; post: WebsitePost } | null> {
  if (!token) return null;
  const page = (await listPages()).find((p) => p.slug === slug && p.previewToken === token);
  if (page) return { kind: "page", page };
  const post = (await listPosts()).find((p) => p.slug === slug && p.previewToken === token);
  if (post) return { kind: "post", post };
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
export async function listPublishedPosts(): Promise<WebsitePost[]> {
  return (await listPosts())
    .filter((p) => isPublished(p.status))
    .sort((a, b) => (a.publishDate < b.publishDate ? 1 : a.publishDate > b.publishDate ? -1 : 0));
}

/**
 * Published posts in a category, including posts in its child categories
 * (a child category's Parent marker points at the parent). Pass
 * includeChildren: false for direct members only.
 */
export async function postsInCategory(
  category: WebsiteCategory,
  opts: { includeChildren?: boolean } = {}
): Promise<WebsitePost[]> {
  const ids = new Set([category.id]);
  if (opts.includeChildren !== false) {
    for (const c of await listCategories()) {
      if (parseCategoryMarker(c.parent) === category.id) ids.add(c.id);
    }
  }
  return (await listPublishedPosts()).filter((p) => ids.has(parseCategoryMarker(p.category)));
}

/** Published posts carrying a tag (matched on the slugified tag label). */
export async function postsWithTag(tagSlug: string): Promise<WebsitePost[]> {
  return (await listPublishedPosts()).filter((p) =>
    postTagLabels(p).some((t) => slugify(t) === tagSlug)
  );
}

/** Open job postings from hiring, for the JobsList block. */
export async function listOpenJobs(): Promise<{ id: string; title: string; department: string; location: string; posted: string; description: string }[]> {
  const db = getDb();
  const has = await db
    .prepare("SELECT key FROM seed_dbs WHERE key = ?")
    .get("hr:job-postings") as { key: string } | undefined;
  if (!has) return [];
  return (await readRows("hr:job-postings"))
    .filter((c) => str(c[4]) === "Open")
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
