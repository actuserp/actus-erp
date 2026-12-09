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
import { notFound } from "next/navigation";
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
import { DraftBanner, PuckBlocks } from "@/lib/website/render-components";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ postType: string }>;
  searchParams: Promise<{ preview?: string } & Record<string, string | string[] | undefined>>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { postType } = await params;
  const db = getDb();
  const pt = await getPostTypeByPathSegment(db, postType);
  if (pt) return { title: pt.label };
  const found = await findPublishedBySlug(postType);
  if (found?.kind === "page") return { title: found.page.title };
  if (found?.kind === "post") return { title: found.post.title };
  return { title: "Page not found" };
}

export default async function SiteSegmentPage({ params, searchParams }: Props) {
  const { postType } = await params;
  const sp = await searchParams;
  const db = getDb();
  const pt = await getPostTypeByPathSegment(db, postType);
  if (pt) {
    if (!pt.public) notFound();
    const filter = {
      category: typeof sp.category === "string" ? sp.category : undefined,
      tag: typeof sp.tag === "string" ? sp.tag : undefined,
      status: typeof sp.status === "string" ? sp.status : undefined,
    };
    const { html, total } = await renderArchive(db, pt, filter);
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
  let found = await findPublishedBySlug(postType);
  let isDraft = false;
  if (!found && preview) {
    const pv = await findBySlugForPreview(postType, preview);
    if (pv) {
      found = pv;
      isDraft = true;
    }
  }
  if (!found) notFound();

  if (found.kind === "post") {
    const post = found.post;
    const data = parsePuckBody(post.body);
    const category = await postCategory(post);
    const tags = postTagLabels(post);
    return (
      <article>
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
        {data ? <PuckBlocks data={data} /> : <p className="wb-empty">This post has no content yet.</p>}
      </article>
    );
  }

  const page = found.page;
  const data = parsePuckBody(page.body);
  const hasHero = data?.content.some((b) => b.type === "Hero");
  return (
    <article>
      {isDraft ? <DraftBanner /> : null}
      {!hasHero ? <h1>{page.title}</h1> : null}
      {data ? <PuckBlocks data={data} /> : <p className="wb-empty">This page has no content yet.</p>}
    </article>
  );
}
