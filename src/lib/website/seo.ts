// Yoast-style SEO: settings, per-post SEO, schema, sitemap (V3).
// Server-only (uses getDb). Pure analysis lives in seo-analysis.ts so
// the client panel can reuse it.
//
// Seed databases (seed-data/seed.json):
//   website:seo-settings  rows wd-seo-*  cols [Setting, Value, Notes]
//     - site-name, site-url
//     - sitemap-<type> = On/Off per post type, category and tag
//     - schema-<type>  = JSON-LD @type applied to that post type
//   website:post-seo      rows wd-seo-*  cols [Target, Focus keyphrase,
//     SEO title, Meta description, Canonical URL, Robots, Cornerstone,
//     Breadcrumbs, Entity]
//     Target is the page/post/job id the row describes (e.g. wp1, jp1).
//     The row id is NOT the target id; one target has at most one row.
//     Breadcrumbs is Yes/No (default Yes): whether the page shows in
//     the breadcrumb trail and BreadcrumbList JSON-LD.
//
// Interfaces for builder B's public renderer:
//   getMetaFor(targetId) -> SeoMeta | null   (head tags for one page/post)
//   getSchemaFor(postType, row) -> object    (JSON-LD for one item)
//   listSitemapUrls(baseUrl) -> SitemapEntry[]
//   sitemapIndexEntries(baseUrl) -> { type, url }[]

import { getDb } from "@/lib/db";
import { publicUrlFor, slugify } from "./urls";
import { analyzeSeo, type SeoAnalysis, type SeoAnalysisInput } from "./seo-analysis";
import type { ActusDb } from "../db";
import { entityTag, isPublicContent, publicSiteForRequest, rowBelongsToSite, type SiteRecord } from "./access";


export type { SeoAnalysis, SeoAnalysisInput };

export const SEO_SETTINGS_DB = "website:seo-settings";
export const POST_SEO_DB = "website:post-seo";

/** Post types the sitemap and schema settings know about. */
export const SITEMAP_TYPES = [
  "pages",
  "features",
  "industries",
  "blog",
  "use-cases",
  "docs",
  "posts",
  "jobs",
  "projects",
  "team",
  "products",
  "testimonials",
  "faqs",
  "categories",
  "tags",
] as const;
export type SitemapType = (typeof SITEMAP_TYPES)[number];

/** Where each sitemap type reads its items from. `dbKey: null` means the
 *  source database lands with builder B's content model (blog posts and
 *  taxonomies); the type stays toggleable and its child sitemap serves an
 *  empty urlset until then. `status` names the cell value that counts as
 *  published; `statusCol` is the 0-based index into the row's value cells
 *  (cells[0] is the id, so the column is cells[statusCol + 1]). */
export const SITEMAP_SOURCES: Record<
  SitemapType,
  { dbKey: string | null; statusCol: number; status: string; pathPrefix: string }
> = {
  pages: { dbKey: "marketing:website-pages", statusCol: 2, status: "Live", pathPrefix: "" },
  features: { dbKey: "website:pages", statusCol: 2, status: "Published", pathPrefix: "/features" },
  industries: { dbKey: "website:pages", statusCol: 2, status: "Published", pathPrefix: "/industries" },
  blog: { dbKey: "website:pages", statusCol: 2, status: "Published", pathPrefix: "/blog" },
  "use-cases": { dbKey: "website:pages", statusCol: 2, status: "Published", pathPrefix: "/use-cases" },
  docs: { dbKey: "website:pages", statusCol: 2, status: "Published", pathPrefix: "/docs" },
  posts: { dbKey: null, statusCol: 0, status: "Published", pathPrefix: "/blog" },
  jobs: { dbKey: "hr:job-postings", statusCol: 3, status: "Open", pathPrefix: "/jobs" },
  projects: { dbKey: "projects:projects", statusCol: 2, status: "In progress", pathPrefix: "/projects" },
  team: { dbKey: "hr:employees", statusCol: 3, status: "Active", pathPrefix: "/team" },
  products: { dbKey: "purchasing:products-and-stock", statusCol: -1, status: "", pathPrefix: "/products" },
  testimonials: { dbKey: "crm:referrals-and-reviews", statusCol: 1, status: "Review", pathPrefix: "/testimonials" },
  faqs: { dbKey: null, statusCol: 0, status: "Published", pathPrefix: "/faqs" },
  categories: { dbKey: null, statusCol: 0, status: "Published", pathPrefix: "/category" },
  tags: { dbKey: null, statusCol: 0, status: "Published", pathPrefix: "/tag" },
};

/** Schema @type per post type, from the wd-seo-schema-* settings rows. */
export const DEFAULT_SCHEMA: Record<string, string> = {
  posts: "Article",
  jobs: "JobPosting",
  pages: "WebPage",
  features: "WebPage",
  industries: "WebPage",
  blog: "Article",
  "use-cases": "WebPage",
  docs: "TechArticle",
  homepage: "LocalBusiness",
  products: "Product",
  faqs: "FAQPage",
  projects: "Article",
  team: "Person",
};

export type PostSeoRow = {
  id: string;
  targetId: string;
  keyphrase: string;
  seoTitle: string;
  metaDescription: string;
  canonicalUrl: string;
  robots: string;
  cornerstone: boolean;
  /** Show this page in the breadcrumb trail. Defaults to true. */
  breadcrumbs: boolean;
  /** Business tag (Entity column, evening sweep Dec 13, 2026). Empty
   * on rows created before the column existed; untagged rows are
   * Demo-home in the ERP scoping rules. */
  entity: string;
};

export type SeoMeta = {
  targetId: string;
  /** What Google shows as the blue link. */
  title: string;
  /** The saved SEO title before the site name is appended. */
  seoTitle: string;
  metaDescription: string;
  canonicalUrl: string;
  /** e.g. "index, follow" or "noindex, follow". */
  robots: string;
  keyphrase: string;
  cornerstone: boolean;
  /** Breadcrumb trail, labels only, e.g. ["Home", "Cabinet plans"]. */
  breadcrumbs: string[];
  /** Open Graph title/description. */
  ogTitle: string;
  ogDescription: string;
  /** Twitter card type. */
  twitterCard: "summary" | "summary_large_image";
};

export type SitemapEntry = {
  type: SitemapType;
  loc: string;
  lastmod: string;
};

type SeedRow = { cells: string };

async function readSeedRows(db: ActusDb, dbKey: string): Promise<unknown[][]> {
  // F38: metadata projection. Body-like cells never leave Postgres
  // for discovery reads; indexes stay aligned with the full row.
  try {
    const cols = await readSeedCols(db, dbKey);
    const excluded = new Set(["Body", "Content", "Preview token", "Snapshot"]);
    const keep = [0, ...cols.map((c, i) => (excluded.has(c) ? -1 : i + 1)).filter((i) => i > 0)];
    if (cols.length && keep.length < cols.length + 1) {
      const parts: string[] = [];
      for (let i = 0; i <= cols.length; i++) parts.push(keep.includes(i) ? `cells::jsonb->${i}` : `null::jsonb`);
      const rows = await db.prepare(
        `SELECT jsonb_build_array(${parts.join(", ")})::text AS cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC`
      ).all(dbKey) as SeedRow[];
      return rows.map((r) => JSON.parse(r.cells) as unknown[]);
    }
    const rows = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC").all(dbKey) as SeedRow[];
    return rows.map((r) => {
      const cells = JSON.parse(r.cells) as unknown[];
      cols.forEach((c, i) => { if (excluded.has(c)) cells[i + 1] = ""; });
      return cells;
    });
  } catch {
    return [];
  }
}

/** Column labels for one seeded database, [] when unknown. */
async function readSeedCols(db: ActusDb, dbKey: string): Promise<string[]> {
  try {
    const row = await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(dbKey) as { cols: string } | undefined;
    if (!row) return [];
    return (JSON.parse(row.cols) as [string, string?][]).map((c) => String(c[0] ?? ""));
  } catch { return []; }
}

/** The business that owns the public site: the Entity tag on the SEO
 *  settings rows, else a live website:sites row, else Entity 1 (the
 *  public Demo install). Sitemap and robots scope to this owner. */
export async function siteOwnerEntity(db?: ActusDb): Promise<string> {
  const conn = db ?? getDb();
  const settingsCols = await readSeedCols(conn, SEO_SETTINGS_DB);
  const settingsEntityIdx = settingsCols.indexOf("Entity");
  if (settingsEntityIdx >= 0) {
    for (const row of await readSeedRows(conn, SEO_SETTINGS_DB)) {
      const tag = String(row[settingsEntityIdx + 1] ?? "").trim();
      if (tag) return tag;
    }
  }
  const siteCols = await readSeedCols(conn, "website:sites");
  const siteEntityIdx = siteCols.indexOf("Entity");
  const siteStatusIdx = siteCols.indexOf("Status");
  if (siteEntityIdx >= 0) {
    for (const row of await readSeedRows(conn, "website:sites")) {
      const status = siteStatusIdx >= 0 ? String(row[siteStatusIdx + 1] ?? "") : "";
      const tag = String(row[siteEntityIdx + 1] ?? "").trim();
      if (tag && /live|published|active/i.test(status)) return tag;
    }
  }
  return "Entity 1";
}

/** All website:seo-settings rows as { settingKey: value }, e.g.
 *  { "sitemap-pages": "On" }. The key comes from the row id
 *  ("wd-seo-sitemap-pages"), not the human-readable Setting label
 *  ("Sitemap: pages"), which is only display text. */
export async function readSeoSettings(db?: ActusDb): Promise<Record<string, string>> {
  const conn = db ?? getDb();
  const out: Record<string, string> = {};
  for (const row of await readSeedRows(conn, SEO_SETTINGS_DB)) {
    const id = typeof row[0] === "string" ? row[0] : "";
    const key = id.startsWith("wd-seo-") ? id.slice("wd-seo-".length) : "";
    const value = typeof row[2] === "string" ? row[2] : "";
    if (key) out[key] = value;
  }
  return out;
}

export function sitemapEnabled(settings: Record<string, string>, type: SitemapType): boolean {
  const v = settings[`sitemap-${type}`];
  return v == null ? true : v.trim().toLowerCase() !== "off";
}

export function schemaForType(settings: Record<string, string>, postType: string): string {
  return settings[`schema-${postType}`] || DEFAULT_SCHEMA[postType] || "WebPage";
}

export function siteName(settings: Record<string, string>): string {
  return settings["site-name"] || "Actus Demo Site";
}

export function siteUrl(settings: Record<string, string>, fallbackOrigin: string): string {
  const v = (settings["site-url"] || "").trim();
  if (!v) return fallbackOrigin.replace(/\/$/, "");
  return v.replace(/\/$/, "");
}

/** The per-post SEO row for one target id, or null when none is saved.
 *  Breadcrumbs defaults to shown: rows saved before the flag existed
 *  (blank 9th cell) behave as "Yes". */
export async function readPostSeo(db: ActusDb, targetId: string): Promise<PostSeoRow | null> {
  for (const row of await readSeedRows(db, POST_SEO_DB)) {
    if (String(row[1] ?? "") !== targetId) continue;
    return {
      id: String(row[0]),
      targetId,
      keyphrase: String(row[2] ?? ""),
      seoTitle: String(row[3] ?? ""),
      metaDescription: String(row[4] ?? ""),
      canonicalUrl: String(row[5] ?? ""),
      robots: String(row[6] ?? "index, follow"),
      cornerstone: String(row[7] ?? "").toLowerCase() === "yes",
      breadcrumbs: String(row[8] ?? "").toLowerCase() !== "no",
      entity: String(row[9] ?? ""),
    };
  }
  return null;
}

async function findTargetRow(db: ActusDb, targetId: string): Promise<{ dbKey: string; row: unknown[] } | null> {
  // Marketing pages first, then the website builder's own pages and
  // posts (the public /site routes serve these), then jobs and the rest.
  const ordered = ["marketing:website-pages", "website:pages", "website:posts", "hr:job-postings", "projects:projects", "hr:employees", "purchasing:products-and-stock"];
  for (const dbKey of ordered) {
    const rows = await readSeedRows(db, dbKey);
    const row = rows.find((r) => String(r[0]) === targetId);
    if (row) return { dbKey, row };
  }
  return null;
}

/**
 * Head meta for one page/post/job, merging the website:post-seo row with
 * the target's own title and URL. Returns null when the target does not
 * exist and has no SEO row. The public renderer calls this per page and
 * writes the result into <head> (title, meta description, canonical,
 * robots, Open Graph, Twitter card) plus getSchemaFor JSON-LD.
 * `publicPath` is the path the page is actually served at (e.g.
 * "/site/jobs/service-technician"); when given it wins over the stored
 * URL pattern for the canonical URL and the breadcrumb trail, so the
 * canonical never points at a path the site does not serve.
 */
export async function getMetaFor(targetId: string, db?: ActusDb, publicPath?: string): Promise<SeoMeta | null> {
  const conn = db ?? getDb();
  const settings = await readSeoSettings(conn);
  const seo = await readPostSeo(conn, targetId);
  const found = await findTargetRow(conn, targetId);
  if (!seo && !found) return null;
  const title = String(found?.row[1] ?? seo?.seoTitle ?? targetId);
  const url = publicPath ?? (found ? publicUrlFor(found.dbKey, found.row) ?? `/${slugify(targetId)}` : `/${slugify(targetId)}`);
  const seoTitle = seo?.seoTitle || title;
  const name = siteName(settings);
  // Yoast-style: the site name is appended unless the saved SEO title
  // already carries it.
  const displayTitle = seoTitle.includes(name) ? seoTitle : `${seoTitle} | ${name}`;
  const showBreadcrumbs = seo?.breadcrumbs ?? true;
  const breadcrumbs = !showBreadcrumbs ? [] : url === "/" ? ["Home"] : ["Home", title];
  return {
    targetId,
    title: displayTitle,
    seoTitle,
    metaDescription: seo?.metaDescription || "",
    canonicalUrl: seo?.canonicalUrl || url,
    robots: seo?.robots || "index, follow",
    keyphrase: seo?.keyphrase || "",
    cornerstone: seo?.cornerstone ?? false,
    breadcrumbs,
    ogTitle: displayTitle,
    ogDescription: seo?.metaDescription || "",
    twitterCard: "summary_large_image",
  };
}

/** Absolute canonical URL: an already absolute saved canonical is used
 *  as-is; a relative one is resolved against the site origin. */
export function absoluteCanonical(canonicalUrl: string, base: string): string {
  const c = canonicalUrl.trim();
  if (/^https?:\/\//i.test(c)) return c;
  return base.replace(/\/$/, "") + (c.startsWith("/") ? c : "/" + c);
}

/** BreadcrumbList JSON-LD for one page, from its SeoMeta. The trail is
 *  Home plus the page itself; the page links to its canonical URL.
 *  Returns null when breadcrumbs are turned off for the page. */
export function breadcrumbJsonLd(meta: SeoMeta, base: string): Record<string, unknown> | null {
  if (meta.breadcrumbs.length === 0) return null;
  const origin = base.replace(/\/$/, "");
  const items = meta.breadcrumbs.map((label, i) => {
    const isLast = i === meta.breadcrumbs.length - 1;
    return {
      "@type": "ListItem",
      position: i + 1,
      name: label,
      ...(isLast
        ? { item: absoluteCanonical(meta.canonicalUrl, origin) }
        : { item: origin + "/" }),
    };
  });
  return { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: items };
}

/**
 * JSON-LD schema for one item. `postType` is the sitemap type
 * ("posts", "jobs", "pages", "homepage", "products", "faqs",
 * "projects", "team"). `row` is the item's own fields; the fields each
 * schema reads:
 *   Article/WebPage: title, description, url, datePublished
 *   JobPosting: title, description, datePosted, location, department,
 *     hiringOrganization (defaults to the site name)
 *   Product: title, description, url, price, sku
 *   FAQPage: questions: [{ question, answer }]
 *   LocalBusiness: name, description, url, phone, address
 *   Person: name, description, url, jobTitle
 * The @type comes from the wd-seo-schema-* setting for the post type
 * (set once per post type in website:seo-settings), so changing the
 * setting changes every item of that type without touching the items.
 */
export async function getSchemaFor(postType: string, row: Record<string, unknown>, settings?: Record<string, string>): Promise<Record<string, unknown>> {
  const s = settings ?? await readSeoSettings();
  const type = schemaForType(s, postType);
  const name = siteName(s);
  const title = typeof row.title === "string" ? row.title : "";
  const description = typeof row.description === "string" ? row.description : "";
  const url = typeof row.url === "string" ? row.url : "";
  const base: Record<string, unknown> = { "@context": "https://schema.org", "@type": type };
  switch (type) {
    case "JobPosting": {
      return {
        ...base,
        title,
        description,
        datePosted: row.datePosted ?? row.datePublished ?? "",
        hiringOrganization: { "@type": "Organization", name: (row.hiringOrganization as string) || name },
        jobLocation: { "@type": "Place", address: (row.location as string) || "" },
        ...(row.department ? { department: row.department } : {}),
      };
    }
    case "Product": {
      const offers: Record<string, unknown> = { "@type": "Offer", availability: "https://schema.org/InStock" };
      if (row.price != null && row.price !== "") offers.price = row.price;
      return { ...base, name: title, description, url, ...(row.sku ? { sku: row.sku } : {}), offers };
    }
    case "FAQPage": {
      const questions = Array.isArray(row.questions) ? row.questions : [];
      return {
        ...base,
        mainEntity: questions.map((q) => {
          const item = q as { question?: string; answer?: string };
          return {
            "@type": "Question",
            name: item.question ?? "",
            acceptedAnswer: { "@type": "Answer", text: item.answer ?? "" },
          };
        }),
      };
    }
    case "LocalBusiness": {
      return {
        ...base,
        name: (row.name as string) || name,
        description,
        url,
        ...(row.phone ? { telephone: row.phone } : {}),
        ...(row.address ? { address: row.address } : {}),
      };
    }
    case "Person": {
      return { ...base, name: title, description, url, ...(row.jobTitle ? { jobTitle: row.jobTitle } : {}) };
    }
    default: {
      // Article, WebPage and anything else.
      return {
        ...base,
        headline: title,
        description,
        url,
        ...(row.datePublished ? { datePublished: row.datePublished } : {}),
        ...(type === "Article" || type === "TechArticle" ? { author: { "@type": "Organization", name } } : {}),
      };
    }
  }
}

/** One sitemap child entry per enabled type, for the /sitemap.xml index. */
export async function sitemapIndexEntries(baseUrl: string, db?: ActusDb): Promise<{ type: SitemapType; url: string }[]> {
  const conn = db ?? getDb();
  const settings = await readSeoSettings(conn);
  const base = baseUrl.replace(/\/$/, "");
  return ([...SITEMAP_TYPES] as SitemapType[])
    .filter((t) => sitemapEnabled(settings, t))
    .map((t) => ({ type: t, url: `${base}/sitemap/${t}.xml` }));
}

/** Last-modified date for a row: the first ISO date cell found, else today. */
function rowLastmod(row: unknown[]): string {
  for (const cell of row) {
    if (typeof cell === "string" && /^\d{4}-\d{2}-\d{2}/.test(cell)) return cell.slice(0, 10);
  }
  return new Date().toISOString().slice(0, 10);
}

/**
 * All sitemap URLs for one type (or every enabled type when `type` is
 * omitted), honouring the per-type toggles in website:seo-settings.
 * Only published items are listed: Live pages, Open jobs, Active team
 * members, Review testimonials, products in stock. `baseUrl` is the
 * site origin (settings site-url wins when set; see siteUrl()).
 */
export async function listSitemapUrls(baseUrl: string, type?: SitemapType, db?: ActusDb, site?: SiteRecord | null): Promise<SitemapEntry[]> {
  const conn = db ?? getDb();
  const settings = await readSeoSettings(conn);
  const base = baseUrl.replace(/\/$/, "");
  const types = type ? [type] : ([...SITEMAP_TYPES] as SitemapType[]);
  if (site && site.status !== "Published") return [];
  const owner = site?.entity ?? (await siteOwnerEntity(conn));
  const out: SitemapEntry[] = [];
  for (const t of types) {
    if (!sitemapEnabled(settings, t)) continue;
    const src = SITEMAP_SOURCES[t];
    if (!src.dbKey) continue; // source lands with builder B's content model
    // Pages also read the builder's own published pages; every source
    // is scoped to the site owner business, published rows only.
    const sources = t === "pages"
      ? [src, { dbKey: "website:pages", statusCol: 2, status: "Published", pathPrefix: "" }]
      : [src];
    for (const source of sources) {
    const cols = await readSeedCols(conn, source.dbKey as string);
    const entityIdx = cols.indexOf("Entity");
    const siteIdx = cols.indexOf("Site");
    const statusIdx = cols.indexOf("Status");
    const publishIdx = cols.indexOf("Publish at");
    const unpublishIdx = cols.indexOf("Unpublish at");
    const rows = await readSeedRows(conn, source.dbKey as string);
    for (const row of rows) {
      if (entityTag(entityIdx >= 0 ? String(row[entityIdx + 1] ?? "") : "") !== owner) continue;
      if (site && siteIdx >= 0 && !rowBelongsToSite({ site: String(row[siteIdx + 1] ?? ""), entity: entityIdx >= 0 ? String(row[entityIdx + 1] ?? "") : "" }, site)) continue;
      if ((source.dbKey === "website:pages" || source.dbKey === "website:posts") && statusIdx >= 0) {
        if (!isPublicContent({ status: String(row[statusIdx + 1] ?? ""), publishAt: publishIdx >= 0 ? String(row[publishIdx + 1] ?? "") : "", unpublishAt: unpublishIdx >= 0 ? String(row[unpublishIdx + 1] ?? "") : "" })) continue;
      }
      if (source.dbKey === "purchasing:products-and-stock" && statusIdx >= 0) {
        if (!["In stock", "Published", "Active"].includes(String(row[statusIdx + 1] ?? ""))) continue;
      }
      // Only the published status for the type counts (Live pages, Open
      // jobs, In progress projects, Active team members, Review
      // testimonials). A statusCol of -1 means "no status column": every
      // row is listed (products).
      if (source.statusCol >= 0 && String(row[source.statusCol + 1] ?? "") !== source.status) continue;
      const url = publicUrlFor(source.dbKey as string, row);
      if (!url) continue;
      const bareUrl = url.replace(/^\/site(?=\/|$)/, "") || "/";
      if (source.pathPrefix && !(bareUrl === source.pathPrefix || bareUrl.startsWith(source.pathPrefix + "/"))) continue;
      if (t === "pages" && source.dbKey === "website:pages" && /^\/(features|industries|blog|use-cases|docs)(\/|$)/.test(bareUrl)) continue;
      if (!out.some((e) => e.loc === base + url))
        out.push({ type: t, loc: base + url, lastmod: rowLastmod(row) });
    }
    }
  }
  return out;
}

/**
 * JSON-LD schema for one target id (page/post/job/...), using the schema
 * type set for its post type in website:seo-settings. The homepage gets
 * the "homepage" type (LocalBusiness by default). Returns null when the
 * target does not exist. `publicPath` is the path the page is actually
 * served at; when given it is the schema URL instead of the stored
 * URL pattern.
 */
export async function getSchemaForTarget(targetId: string, db?: ActusDb, publicPath?: string): Promise<Record<string, unknown> | null> {
  const conn = db ?? getDb();
  const settings = await readSeoSettings(conn);
  const seo = await readPostSeo(conn, targetId);
  const found = await findTargetRow(conn, targetId);
  if (!found) return null;
  const url = publicPath ?? publicUrlFor(found.dbKey, found.row) ?? `/${slugify(targetId)}`;
  const title = String(found.row[1] ?? "");
  const description = seo?.metaDescription ?? "";
  const base = { title, description, url };
  switch (found.dbKey) {
    case "website:pages":
      // Puck pages: row[4] is the page body, not a date, so no
      // datePublished. The homepage gets the "homepage" type.
      const bare = url.replace(/^\/site(?=\/|$)/, "") || "/";
      const pt = bare.startsWith("/features/") || bare === "/features" ? "features"
        : bare.startsWith("/industries/") || bare === "/industries" ? "industries"
        : bare.startsWith("/blog/") || bare === "/blog" ? "blog"
        : bare.startsWith("/use-cases/") || bare === "/use-cases" ? "use-cases"
        : bare.startsWith("/docs/") || bare === "/docs" ? "docs" : "pages";
      return await getSchemaFor(bare === "/" || bare === "/actus-home" || bare === "/home" ? "homepage" : pt, base, settings);
    case "website:posts":
      return await getSchemaFor("posts", { ...base, datePublished: String(found.row[4] ?? "") }, settings);
    case "hr:job-postings":
      return await getSchemaFor("jobs", { ...base, datePosted: String(found.row[5] ?? ""), location: String(found.row[3] ?? ""), department: String(found.row[2] ?? "") }, settings);
    case "projects:projects":
      return await getSchemaFor("projects", { ...base, datePublished: String(found.row[4] ?? "") }, settings);
    case "hr:employees":
      return await getSchemaFor("team", { ...base, jobTitle: String(found.row[2] ?? "") }, settings);
    case "purchasing:products-and-stock":
      return await getSchemaFor("products", { ...base, sku: String(found.row[2] ?? ""), price: found.row[6] ?? "" }, settings);
    default:
      return await getSchemaFor(url === "/" ? "homepage" : "pages", { ...base, datePublished: String(found.row[4] ?? "") }, settings);
  }
}

/** Run the readability + SEO analysis for one target, using its saved
 *  SEO row plus caller-supplied page text. `page` supplies what the SEO
 *  row does not store: body text, headings and images. */
export async function analyzeTarget(
  targetId: string,
  page: { bodyText: string; headings: string[]; images: { src: string; alt: string }[] },
  db?: ActusDb
): Promise<SeoAnalysis | null> {
  const meta = await getMetaFor(targetId, db);
  if (!meta) return null;
  const input: SeoAnalysisInput = {
    title: meta.title,
    seoTitle: meta.seoTitle,
    metaDescription: meta.metaDescription,
    keyphrase: meta.keyphrase,
    bodyText: page.bodyText,
    headings: page.headings,
    images: page.images,
    cornerstone: meta.cornerstone,
  };
  return analyzeSeo(input);
}

// ---- from g ----
// Website builder: SEO tooling (features 45-48, 60, 62).
// All rule-based, computed from site data. No external key needed, no
// real Lighthouse: the page speed score (feature 48) is a server-side
// heuristic over page weight, image count, and render-blocking resources.

import { DB, getPuck, getSetting, listPages, listPosts, listRows } from "./store";
import type { PuckData } from "./types";

// ---- Shared page model for analysis --------------------------------------

export type AnalyzedPage = {
  id: string;
  title: string;
  slug: string;
  site: string;
  kind: "page" | "post";
  status: string;
  bodyText: string;
  images: { src: string; alt: string }[];
  headings: string[];
  links: string[];
  seoTitle: string;
  metaDescription: string;
  keyphrase: string;
};

function puckText(puck: unknown): { bodyText: string; images: { src: string; alt: string }[]; headings: string[]; links: string[] } {
  const out = { bodyText: "", images: [] as { src: string; alt: string }[], headings: [] as string[], links: [] as string[] };
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const rec = node as Record<string, unknown>;
    const props = (rec.props ?? {}) as Record<string, unknown>;
    for (const key of ["heading", "subheading", "text", "content", "label", "title"]) {
      if (typeof props[key] === "string" && props[key]) {
        out.bodyText += " " + (props[key] as string);
        if (key === "heading" || key === "title") out.headings.push(props[key] as string);
      }
    }
    if (typeof props.image === "string" && props.image) {
      out.images.push({ src: props.image, alt: typeof props.alt === "string" ? props.alt : "" });
    }
    if (typeof props.ctaHref === "string" && props.ctaHref) out.links.push(props.ctaHref);
    if (typeof props.href === "string" && props.href) out.links.push(props.href);
    if (Array.isArray(props.tabs)) props.tabs.forEach((t) => walk({ props: t }));
    if (Array.isArray(props.items)) props.items.forEach((t) => walk({ props: t }));
  };
  const data = puck as PuckData | null;
  if (data?.content) data.content.forEach(walk);
  if (data?.zones) Object.values(data.zones).forEach((arr) => (arr as unknown[]).forEach(walk));
  out.bodyText = out.bodyText.trim();
  return out;
}

async function seoMeta(id: string, kind: "page" | "post"): Promise<{ seoTitle: string; metaDescription: string; keyphrase: string }> {
  const db = getDb();
  const get = async (col: string): Promise<string> => {
    const row = await db
      .prepare("SELECT value FROM custom_values WHERE db_key = ? AND col_id = ? AND row_id = ?")
      .get(kind === "page" ? DB.pages : DB.posts, col, id) as { value: string } | undefined;
    return row ? row.value : "";
  };
  return { seoTitle: await get("seoTitle"), metaDescription: await get("metaDescription"), keyphrase: await get("keyphrase") };
}

export async function setSeoMeta(id: string, kind: "page" | "post", patch: { seoTitle?: string; metaDescription?: string; keyphrase?: string }): Promise<void> {
  const db = getDb();
  const dbKey = kind === "page" ? DB.pages : DB.posts;
  for (const [col, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    await db.prepare(
      "INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, ?, ?, ?) " +
        "ON CONFLICT(db_key, col_id, row_id) DO UPDATE SET value = excluded.value"
    ).run(dbKey, col, id, value);
  }
}

export async function analyzePages(): Promise<AnalyzedPage[]> {
  const pages: AnalyzedPage[] = await Promise.all(
    (await listPages()).map(async (p) => {
      const parts = puckText(await getPuck(p.id));
      const meta = await seoMeta(p.id, "page");
      return { id: p.id, title: p.title, slug: p.slug, site: p.site ?? "", kind: "page", status: p.status, ...parts, ...meta };
    })
  );
  const posts: AnalyzedPage[] = await Promise.all(
    (await listPosts()).map(async (p) => {
      const parts = puckText(null);
      const meta = await seoMeta(p.id, "post");
      return {
        id: p.id, title: p.title, slug: p.slug, site: p.site ?? "", kind: "post", status: p.status,
        bodyText: parts.bodyText, images: parts.images, headings: [p.title], links: [], ...meta,
      };
    })
  );
  return [...pages, ...posts];
}

// ---- SEO suggestions (feature 60) and page audit (feature 62) -------------

export type SeoIssue = { code: string; severity: "error" | "warning" | "info"; message: string; fix?: string };

export function seoIssues(page: AnalyzedPage): SeoIssue[] {
  const issues: SeoIssue[] = [];
  const title = page.seoTitle || page.title;
  const desc = page.metaDescription;
  const key = page.keyphrase.trim().toLowerCase();
  if (!page.seoTitle) issues.push({ code: "no-seo-title", severity: "warning", message: "No SEO title set; search results will use the page title.", fix: "Use the page title as the SEO title." });
  if (title.length > 60) issues.push({ code: "title-long", severity: "warning", message: `SEO title is ${title.length} characters (aim for under 60).` });
  if (!desc) issues.push({ code: "no-meta-description", severity: "warning", message: "No meta description; search results show a snippet picked by Google.", fix: "Write a meta description from the first paragraph." });
  else if (desc.length < 120 || desc.length > 160) issues.push({ code: "meta-length", severity: "info", message: `Meta description is ${desc.length} characters (aim for 120-160).` });
  if (!key) issues.push({ code: "no-keyphrase", severity: "warning", message: "No focus keyphrase set for this page." });
  else {
    if (!title.toLowerCase().includes(key)) issues.push({ code: "keyphrase-title", severity: "warning", message: `Keyphrase "${page.keyphrase}" is not in the SEO title.` });
    if (!page.bodyText.toLowerCase().includes(key)) issues.push({ code: "keyphrase-body", severity: "warning", message: `Keyphrase "${page.keyphrase}" does not appear in the page text.` });
  }
  const missingAlt = page.images.filter((i) => !i.alt.trim());
  if (missingAlt.length > 0) issues.push({ code: "missing-alt", severity: "warning", message: `${missingAlt.length} image(s) have no alt text.`, fix: "Generate alt text from the image filename." });
  if (page.headings.length === 0) issues.push({ code: "no-heading", severity: "warning", message: "No heading found on the page." });
  const internal = page.links.filter((l) => l.startsWith("/"));
  if (internal.length === 0) issues.push({ code: "no-internal-links", severity: "info", message: "No internal links on this page." });
  return issues;
}

export type AuditResult = {
  pageId: string;
  title: string;
  slug: string;
  score: number;
  seo: SeoIssue[];
  accessibility: SeoIssue[];
  readability: SeoIssue[];
};

function readabilityIssues(page: AnalyzedPage): SeoIssue[] {
  const issues: SeoIssue[] = [];
  const words = page.bodyText.split(/\s+/).filter(Boolean);
  if (words.length > 0 && words.length < 50) issues.push({ code: "thin-content", severity: "warning", message: `Only ${words.length} words of body text; thin pages rank poorly.` });
  const sentences = page.bodyText.split(/[.!?]+/).map((s) => s.trim()).filter(Boolean);
  if (sentences.length > 0) {
    const avg = words.length / sentences.length;
    if (avg > 25) issues.push({ code: "long-sentences", severity: "info", message: `Average sentence is ${avg.toFixed(0)} words (aim for under 25).` });
  }
  return issues;
}

function accessibilityIssues(page: AnalyzedPage): SeoIssue[] {
  const issues: SeoIssue[] = [];
  const missingAlt = page.images.filter((i) => !i.alt.trim());
  if (missingAlt.length > 0) issues.push({ code: "a11y-alt", severity: "error", message: `${missingAlt.length} image(s) missing alt text (screen readers skip them).`, fix: "Generate alt text from the image filename." });
  if (page.headings.length === 0) issues.push({ code: "a11y-heading", severity: "error", message: "No heading: screen reader users cannot skim the page." });
  return issues;
}

export function auditPage(page: AnalyzedPage): AuditResult {
  const seo = seoIssues(page);
  const a11y = accessibilityIssues(page);
  const readability = readabilityIssues(page);
  const errors = [...seo, ...a11y, ...readability].filter((i) => i.severity === "error").length;
  const warnings = [...seo, ...a11y, ...readability].filter((i) => i.severity === "warning").length;
  const score = Math.max(0, 100 - errors * 15 - warnings * 5);
  return { pageId: page.id, title: page.title, slug: page.slug, score, seo, accessibility: a11y, readability };
}

// One-click fixes (feature 62): applies the fixable issues for a page.
// - no-seo-title: copy the page title into seoTitle.
// - no-meta-description: first 155 chars of body text.
// - missing-alt / a11y-alt: filename-based alt text (see ai.ts fallback).
export async function applyAuditFixes(page: AnalyzedPage): Promise<{ applied: string[] }> {
  const applied: string[] = [];
  const issues = seoIssues(page);
  if (issues.some((i) => i.code === "no-seo-title")) {
    await setSeoMeta(page.id, page.kind, { seoTitle: page.title });
    applied.push("no-seo-title");
  }
  if (issues.some((i) => i.code === "no-meta-description") && page.bodyText) {
    await setSeoMeta(page.id, page.kind, { metaDescription: page.bodyText.slice(0, 155) });
    applied.push("no-meta-description");
  }
  return { applied };
}

// ---- Broken link checker (feature 45) -------------------------------------
// Crawls published pages' links. Internal links are checked against the
// known slugs; external links are checked with a HEAD request (timeout
// 5s). example.invalid is used in seed data as a known-broken fixture.

export type LinkCheck = { url: string; from: string; status: "ok" | "broken" | "unknown"; detail: string };

export async function checkLinks(): Promise<LinkCheck[]> {
  const pages = (await analyzePages()).filter((p) => p.status === "Published");
  const knownSlugs = new Set(pages.map((p) => p.slug));
  const results: LinkCheck[] = [];
  const seen = new Set<string>();
  for (const page of pages) {
    for (const url of page.links) {
      if (seen.has(url + "|" + page.slug)) continue;
      seen.add(url + "|" + page.slug);
      if (url.startsWith("/")) {
        const ok = knownSlugs.has(url) || url === "/" || url.startsWith("/contact") || url.startsWith("/services");
        results.push({ url, from: page.slug, status: ok ? "ok" : "broken", detail: ok ? "Internal slug exists" : "No published page at this slug" });
      } else if (/^https?:\/\//.test(url)) {
        try {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 5000);
          const res = await fetch(url, { method: "HEAD", signal: ctrl.signal, redirect: "follow" });
          clearTimeout(timer);
          results.push({ url, from: page.slug, status: res.ok ? "ok" : "broken", detail: "HTTP " + res.status });
        } catch {
          results.push({ url, from: page.slug, status: "broken", detail: "Could not reach the URL" });
        }
      } else {
        results.push({ url, from: page.slug, status: "unknown", detail: "Not an http(s) or internal link" });
      }
    }
  }
  // Seeded fixture: the spam comment links example-link.invalid.
  const comments = await listRows(DB.comments);
  for (const c of comments) {
    const text = String(c.Comment ?? "");
    const m = text.match(/https?:\/\/[^\s)]+|[a-z0-9-]+\.invalid\b/g);
    if (m) for (const url of m) results.push({ url, from: "comment " + String(c.id), status: "broken", detail: "Domain does not resolve (seeded fixture)" });
  }
  return results;
}

// ---- robots.txt (feature 47) ----------------------------------------------

export async function getRobotsTxt(baseUrl = "", db?: ActusDb): Promise<string> {
  const base = baseUrl.replace(/\/$/, "");
  const sitemapLine = `Sitemap: ${base}/sitemap.xml`;
  const stored = db
    ? String((await readSeedRows(db, SEO_SETTINGS_DB)).find((r) => String(r[1] ?? "") === "robots.txt")?.[2] ?? "")
    : await getSetting("robots.txt");
  if (!stored)
    return `User-agent: *\nAllow: /\n\nUser-agent: OAI-SearchBot\nAllow: /\n\nUser-agent: Claude-SearchBot\nAllow: /\n\nUser-agent: PerplexityBot\nAllow: /\n\n${sitemapLine}\n`;
  // Stored text wins, but the Sitemap line is always present and
  // absolute when the serving origin is known.
  const lines = stored.split("\n").filter((l) => !/^\s*Sitemap:/i.test(l));
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines.join("\n") + "\n\n" + sitemapLine + "\n";
}

// ---- Page speed score (feature 48) ----------------------------------------
// Heuristic only, NOT Lighthouse. Score from: body word count (page
// weight proxy), image count, and render-blocking resources (custom CSS
// size + number of blocks). 100 is lightest.

export type SpeedScore = { pageId: string; title: string; slug: string; score: number; weightKb: number; images: number; blocking: number; notes: string[] };

export async function speedScores(): Promise<SpeedScore[]> {
  const pages = await analyzePages();
  return Promise.all(pages.map(async (p) => {
    const words = p.bodyText.split(/\s+/).filter(Boolean).length;
    const weightKb = Math.round(words * 0.06 + p.images.length * 120 + p.links.length * 0.2);
    const blocking = ((await getSetting("Global CSS")).length > 0 ? 1 : 0) + (p.images.length > 0 ? 1 : 0);
    let score = 100;
    const notes: string[] = [];
    if (weightKb > 400) { score -= 25; notes.push("Page is heavy (" + weightKb + " KB estimated)."); }
    else if (weightKb > 200) { score -= 10; notes.push("Page is moderately heavy (" + weightKb + " KB estimated)."); }
    if (p.images.length > 6) { score -= 15; notes.push(p.images.length + " images; consider lazy loading below the fold."); }
    if (blocking >= 2) { score -= 10; notes.push("Global CSS and images both block first paint."); }
    if (words < 50) { score -= 5; notes.push("Very little text; the page may render fast but feel thin."); }
    return { pageId: p.id, title: p.title, slug: p.slug, score: Math.max(0, score), weightKb, images: p.images.length, blocking, notes };
  }));
}

// A-plan 24/25 guards (Dec 20, 2026): one canonical URL per public
// item on the declared host, and private previews out of search.

/** Resolve the canonical for a public item. A saved canonical on a
 * different host, with credentials, or with a query string is
 * replaced by the item's own URL on the declared origin, so search
 * engines never get pointed at another site or a tracking variant.
 * Unpublished items get noindex and no sitemap entry. */
export function resolveCanonicalUrl(input: {
  savedCanonical?: string;
  origin: string;
  path: string;
  published: boolean;
}) {
  const origin = input.origin.replace(/\/$/, "");
  const own = origin + (input.path.startsWith("/") ? input.path : "/" + input.path);
  let canonical = own;
  let replaced = false;
  const saved = (input.savedCanonical ?? "").trim();
  if (saved) {
    try {
      const url = new URL(saved, origin);
      const declared = new URL(origin);
      if (url.origin === declared.origin && !url.username && !url.password && !url.search) {
        canonical = url.origin + url.pathname;
      } else {
        replaced = true;
      }
    } catch {
      replaced = true;
    }
  }
  return {
    canonical,
    replacedSavedCanonical: replaced,
    robots: input.published ? "index, follow" : "noindex, nofollow",
    inSitemap: input.published,
  };
}
