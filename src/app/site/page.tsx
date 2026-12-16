// Public home page: renders the published page with slug "home".
// Falls back to a simple index of published pages and recent posts when
// no home page is published yet.
//
// Head tags come from the home page's per-post SEO row (f96), and the
// homepage emits its settings-driven schema (LocalBusiness by default)
// as JSON-LD.
import type { Metadata } from "next";
import { parsePuckBody } from "@/lib/website/puck-data";
import { findPublishedPage, getSite, listPages, listPublishedPosts, isPublished } from "@/lib/website/data";
import { headers } from "next/headers";
import { loadSiteDesign } from "@/lib/website/access";
import { PostCard, PuckBlocks } from "@/lib/website/render-components";
import { getDb } from "@/lib/db";
import { loadWebsiteBlockData, resolveBoundTemplate } from "@/lib/website/builder-server";
import { getSchemaForTarget } from "@/lib/website/seo";
import { absolutizeSchemaUrl, seoMetadataFor, siteOrigin } from "./seo-helpers";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const site = await getSite((await headers()).get("host"));
  const home = site ? await findPublishedPage("home", site) : null;
  if (!home) return { title: site?.name ?? "Main site" };
  return seoMetadataFor(home.id, "/", { title: home.title });
}

export default async function SiteHomePage() {
  const site = await getSite((await headers()).get("host"));
  const home = site ? await findPublishedPage("home", site) : null;
  const data = await resolveBoundTemplate(getDb(), home ? parsePuckBody(home.body) : null, site?.entity);
  const hasHero = data?.content.some((b) => b.type === "Hero");
  const posts = site ? await listPublishedPosts(site) : [];
  const pages = site ? (await listPages(site)).filter((p) => isPublished(p.status, p.publishAt, p.unpublishAt) && p.slug.replace(/^\//, "") !== "home") : [];
  const blockData = data && site ? await loadWebsiteBlockData(getDb(), data, site.entity, { site, pageSlug: "actus-home" }) : undefined;
  const siteDesign = site ? await loadSiteDesign(getDb(), site) : null;
  const schema = home ? absolutizeSchemaUrl(await getSchemaForTarget(home.id, undefined, "/"), await siteOrigin()) : null;

  return (
    <>
      {schema ? (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }} />
      ) : null}
      {home && data ? (
        <>
          {!hasHero ? <h1>{home.title}</h1> : null}
          <PuckBlocks data={data} blockData={blockData} siteName={site?.name} siteDesign={siteDesign} chrome={false} />
        </>
      ) : (
        <>
          <h1>{site?.name ?? "Main site"}</h1>
          <p>No published home page yet. Start in Actus under Website, Pages.</p>
        </>
      )}
      {pages.length ? (
        <section className="wb-section">
          <h2>Pages</h2>
          <ul>
            {pages.map((p) => (
              <li key={p.id}>
                <a href={`/site/${p.slug}`}>{p.title}</a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {posts.length ? (
        <section className="wb-section">
          <h2>Latest posts</h2>
          {posts.map((p) => (
            <PostCard key={p.id} post={p} />
          ))}
        </section>
      ) : null}
    </>
  );
}
