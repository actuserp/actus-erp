// Category archive: /site/category/[slug]. Lists the published posts in
// the category, including posts in its child categories.
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { categoryBySlug, getSite, listCategories, parseCategoryMarker, postsInCategory } from "@/lib/website/data";
import { headers } from "next/headers";
import { PostCard } from "@/lib/website/render-components";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const category = await categoryBySlug(slug);
  return { title: category ? `${category.name} · Category` : "Category not found" };
}

export default async function SiteCategoryPage({ params }: Props) {
  const { slug } = await params;
  const site = await getSite((await headers()).get("host"));
  if (!site) notFound();
  const category = await categoryBySlug(slug);
  if (!category || (category.entity && category.entity !== site.entity)) notFound();
  const posts = await postsInCategory(category, { site });
  const children = (await listCategories(site.entity)).filter((c) => parseCategoryMarker(c.parent) === category.id);
  return (
    <>
      <header className="wb-archive-head">
        <h1>{category.name}</h1>
        {category.description ? <p>{category.description}</p> : null}
        {children.length ? (
          <p>
            Subcategories:{" "}
            {children.map((c, i) => (
              <span key={c.id}>
                {i > 0 ? ", " : ""}
                <a href={`/site/category/${c.slug}`}>{c.name}</a>
              </span>
            ))}
          </p>
        ) : null}
      </header>
      {posts.length ? (
        posts.map((p) => <PostCard key={p.id} post={p} />)
      ) : (
        <p className="wb-empty">No published posts in this category yet.</p>
      )}
    </>
  );
}
