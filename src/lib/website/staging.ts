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

export type StagingSite = { name: string; entity: string };
export type StagingPage = {
  site?: string;
  slug: string;
  status: string;
  entity?: string;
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
  const site = sites.find((s) => stagingSlugify(s.name) === bareStagingSlug(siteSlug));
  if (!site) return null;
  const path = bareStagingSlug((slugParts ?? []).join("/"));
  const page = pages.find((p) => p.site === site.name && bareStagingSlug(p.slug) === path)
    ?? (path === "" ? pages.find((p) => p.site === site.name && ["actus-home", "home", ""].includes(bareStagingSlug(p.slug))) : undefined);
  if (!page) return null;
  if (page.status !== "Published") {
    const owns =
      sessionOwnsSite(site, sessionEntities) &&
      (!page.entity || (sessionEntities ?? []).includes(page.entity));
    if (!owns) return null;
  }
  return { site, page };
}
