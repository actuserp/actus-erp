// Public post render (builder F, features 2, 3, 12, 15, 16).
import { findPostBySlug, loadSiteContext } from "@/lib/website/render";
import { websiteDb } from "@/lib/website/store";
import { isLiveNow, relatedPosts, tocFromBlocks, validatePreviewToken } from "@/lib/website/content";
import { PageBlocks, AuthorBox } from "@/components/website/blocks";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { findPublishedPage, getSite } from "@/lib/website/data";
import { parsePuckBody } from "@/lib/website/puck-data";
import { PuckBlocks } from "@/lib/website/render-components";
import { loadWebsiteBlockData, resolveBoundTemplate } from "@/lib/website/builder-server";
import { getDb } from "@/lib/db";
import { loadSiteDesign } from "@/lib/website/access";
import { getSchemaForTarget } from "@/lib/website/seo";
import { absolutizeSchemaUrl, siteOrigin } from "../../seo-helpers";

export const dynamic = "force-dynamic";

export default async function SitePost({ params, searchParams }: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ preview?: string }>;
}) {
  const { slug } = await params;
  const { preview } = await searchParams;
  const site = await getSite((await headers()).get("host"));
  if (!site) notFound();
  // Builder page first (F26): a published blog/<slug> page renders
  // with Article schema and its canonical, ahead of legacy posts.
  const builderPage = await findPublishedPage(`blog/${slug}`, site);
  if (builderPage) {
    const data = await resolveBoundTemplate(getDb(), parsePuckBody(builderPage.body), site.entity);
    if (data) {
      const blockData = await loadWebsiteBlockData(getDb(), data, site.entity, { site, pageSlug: `blog/${slug}` });
      const schema = absolutizeSchemaUrl(await getSchemaForTarget(builderPage.id, getDb(), `/site/blog/${slug}`), await siteOrigin());
      return (
        <article>
          {schema ? <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }} /> : null}
          <PuckBlocks data={data} blockData={blockData} siteName={site.name} siteDesign={await loadSiteDesign(getDb(), site)} chrome={false} />
        </article>
      );
    }
  }
  const post = await findPostBySlug(slug, site);
  if (!post) notFound();
  const db = await websiteDb();
  const previewOk = preview ? await validatePreviewToken(db, preview ?? "", "posts", post.id, { siteId: site.id, entity: site.entity }) : false;
  if (!previewOk && !isLiveNow(post.status, post.publishAt ?? "", post.unpublishAt ?? "")) notFound();
  const ctx = await loadSiteContext(site.entity);
  const related = await relatedPosts(db, post.id);
  const toc = tocFromBlocks(post.content?.blocks ?? []);
  return (
    <div style={{ maxWidth: 800, margin: "0 auto", padding: 24 }}>
      {previewOk ? <p style={{ background: "#fef3c7", padding: 8 }}>Draft preview — this post is not published yet.</p> : null}
      <p>{post.category} · {post.tags} · {post.published || post.publishAt}</p>
      <h1>{post.title}</h1>
      <p>{post.excerpt}</p>
      {toc.length > 1 ? (
        <nav aria-label="On this page"><strong>On this page</strong>
          <ul>{toc.map((t) => <li key={t.anchor}><a href={`#${t.anchor}`}>{t.text}</a></li>)}</ul>
        </nav>
      ) : null}
      <PageBlocks blocks={post.content?.blocks ?? []} context={{ ...ctx, related }} />
      <AuthorBox name={post.author ?? ""} postCount={1} />
    </div>
  );
}
