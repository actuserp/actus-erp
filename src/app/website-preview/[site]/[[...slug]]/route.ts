// Staging preview (feature 69): /website-preview/[site]/[slug...]
// Serves a page's Puck data as a full HTML document with tokens, CSS,
// header/footer, announcement bar, cookie banner, and chat slot. Gated
// pages (55) ask for a portal token first. /website-preview/[site]/search
// is the public site search page (feature 50): it logs the query and
// lists matching pages and posts.
import { listPages, listPosts, listSites } from "@/lib/website/store";
import { isPageGated } from "@/lib/website/portal";
import { renderPageHtml } from "@/lib/website/render";
import { logSearch, trackEvent } from "@/lib/website/analytics";

export const dynamic = "force-dynamic";

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
}

export async function GET(request: Request, { params }: { params: Promise<{ site: string; slug?: string[] }> }) {
  const { site: siteSlug, slug } = await params;
  const url = new URL(request.url);
  const site = (await listSites()).find((s) => slugify(s.name) === siteSlug);
  if (!site) return htmlResponse("<h1>Site not found</h1>", 404);
  const path = "/" + (slug ?? []).join("/");

  if (path === "/search") {
    const q = (url.searchParams.get("q") ?? "").trim();
    const needle = q.toLowerCase();
    const pages = (await listPages()).filter((p) => p.site === site.name && (!needle || p.title.toLowerCase().includes(needle)));
    const posts = (await listPosts()).filter((p) => p.site === site.name && (!needle || p.title.toLowerCase().includes(needle)));
    if (q) await logSearch(q, pages.length + posts.length, site.name);
    const results = [
      ...pages.map((p) => ({ title: p.title, slug: p.slug, kind: "Page" })),
      ...posts.map((p) => ({ title: p.title, slug: p.slug, kind: "Post" })),
    ];
    return htmlResponse(
      `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Search ${esc(site.name)}</title></head>` +
        `<body style="font-family:system-ui;padding:2rem"><h1>Search ${esc(site.name)}</h1>` +
        `<form method="get"><input name="q" value="${esc(q)}" placeholder="Search the site"> <button type="submit">Search</button></form>` +
        (q
          ? `<p>${results.length} result(s) for &ldquo;${esc(q)}&rdquo;</p><ul>${results
              .map((r) => `<li><a href="/website-preview/${siteSlug}${r.slug}">${esc(r.title)}</a> (${r.kind})</li>`)
              .join("")}</ul>`
          : "") +
        `</body></html>`
    );
  }

  const page = (await listPages()).find((p) => p.site === site.name && p.slug === path);
  if (!page) return htmlResponse("<h1>Page not found</h1>", 404);
  const token = url.searchParams.get("token") ?? "";
  if ((await isPageGated(page.id)) && !token) {
    return htmlResponse(
      `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Members only</title></head>` +
        `<body style="font-family:system-ui;padding:2rem"><h1>Members only</h1>` +
        `<p>This page is for clients only. Open it with your portal link, or add ?token=YOUR_TOKEN to the URL.</p>` +
        `<p><a href="/portal">Go to the client portal</a></p></body></html>`
    );
  }
  await trackEvent("Page view", page.title, page.slug, "Staging preview");
  return htmlResponse(await renderPageHtml(page, { staging: true }));
}
