// Staging preview: /website-preview/[site]/[slug...]
// Renders through the same shared block library as the editor and
// the public site. Published pages render for anyone. Draft and
// other unpublished pages render only for a signed-in user whose
// business access includes the owning business; everyone else gets
// a plain 404 with no page content, title, or existence signal.
// Page slugs are stored without a leading slash ("actus-home"),
// while the URL path carries one ("/actus-home"); both sides are
// normalized before comparing, which is the Dec 15, 2026 fix for
// the Actus draft staging 404. Gated pages ask for a portal token.
// The search slug logs the query and lists matching pages and posts.
import { notFound, permanentRedirect } from "next/navigation";
import { getDb } from "@/lib/db";
import { getSessionUserFromHeaders } from "@/lib/auth";
import { listPages, listPosts, listSites, getPuck } from "@/lib/website/store";
import { isPageGated, resolvePortalToken } from "@/lib/website/portal";
import { logSearch, trackEvent } from "@/lib/website/analytics";
import { validatePuckData } from "@/lib/website/puck-data";
import { loadWebsiteBlockData, resolveBoundTemplate } from "@/lib/website/builder-server";
import { WebsiteDataProvider, WebsitePageBlocks } from "@/components/website/block-components";
import { bareStagingSlug, resolveStagingPage, sessionOwnsSite, stagingSlugify } from "@/lib/website/staging";
import { ACTUS_SLUG_REDIRECTS } from "@/lib/website/actus-site";
import { isPublicContent, loadSiteDesign, rowBelongsToSite } from "@/lib/website/access";

export const dynamic = "force-dynamic";


export default async function StagingPreviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ site: string; slug?: string[] }>;
  searchParams: Promise<{ token?: string; q?: string }>;
}) {
  const { site: siteSlug, slug } = await params;
  const sp = await searchParams;
  const allSites = await listSites();
  const byId = allSites.find((s) => s.id === siteSlug);
  const bySlug = allSites.filter((s) => stagingSlugify(s.name) === bareStagingSlug(siteSlug));
  const site = byId ?? (bySlug.length === 1 ? bySlug[0] : bySlug.find(s => s.id === "wb-site-actus"));
  if (!site) notFound();
  const path = bareStagingSlug((slug ?? []).join("/"));
  if (ACTUS_SLUG_REDIRECTS[path]) permanentRedirect(`/website-preview/${siteSlug}/${ACTUS_SLUG_REDIRECTS[path]}`);

  // The signed-in owner check: session business access must include
  // the site owner tag. The page tag is checked too when present.
  const session = await getSessionUserFromHeaders();
  const ownsSite = sessionOwnsSite(site, session?.entities ?? null);

  if (path === "search") {
    const q = (sp.q ?? "").trim();
    const needle = q.toLowerCase();
    const visible = (row: { status: string; publishAt?: string; unpublishAt?: string }) =>
      isPublicContent(row) || ownsSite;
    const candidates = await listPages();
    const home = ownsSite && needle ? resolveStagingPage(allSites, candidates, siteSlug, [], session?.entities ?? null)?.page : null;
    const draft = home ? validatePuckData(await getPuck(home.id)) : null;
    const homeMatch = draft?.content.some(b =>
      [b.type, b.props.heading, b.props.subheading, b.props.ctaLabel, b.props.secondaryLabel]
        .some(value => typeof value === "string" && value.toLowerCase().includes(needle)));
    const pages = candidates.filter(
      (p) => rowBelongsToSite(p, site) && visible(p) && (!needle || p.title.toLowerCase().includes(needle) ||
        (homeMatch && home?.id === p.id))
    );
    const posts = (await listPosts()).filter(
      (p) => rowBelongsToSite(p, site) && visible(p) && (!needle || p.title.toLowerCase().includes(needle))
    );
    if (q) await logSearch(q, pages.length + posts.length, site.name);
    return (
      <main style={{ fontFamily: "system-ui", padding: "2rem" }}>
        <h1>Search {site.name}</h1>
        <form method="get">
          <input name="q" defaultValue={q} placeholder="Search the site" /> <button type="submit">Search</button>
        </form>
        {q ? (
          <>
            <p>{pages.length + posts.length} result(s) for {q}</p>
            <ul>
              {pages.map((p) => (
                <li key={p.id}><a href={`/website-preview/${siteSlug}/${bareStagingSlug(p.slug)}`}>{p.title}</a> (Page)</li>
              ))}
              {posts.map((p) => (
                <li key={p.id}><a href={`/website-preview/${siteSlug}/${bareStagingSlug(p.slug)}`}>{p.title}</a> (Post)</li>
              ))}
            </ul>
          </>
        ) : null}
      </main>
    );
  }

  const resolved = resolveStagingPage(allSites, await listPages(), siteSlug, slug, session?.entities ?? null);
  if (!resolved) notFound();
  const page = resolved.page;
  const portalOk = sp.token ? !!(await resolvePortalToken(sp.token, site)) : false;
  if ((await isPageGated(page.id)) && !portalOk && !ownsSite) {
    return (
      <main style={{ fontFamily: "system-ui", padding: "2rem" }}>
        <h1>Members only</h1>
        <p>This page is for clients only. Open it with your portal link.</p>
        <p><a href="/portal">Go to the client portal</a></p>
      </main>
    );
  }
  await trackEvent("Page view", page.title, page.slug, "Staging preview");
  const data = await resolveBoundTemplate(getDb(), validatePuckData(await getPuck(page.id)), site.entity);
  const blockData = data
    ? await loadWebsiteBlockData(getDb(), data, site.entity || null, { site, audience: ownsSite ? "editor" : "public", pageSlug: bareStagingSlug(page.slug) })
    : { jobs: [], records: {} };
  const siteDesign = await loadSiteDesign(getDb(), site);
  return (
    <div>
      <div style={{ background: "#fef3c7", color: "#92400e", padding: "0.4rem 1rem", textAlign: "center", fontSize: "0.85rem", fontFamily: "system-ui" }}>
        Staging preview. Not published. Site: {site.name} · Page: /{bareStagingSlug(page.slug)}
      </div>
      {data ? (
        <WebsiteDataProvider data={{ ...blockData, stagingBase: `/website-preview/${siteSlug}` }}>
          <WebsitePageBlocks data={data} siteName={site.name} siteDesign={siteDesign} />
        </WebsiteDataProvider>
      ) : (
        <main style={{ fontFamily: "system-ui", padding: "2rem" }}>
          <h1>{page.title}</h1>
          <p>No blocks yet. Open this page in the editor to add content.</p>
        </main>
      )}
    </div>
  );
}
