// Public single route: /site/<segment>/<slug> renders one item through
// its post type's single template, with JSON-LD from the post type's
// schema (JobPosting for jobs, Review for testimonials). Example:
// /site/jobs/service-technician.
//
// Head tags come from the per-post SEO row (f96): the SEO title, meta
// description, canonical URL, robots, and Open Graph tags are the ones
// the editor saves. Schema prefers the per-post-type setting in
// website:seo-settings (getSchemaForTarget) and falls back to the
// template JSON-LD the renderer builds.

import { notFound } from "next/navigation";
import { getDb } from "@/lib/db";
import { getPostTypeByPathSegment } from "@/lib/website/post-types";
import { resolveSingleBySlug } from "@/lib/website/render";
import { breadcrumbJsonLd, getMetaFor, getSchemaForTarget } from "@/lib/website/seo";
import { BreadcrumbNav, PuckBlocks } from "@/lib/website/render-components";
import { findPublishedBySlug } from "@/lib/website/data";
import { parsePuckBody } from "@/lib/website/puck-data";
import { loadWebsiteBlockData, resolveBoundTemplate } from "@/lib/website/builder-server";
import { getSite } from "@/lib/website/data";
import { headers } from "next/headers";
import { loadSiteDesign } from "@/lib/website/access";
import { absolutizeSchemaUrl, seoMetadataFor, siteOrigin } from "../../seo-helpers";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ postType: string; slug: string }> }) {
  const { postType, slug } = await params;
  const db = getDb();
  const nested = await findPublishedBySlug(`${postType}/${slug}`, await getSite((await headers()).get("host")));
  if (nested?.kind === "page") return seoMetadataFor(nested.page.id, `/site/${postType}/${slug}`, { title: nested.page.title });
  const pt = await getPostTypeByPathSegment(db, postType);
  if (!pt) return { title: "Not found" };
  const resolved = await resolveSingleBySlug(db, pt, slug, (await getSite((await headers()).get("host")))?.entity || null);
  if (!resolved) return { title: "Not found" };
  return seoMetadataFor(resolved.item.id, `/site/${postType}/${slug}`, {
    title: resolved.item.title,
    description: String(resolved.item.display.description ?? ""),
  });
}

export default async function SiteSinglePage({ params }: { params: Promise<{ postType: string; slug: string }> }) {
  const { postType, slug } = await params;
  const db = getDb();
  const nested = await findPublishedBySlug(`${postType}/${slug}`, await getSite((await headers()).get("host")));
  const pt = nested?.kind === "page" ? null : await getPostTypeByPathSegment(db, postType);
  if (!pt) {
    // Nested page slug wins over a same-prefix post type, so a stored
    // features/crm page renders its own body, never an empty template.
    const found = nested;
    if (found?.kind !== "page") notFound();
    const page = found.page;
    const data = await resolveBoundTemplate(db, parsePuckBody(page.body), (await getSite((await headers()).get("host")))?.entity);
    const blockData = data ? await loadWebsiteBlockData(db, data, (await getSite((await headers()).get("host")))?.entity || null, { site: await getSite((await headers()).get("host")), pageSlug: `${postType}/${slug}` }) : undefined;
    const meta = await getMetaFor(page.id, db, `/site/${postType}/${slug}`);
    const base = await siteOrigin();
    const schema = absolutizeSchemaUrl(await getSchemaForTarget(page.id, db, `/site/${postType}/${slug}`), base);
    const breadcrumbs = meta ? breadcrumbJsonLd(meta, base) : null;
    return (
      <article>
        {schema ? <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }} /> : null}
        {breadcrumbs ? <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbs) }} /> : null}
        {meta ? <BreadcrumbNav trail={meta.breadcrumbs} homeHref="/site" /> : null}
        {data ? <PuckBlocks data={data} blockData={blockData} siteDesign={await loadSiteDesign(db, (await getSite((await headers()).get("host"))) as never).catch(() => null)} chrome={false} /> : <p className="wb-empty">This page has no content yet.</p>}
      </article>
    );
  }
  if (!pt.public) notFound();
  const resolved = await resolveSingleBySlug(db, pt, slug, (await getSite((await headers()).get("host")))?.entity || null);
  if (!resolved) notFound();
  const publicPath = `/site/${postType}/${slug}`;
  const meta = await getMetaFor(resolved.item.id, db, publicPath);
  const base = await siteOrigin();
  // Settings-driven schema first (the wd-seo-schema-* type for this post
  // type); the renderer's template JSON-LD is the fallback.
  const schema = absolutizeSchemaUrl((await getSchemaForTarget(resolved.item.id, db, publicPath)) ?? resolved.jsonLd, base);
  const breadcrumbs = meta ? breadcrumbJsonLd(meta, base) : null;
  return (
    <>
      {schema ? (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }} />
      ) : null}
      {breadcrumbs ? (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbs) }} />
      ) : null}
      {meta ? <BreadcrumbNav trail={meta.breadcrumbs} homeHref="/site" /> : null}
      <div dangerouslySetInnerHTML={{ __html: resolved.html }} />
    </>
  );
}
