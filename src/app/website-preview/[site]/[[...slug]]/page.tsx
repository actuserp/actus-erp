// Staging preview: /website-preview/[site]/[slug...]
// Renders the draft through the same shared block library as the
// editor and the public site. Gated pages ask for a portal token.
// The search slug logs the query and lists matching pages and posts.
import { notFound } from "next/navigation";
import { getDb } from "@/lib/db";
import { listPages, listPosts, listSites, getPuck } from "@/lib/website/store";
import { isPageGated } from "@/lib/website/portal";
import { logSearch, trackEvent } from "@/lib/website/analytics";
import { validatePuckData } from "@/lib/website/puck-data";
import { loadWebsiteBlockData } from "@/lib/website/builder-server";
import { WebsiteDataProvider, WebsitePageBlocks } from "@/components/website/block-components";

export const dynamic = "force-dynamic";

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export default async function StagingPreviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ site: string; slug?: string[] }>;
  searchParams: Promise<{ token?: string; q?: string }>;
}) {
  const { site: siteSlug, slug } = await params;
  const sp = await searchParams;
  const site = (await listSites()).find((s) => slugify(s.name) === siteSlug);
  if (!site) notFound();
  const path = "/" + (slug ?? []).join("/");

  if (path === "/search") {
    const q = (sp.q ?? "").trim();
    const needle = q.toLowerCase();
    const pages = (await listPages()).filter((p) => p.site === site.name && (!needle || p.title.toLowerCase().includes(needle)));
    const posts = (await listPosts()).filter((p) => p.site === site.name && (!needle || p.title.toLowerCase().includes(needle)));
    if (q) await logSearch(q, pages.length + posts.length, site.name);
    return (
      <main style={{ fontFamily: "system-ui", padding: "2rem" }}>
        <h1>Search {site.name}</h1>
        <form method="get">
          <input name="q" defaultValue={q} placeholder="Search the site" /> <button type="submit">Search</button>
        </form>
        {q ? (
          <>
            <p>{pages.length + posts.length} result(s) for {q}</p>
            <ul>
              {pages.map((p) => (
                <li key={p.id}><a href={`/website-preview/${siteSlug}${p.slug}`}>{p.title}</a> (Page)</li>
              ))}
              {posts.map((p) => (
                <li key={p.id}><a href={`/website-preview/${siteSlug}${p.slug}`}>{p.title}</a> (Post)</li>
              ))}
            </ul>
          </>
        ) : null}
      </main>
    );
  }

  const page = (await listPages()).find((p) => p.site === site.name && p.slug === path);
  if (!page) notFound();
  if ((await isPageGated(page.id)) && !sp.token) {
    return (
      <main style={{ fontFamily: "system-ui", padding: "2rem" }}>
        <h1>Members only</h1>
        <p>This page is for clients only. Open it with your portal link.</p>
        <p><a href="/portal">Go to the client portal</a></p>
      </main>
    );
  }
  await trackEvent("Page view", page.title, page.slug, "Staging preview");
  const data = validatePuckData(await getPuck(page.id));
  const blockData = data
    ? await loadWebsiteBlockData(getDb(), data, site.entity || null)
    : { jobs: [], records: {} };
  return (
    <div>
      <div style={{ background: "#fef3c7", color: "#92400e", padding: "0.4rem 1rem", textAlign: "center", fontSize: "0.85rem", fontFamily: "system-ui" }}>
        Staging preview. Not published. Site: {site.name} · Page: {page.slug}
      </div>
      {data ? (
        <WebsiteDataProvider data={blockData}>
          <WebsitePageBlocks data={data} />
        </WebsiteDataProvider>
      ) : (
        <main style={{ fontFamily: "system-ui", padding: "2rem" }}>
          <h1>{page.title}</h1>
          <p>No blocks yet. Open this page in the editor to add content.</p>
        </main>
      )}
    </div>
  );
}
