// Tag archive: /site/tag/[slug]. Lists the published posts carrying the tag.
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getSite, postsWithTag, tagBySlug } from "@/lib/website/data";
import { headers } from "next/headers";
import { PostCard } from "@/lib/website/render-components";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const tag = await tagBySlug(slug);
  return { title: tag ? `${tag.name} · Tag` : "Tag not found" };
}

export default async function SiteTagPage({ params }: Props) {
  const { slug } = await params;
  const tag = await tagBySlug(slug);
  if (!tag) notFound();
  const site = await getSite((await headers()).get("host"));
  if (!site) notFound();
  const posts = await postsWithTag(slug, site);
  return (
    <>
      <header className="wb-archive-head">
        <h1>Tag: {tag.name}</h1>
      </header>
      {posts.length ? (
        posts.map((p) => <PostCard key={p.id} post={p} />)
      ) : (
        <p className="wb-empty">No published posts with this tag yet.</p>
      )}
    </>
  );
}
