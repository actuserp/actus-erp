// Branded staging 404 (W5): an actual missing staging route renders
// the site's own 404 design with HTTP 404. The design shows only
// when published or when the signed-in user owns the site; a draft
// design is never disclosed to anonymous visitors.
import { headers } from "next/headers";
import { getDb } from "@/lib/db";
import { getSessionUserFromHeaders } from "@/lib/auth";
import { getPuck, listPages, listSites } from "@/lib/website/store";
import { validatePuckData } from "@/lib/website/puck-data";
import { loadWebsiteBlockData, resolveBoundTemplate } from "@/lib/website/builder-server";
import { WebsiteDataProvider, WebsitePageBlocks } from "@/components/website/block-components";
import { bareStagingSlug, pickNotFoundPage, stagingSlugify } from "@/lib/website/staging";
import { loadSiteDesign } from "@/lib/website/access";

export const dynamic = "force-dynamic";

export default async function StagingNotFound() {
  const pathname = (await headers()).get("x-actus-pathname") ?? "";
  const siteSlug = pathname.split("/").filter(Boolean)[1] ?? "";
  const allSites = await listSites().catch(() => []);
  const byId = allSites.find((s) => s.id === siteSlug);
  const bySlug = allSites.filter((s) => stagingSlugify(s.name) === bareStagingSlug(siteSlug));
  const site = byId ?? (bySlug.length === 1 ? bySlug[0] : null);
  const session = await getSessionUserFromHeaders().catch(() => null);
  const page = site ? pickNotFoundPage(site, await listPages().catch(() => []), session?.entities ?? null) : null;
  if (site && page) {
    const data = await resolveBoundTemplate(getDb(), validatePuckData(await getPuck(page.id)), site.entity);
    if (data) {
      const blockData = await loadWebsiteBlockData(getDb(), data, site.entity || null, {
        site: { id: site.id, name: site.name, entity: site.entity, domain: site.domain, status: site.status },
        audience: "public", pageSlug: "404",
      });
      const siteDesign = await loadSiteDesign(getDb(), { id: site.id, name: site.name, entity: site.entity, domain: site.domain, status: site.status });
      return (
        <div>
          <div style={{ background: "#fef3c7", color: "#92400e", padding: "0.4rem 1rem", textAlign: "center", fontSize: "0.85rem", fontFamily: "system-ui" }}>
            Staging preview. Page not found (404). Site: {site.name}
          </div>
          <WebsiteDataProvider data={{ ...blockData, stagingBase: `/website-preview/${siteSlug}` }}>
            <WebsitePageBlocks data={data} siteName={site.name} siteDesign={siteDesign} />
          </WebsiteDataProvider>
        </div>
      );
    }
  }
  return (
    <main style={{ fontFamily: "system-ui", padding: "2rem", maxWidth: 800, margin: "0 auto" }}>
      <h1>Page not found</h1>
      <p>That page does not exist or has moved.</p>
      {site ? (
        <p>
          <a href={`/website-preview/${siteSlug}/features`}>Features</a> ·{" "}
          <a href={`/website-preview/${siteSlug}/industries`}>Industries</a> ·{" "}
          <a href={`/website-preview/${siteSlug}/pricing`}>Pricing</a> ·{" "}
          <a href={`/website-preview/${siteSlug}/waitlist`}>Join the waitlist</a>
        </p>
      ) : null}
    </main>
  );
}
