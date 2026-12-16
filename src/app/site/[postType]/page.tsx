// Public segment route: /site/<segment>.
// Merged B + C: the segment is resolved in this order:
//   1. A post-type archive (e.g. /site/jobs for the Jobs post type,
//      /jobs/:slug). Query params ?category=&tag=&status= filter it.
//   2. A published page or post by slug (B's /site/[slug] behavior: pages
//      win a slug collision over posts; a draft renders only with its
//      preview token ?preview=<token>).
// One dynamic segment only: Next.js forbids /site/[slug] and
// /site/[postType] side by side, so both live here.
import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { getDb } from "@/lib/db";
import { getPostTypeByPathSegment } from "@/lib/website/post-types";
import { renderArchive } from "@/lib/website/render";
import { parsePuckBody } from "@/lib/website/puck-data";
import {
  findBySlugForPreview,
  findPublishedBySlug,
  postCategory,
  postTagLabels,
} from "@/lib/website/data";
import { BreadcrumbNav, DraftBanner, PuckBlocks } from "@/lib/website/render-components";
import { loadWebsiteBlockData, resolveBoundTemplate } from "@/lib/website/builder-server";
import { getSite } from "@/lib/website/data";
import { headers } from "next/headers";
import { loadSiteDesign } from "@/lib/website/access";
import { breadcrumbJsonLd, getMetaFor, getSchemaForTarget } from "@/lib/website/seo";
import { absolutizeSchemaUrl, seoMetadataFor, siteOrigin } from "../seo-helpers";
import { ACTUS_SLUG_REDIRECTS } from "@/lib/website/actus-site";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ postType: string }>;
  searchParams: Promise<{ preview?: string } & Record<string, string | string[] | undefined>>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { postType } = await params;
  const db = getDb();
  const found = await findPublishedBySlug(postType, await getSite((await headers()).get("host")));
  if (found?.kind === "page") return seoMetadataFor(found.page.id, `/site/${postType}`, { title: found.page.title });
  const pt = await getPostTypeByPathSegment(db, postType);
  if (pt) return { title: pt.label };
  if (found?.kind === "post") {
    return seoMetadataFor(found.post.id, `/site/${postType}`, { title: found.post.title });
  }
  return { title: "Page not found" };
}

export default async function SiteSegmentPage({ params, searchParams }: Props) {
  const { postType } = await params;
  if (ACTUS_SLUG_REDIRECTS[postType]) permanentRedirect(`/site/${ACTUS_SLUG_REDIRECTS[postType]}`);
  const sp = await searchParams;
  const db = getDb();
  const indexPage = await findPublishedBySlug(postType, await getSite((await headers()).get("host")));
  const pt = indexPage?.kind === "page" ? null : await getPostTypeByPathSegment(db, postType);
  if (pt) {
    if (!pt.public) notFound();
    const filter = {
      category: typeof sp.category === "string" ? sp.category : undefined,
      tag: typeof sp.tag === "string" ? sp.tag : undefined,
      status: undefined,
    };
    const site = await getSite((await headers()).get("host"));
    if (!site) notFound();
    const { html, total } = await renderArchive(db, pt, filter, site.entity);
    return (
      <>
        <p>
          {pt.label} archive — {total} {total === 1 ? "item" : "items"}
        </p>
        <div dangerouslySetInnerHTML={{ __html: html }} />
      </>
    );
  }

  // Fallback: published page or post by slug.
  const preview = typeof sp.preview === "string" ? sp.preview : undefined;
  let found = indexPage;
  let isDraft = false;
  if (!found && preview) {
    const pv = await findBySlugForPreview(postType, preview, await getSite((await headers()).get("host")));
    if (pv) {
      found = pv;
      isDraft = true;
    }
  }
  if (!found) notFound();

  // SEO head data for the single page or post (f96): settings-driven
  // schema, breadcrumb trail, and the per-post SEO row.
  const targetId = found.kind === "post" ? found.post.id : found.page.id;
  const meta = await getMetaFor(targetId, db, `/site/${postType}`);
  const base = await siteOrigin();
  const schema = absolutizeSchemaUrl(await getSchemaForTarget(targetId, db, `/site/${postType}`), base);
  const breadcrumbs = meta ? breadcrumbJsonLd(meta, base) : null;
  const seoHead = (
    <>
      {schema ? (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }} />
      ) : null}
      {breadcrumbs ? (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbs) }} />
      ) : null}
      {meta ? <BreadcrumbNav trail={meta.breadcrumbs} homeHref="/site" /> : null}
    </>
  );

  if (found.kind === "post") {
    const post = found.post;
    const data = await resolveBoundTemplate(db, parsePuckBody(post.body), (await getSite((await headers()).get("host")))?.entity);
    const blockData = data ? await loadWebsiteBlockData(db, data, (await getSite((await headers()).get("host")))?.entity || null, { site: await getSite((await headers()).get("host")), pageSlug: postType }) : undefined;
    const category = await postCategory(post);
    const tags = postTagLabels(post);
    return (
      <article>
        {seoHead}
        {isDraft ? <DraftBanner /> : null}
        <header className="wb-post-header">
          <h1>{post.title}</h1>
          <p className="wb-meta">
            {post.publishDate}
            {post.author ? ` · ${post.author}` : ""}
            {category ? (
              <>
                {" · "}
                <a href={`/site/category/${category.slug}`}>{category.name}</a>
              </>
            ) : null}
          </p>
          {tags.length ? (
            <p className="wb-tags">
              {tags.map((t) => (
                <a
                  key={t}
                  href={`/site/tag/${t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}`}
                >
                  {t}
                </a>
              ))}
            </p>
          ) : null}
        </header>
        {post.featuredImage ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="wb-featured" src={post.featuredImage} alt="" />
        ) : null}
        {data ? <PuckBlocks data={data} blockData={blockData} siteDesign={await loadSiteDesign(db, (await getSite((await headers()).get("host"))) as never).catch(() => null)} chrome={false} /> : <p className="wb-empty">This post has no content yet.</p>}
      </article>
    );
  }

  const page = found.page;
  const data = await resolveBoundTemplate(db, parsePuckBody(page.body), (await getSite((await headers()).get("host")))?.entity);
  const blockData = data ? await loadWebsiteBlockData(db, data, (await getSite((await headers()).get("host")))?.entity || null, { site: await getSite((await headers()).get("host")), pageSlug: postType }) : undefined;
  const hasHero = data?.content.some((b) => b.type === "Hero");
  return (
    <article>
      {seoHead}
      {isDraft ? <DraftBanner /> : null}
      {!hasHero ? <h1>{page.title}</h1> : null}
      {data ? <PuckBlocks data={data} blockData={blockData} siteDesign={await loadSiteDesign(db, (await getSite((await headers()).get("host"))) as never).catch(() => null)} chrome={false} /> : <p className="wb-empty">This page has no content yet.</p>}
    </article>
  );
}
