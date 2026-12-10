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
import { BreadcrumbNav } from "@/lib/website/render-components";
import { absolutizeSchemaUrl, seoMetadataFor, siteOrigin } from "../../seo-helpers";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ postType: string; slug: string }> }) {
  const { postType, slug } = await params;
  const db = getDb();
  const pt = await getPostTypeByPathSegment(db, postType);
  if (!pt) return { title: "Not found" };
  const resolved = await resolveSingleBySlug(db, pt, slug);
  if (!resolved) return { title: "Not found" };
  return seoMetadataFor(resolved.item.id, `/site/${postType}/${slug}`, {
    title: resolved.item.title,
    description: String(resolved.item.display.description ?? ""),
  });
}

export default async function SiteSinglePage({ params }: { params: Promise<{ postType: string; slug: string }> }) {
  const { postType, slug } = await params;
  const db = getDb();
  const pt = await getPostTypeByPathSegment(db, postType);
  if (!pt || !pt.public) notFound();
  const resolved = await resolveSingleBySlug(db, pt, slug);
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
