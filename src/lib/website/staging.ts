// Staging preview resolution (Dec 15, 2026 staging 404 fix).
// Page slugs store bare ("actus-home"); URL paths carry a leading
// slash ("/actus-home"). Both sides normalize before comparing.
// Published pages resolve for anyone. Unpublished pages resolve
// only when the signed-in user's business access includes the
// owning business; everyone else gets null, which the route turns
// into a plain 404 with no content or existence signal.

export function stagingSlugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export function bareStagingSlug(value: string): string {
  return value.trim().toLowerCase().replace(/^\/+|\/+$/g, "");
}

import { entityTag, isPublicContent, rowBelongsToSite } from "./access";

export type StagingSite = { id?: string; name: string; entity: string };
export type StagingPage = {
  id?: string;
  site?: string;
  slug: string;
  status: string;
  entity?: string;
  publishAt?: string;
  unpublishAt?: string;
};

export function sessionOwnsSite(site: StagingSite, sessionEntities: string[] | null): boolean {
  return !!sessionEntities && !!site.entity && sessionEntities.includes(site.entity);
}

export function resolveStagingPage<S extends StagingSite, P extends StagingPage>(
  sites: S[],
  pages: P[],
  siteSlug: string,
  slugParts: string[] | undefined,
  sessionEntities: string[] | null
): { site: S; page: P } | null {
  const byId = sites.find((s) => s.id && s.id === siteSlug);
  const bySlug = sites.filter((s) => stagingSlugify(s.name) === bareStagingSlug(siteSlug));
  // Duplicate site rows with one name (seeded wb-site-actus next
  // to a live generated-id row) resolve to the canonical row
  // instead of 404ing every staging page.
  const site = byId ?? (bySlug.length === 1 ? bySlug[0]
    : bySlug.find((s) => s.id === "wb-site-actus") ?? bySlug[0] ?? null);
  if (!site) return null;
  const path = bareStagingSlug((slugParts ?? []).join("/"));
  // A blank Site cell is ambiguous when the business has two sites
  // (W1): it renders under neither until an owner assigns it.
  const siblingSites = sites.filter((s) => entityTag(s.entity) === entityTag(site.entity)).length;
  const belongs = (p: P) =>
    !(siblingSites > 1 && !String(p.site ?? "").trim()) &&
    rowBelongsToSite({ site: p.site, entity: p.entity }, { id: site.id ?? "", name: site.name, entity: entityTag(site.entity), domain: "", status: "" });
  // Prefer the stable Actus draft for the owner only. An unpublished
  // draft must never shadow an existing public page for a visitor.
  const canonical = (path === "" || path === "actus-home") && sessionOwnsSite(site, sessionEntities)
    ? pages.find(p => p.id === "wb-actus-home" && belongs(p) && bareStagingSlug(p.slug) === "actus-home")
    : undefined;
  const page = canonical ?? pages.find((p) => belongs(p) && bareStagingSlug(p.slug) === path)
    ?? (path === "" ? pages.find((p) => belongs(p) && ["actus-home", "home", ""].includes(bareStagingSlug(p.slug))) : undefined);
  if (!page) return null;
  if (!isPublicContent(page)) {
    const owns =
      sessionOwnsSite(site, sessionEntities) &&
      (sessionEntities ?? []).includes(entityTag(page.entity));
    if (!owns) return null;
  }
  return { site, page };
}

/**
 * Branded missing-page design for an actual missing route (W5):
 * the site's own 404 page, only when it belongs to that site and
 * is either public or the caller owns the site. A draft 404 design
 * is never disclosed to anonymous visitors.
 */
export function pickNotFoundPage<P extends StagingPage & { id?: string }>(
  site: StagingSite,
  pages: P[],
  sessionEntities: string[] | null
): P | null {
  // A blank Site cell never proves ownership of the design (W1).
  const belongs = (p: P) =>
    !!String(p.site ?? "").trim() &&
    rowBelongsToSite({ site: p.site, entity: p.entity }, { id: site.id ?? "", name: site.name, entity: entityTag(site.entity), domain: "", status: "" });
  const page = pages.find((p) => belongs(p) && bareStagingSlug(p.slug) === "404");
  if (!page) return null;
  if (isPublicContent(page)) return page;
  return sessionOwnsSite(site, sessionEntities) ? page : null;
}
