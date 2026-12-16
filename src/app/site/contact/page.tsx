// Contact page: the builder page with slug "contact" wins (F26);
// the static form is only the fallback when no builder page is
// published for this site.
import { loadForm } from "@/lib/website/render";
import { FormBlock } from "@/components/website/blocks";
import { headers } from "next/headers";
import { findPublishedPage, getSite } from "@/lib/website/data";
import { parsePuckBody } from "@/lib/website/puck-data";
import { PuckBlocks } from "@/lib/website/render-components";
import { loadWebsiteBlockData, resolveBoundTemplate } from "@/lib/website/builder-server";
import { getDb } from "@/lib/db";
import { loadSiteDesign } from "@/lib/website/access";

export const dynamic = "force-dynamic";

export default async function ContactPage() {
  const site = await getSite((await headers()).get("host"));
  const page = site ? await findPublishedPage("contact", site) : null;
  if (site && page) {
    const data = await resolveBoundTemplate(getDb(), parsePuckBody(page.body), site.entity);
    if (data) {
      const blockData = await loadWebsiteBlockData(getDb(), data, site.entity, { site, pageSlug: "contact" });
      return <PuckBlocks data={data} blockData={blockData} siteName={site.name} siteDesign={await loadSiteDesign(getDb(), site)} chrome={false} />;
    }
  }
  const form = site ? await loadForm("wf-f1", site.entity) : null;
  return (
    <div style={{ maxWidth: 800, margin: "0 auto", padding: 24 }}>
      <h1>Contact</h1>
      {form ? <FormBlock form={form} /> : <p>The contact form is not available right now.</p>}
    </div>
  );
}
