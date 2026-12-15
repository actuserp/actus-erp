// Public post render (builder F, features 2, 3, 12, 15, 16).
import { findPostBySlug, loadSiteContext } from "@/lib/website/render";
import { websiteDb } from "@/lib/website/store";
import { isLiveNow, relatedPosts, tocFromBlocks, validatePreviewToken } from "@/lib/website/content";
import { PageBlocks, AuthorBox } from "@/components/website/blocks";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { getSite } from "@/lib/website/data";

export const dynamic = "force-dynamic";

export default async function SitePost({ params, searchParams }: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ preview?: string }>;
}) {
  const { slug } = await params;
  const { preview } = await searchParams;
  const site = await getSite((await headers()).get("host"));
  if (!site) notFound();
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
