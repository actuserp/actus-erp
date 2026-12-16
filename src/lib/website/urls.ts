// Public URL patterns for the website builder (V3).
// One place maps a seeded database key + row to the public URL that row
// is served at. The sitemap builder (seo.ts), the relation resolver
// (relations.ts) and the public renderer (builder B) all share this map,
// so a URL pattern changes in exactly one place.
//
// A row is the seeded row array: cells[0] is the row id, cells[1] is the
// title cell. Patterns that need a slug use slugify(title); pages use
// their stored Path cell instead (see pageUrlFor).

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Public URL prefix per seeded database key. Public pages serve
 * under /site (for example /site/jobs/<slug>), so every prefix carries
 * it; bare /jobs/... URLs 404. `null` means the type has
 *  no public listing yet (its post-type / taxonomy database lands with
 *  builder B's content model); those types stay out of the sitemap until
 *  a pattern is registered here. */
export const PUBLIC_URL_PATTERNS: Record<string, string | null> = {
  "marketing:website-pages": null, // pages carry their own Path cell
  "marketing:content-calendar": null, // posts: no blog-posts database yet (builder B)
  "hr:job-postings": "/site/jobs",
  "projects:projects": "/site/projects",
  "hr:employees": "/site/team",
  "purchasing:products-and-stock": "/site/products",
  "crm:referrals-and-reviews": "/site/testimonials",
  "research:features": null,
  "research:competitors": null,
  "research:modules": null,
};

/** Public URL for one seeded row, or null when the type has no pattern. */
export function publicUrlFor(dbKey: string, row: unknown[]): string | null {
  if (!Array.isArray(row) || typeof row[0] !== "string") return null;
  if (dbKey === "marketing:website-pages") {
    const path = typeof row[2] === "string" && row[2] ? row[2] : "/";
    return path.startsWith("/") ? path : "/" + path;
  }
  if (dbKey === "website:pages" || dbKey === "website:posts") {
    // The builder's own pages and posts serve at /site/<slug>, where the
    // slug is the stored Slug cell (row[2]), falling back to the title.
    const stored = typeof row[2] === "string" && row[2] ? row[2] : "";
    const slug = stored || slugify(typeof row[1] === "string" ? row[1] : String(row[0]));
    return slug ? `/site/${slug}` : null;
  }
  const prefix = PUBLIC_URL_PATTERNS[dbKey];
  if (prefix === undefined || prefix === null) return null;
  const title = typeof row[1] === "string" ? row[1] : String(row[0]);
  // A title cell that is a relation marker ("@co:co1") has no readable
  // slug; fall back to the row id so the URL stays stable and unique.
  const slug = title.startsWith("@") ? "" : slugify(title);
  return slug ? `${prefix}/${slug}` : `${prefix}/${row[0]}`;
}

/** Normalise a request path for redirect/sitemap matching: leading slash,
 *  no trailing slash (except the root), no query string or hash. */
export function normalizePath(raw: string): string {
  let p = raw.split("?")[0].split("#")[0].trim();
  if (!p.startsWith("/")) p = "/" + p;
  if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
  return p;
}

// ---- Editor segment + site-aware URLs (Batch 6b, F24/F25) -------------
/** Encode a page ID as ONE hash segment (slashes become %2F). */
export function encodeEditorSegment(id: string): string {
  return encodeURIComponent(id);
}
/** Decode once; legacy slash-bearing IDs (unencoded) pass through. */
export function decodeEditorSegment(segment: string): string {
  try { return decodeURIComponent(segment); } catch { return segment; }
}
export function editorHref(id: string): string {
  return `#/website/editor/${encodeEditorSegment(id)}`;
}

export type SiteUrlMode = "public" | "staging" | "canonical";
export type SiteUrlSite = { id?: string; name?: string; domain?: string };
/**
 * One site-aware URL builder for nav, canonical, schema, sitemap and
 * llms.txt. Public pages serve under /site/<slug> (home is /site);
 * staging serves under /website-preview/<stable site id>/<slug>;
 * canonical is the absolute public URL on the site domain or origin.
 * No campaign parameters are ever added.
 */
export function siteUrlFor(
  site: SiteUrlSite | null | undefined,
  slug: string,
  mode: SiteUrlMode = "public",
  origin = ""
): string {
  const bare = slug.trim().replace(/^\/+|\/+$/g, "");
  const isHome = bare === "" || bare === "home" || bare === "actus-home";
  if (mode === "staging") {
    const key = site?.id || slugify(site?.name ?? "main-site") || "main-site";
    return isHome ? `/website-preview/${key}` : `/website-preview/${key}/${bare}`;
  }
  const path = isHome ? "/site" : `/site/${bare}`;
  if (mode === "canonical") {
    const base = (site?.domain ? `https://${site.domain.replace(/^https?:\/\//, "").replace(/\/$/, "")}` : origin.replace(/\/$/, ""));
    return base ? base + path : path;
  }
  return path;
}
/** Rewrite a stored internal href for the surface being rendered. */
export function resolveSiteHref(href: string, opts: { stagingBase?: string; publicBase?: string } = {}): string {
  const h = href.trim();
  if (!h.startsWith("/") || h.startsWith("//")) return h;
  if (h.startsWith("/api/") || h === "/sitemap.xml" || h === "/llms.txt") return h;
  const [path, hash] = h.split("#");
  const suffix = hash ? `#${hash}` : "";
  const bare = path.replace(/^\/site(?=\/|$)/, "") || "/";
  if (opts.stagingBase) {
    if (path.startsWith("/website-preview/")) return h;
    return (bare === "/" ? opts.stagingBase : `${opts.stagingBase}${bare}`) + suffix;
  }
  if (opts.publicBase) {
    if (path === "/site" || path.startsWith("/site/")) return h;
    return (bare === "/" ? opts.publicBase : `${opts.publicBase}${bare}`) + suffix;
  }
  return h;
}
