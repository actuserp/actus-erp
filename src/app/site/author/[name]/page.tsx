// Author page (builder F, feature 16): authors are Actus users.
import { websiteDb, listSeedRows } from "@/lib/website/store";
import { isLiveNow } from "@/lib/website/content";
import { WEBSITE_DBS } from "@/lib/website/types";
import { AuthorBox } from "@/components/website/blocks";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

export default async function AuthorPage({ params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const author = decodeURIComponent(name);
  const db = await websiteDb();
  const users = (await listSeedRows(db, WEBSITE_DBS.employees)).rows.find((r) => r.get("Employee") === author)
    ?? (await listSeedRows(db, "users:users")).rows.find((r) => r.get("Name") === author || r.get("User") === author);
  const posts = (await listSeedRows(db, WEBSITE_DBS.posts)).rows
    .filter((r) => r.get("Author") === author && isLiveNow(r.get("Status"), r.get("Publish at"), r.get("Unpublish at")));
  const pages = (await listSeedRows(db, WEBSITE_DBS.pages)).rows
    .filter((r) => r.get("Author") === author && isLiveNow(r.get("Status"), r.get("Publish at"), r.get("Unpublish at")));
  if (!users && posts.length === 0 && pages.length === 0) notFound();
  const role = users ? users.get("Role") : undefined;
  return (
    <main style={{ maxWidth: 800, margin: "0 auto", padding: 24 }}>
      <h1>{author}</h1>
      <AuthorBox name={author} role={role} postCount={posts.length} />
      <h2>Posts by {author}</h2>
      <ul>{posts.map((p) => <li key={p.id}><a href={`/site/blog/${p.get("Slug")}`}>{p.get("Title")}</a></li>)}</ul>
      <h2>Pages by {author}</h2>
      <ul>{pages.map((p) => <li key={p.id}><a href={`/site${p.get("Slug")}`}>{p.get("Title")}</a></li>)}</ul>
    </main>
  );
}
