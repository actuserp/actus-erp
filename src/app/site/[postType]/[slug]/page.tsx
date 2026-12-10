// Public single route: /site/<segment>/<slug> renders one item through
// its post type's single template, with JSON-LD from the post type's
// schema (JobPosting for jobs, Review for testimonials). Example:
// /site/jobs/service-technician.

import { notFound } from "next/navigation";
import { getDb } from "@/lib/db";
import { getPostTypeByPathSegment } from "@/lib/website/post-types";
import { resolveSingleBySlug } from "@/lib/website/render";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ postType: string; slug: string }> }) {
  const { postType, slug } = await params;
  const db = getDb();
  const pt = await getPostTypeByPathSegment(db, postType);
  if (!pt) return { title: "Not found" };
  const resolved = await resolveSingleBySlug(db, pt, slug);
  return {
    title: resolved ? resolved.item.title : "Not found",
    description: resolved ? String(resolved.item.display.description ?? "") : undefined,
  };
}

export default async function SiteSinglePage({ params }: { params: Promise<{ postType: string; slug: string }> }) {
  const { postType, slug } = await params;
  const db = getDb();
  const pt = await getPostTypeByPathSegment(db, postType);
  if (!pt || !pt.public) notFound();
  const resolved = await resolveSingleBySlug(db, pt, slug);
  if (!resolved) notFound();
  return (
    <>
      {resolved.jsonLd ? (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(resolved.jsonLd) }} />
      ) : null}
      <div dangerouslySetInnerHTML={{ __html: resolved.html }} />
    </>
  );
}
