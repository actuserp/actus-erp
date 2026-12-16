// Public branded 404 (W5): an actual missing route renders the
// public site's published 404 page design with HTTP 404. A draft
// 404 design is never disclosed; without a published one, recovery
// links render inside the site layout's main.
import { headers } from "next/headers";
import { getDb } from "@/lib/db";
import { findPublishedPage, getSite } from "@/lib/website/data";
import { parsePuckBody } from "@/lib/website/puck-data";
import { loadWebsiteBlockData, resolveBoundTemplate } from "@/lib/website/builder-server";
import { PuckBlocks } from "@/lib/website/render-components";
import { loadSiteDesign } from "@/lib/website/access";

export const dynamic = "force-dynamic";

export default async function SiteNotFound() {
  const site = await getSite((await headers()).get("host")).catch(() => null);
  const page = site ? await findPublishedPage("404", site).catch(() => null) : null;
  if (site && page) {
    const data = await resolveBoundTemplate(getDb(), parsePuckBody(page.body), site.entity);
    if (data) {
      const blockData = await loadWebsiteBlockData(getDb(), data, site.entity, {
        site, audience: "public", pageSlug: "404",
      });
      return (
        <PuckBlocks
          data={data}
          blockData={blockData}
          siteName={site.name}
          siteDesign={await loadSiteDesign(getDb(), site).catch(() => null)}
          chrome={false}
        />
      );
    }
  }
  return (
    <div style={{ maxWidth: 800, margin: "0 auto", padding: 24 }}>
      <h1>Page not found</h1>
      <p>That page does not exist or has moved.</p>
      <p>
        <a href="/site/features">Features</a> · <a href="/site/industries">Industries</a> ·{" "}
        <a href="/site/pricing">Pricing</a> · <a href="/site/waitlist">Join the waitlist</a>
      </p>
    </div>
  );
}
