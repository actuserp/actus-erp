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
  const site = byId ?? (bySlug.length === 1 ? bySlug[0] : null);
  if (!site) return null;
  const path = bareStagingSlug((slugParts ?? []).join("/"));
  const belongs = (p: P) =>
    rowBelongsToSite({ site: p.site, entity: p.entity }, { id: site.id ?? "", name: site.name, entity: entityTag(site.entity), domain: "", status: "" });
  const page = pages.find((p) => belongs(p) && bareStagingSlug(p.slug) === path)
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
