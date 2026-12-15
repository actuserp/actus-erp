// One child sitemap per post type: /sitemap/pages.xml, /sitemap/jobs.xml, ...
// Lists the published items of that type (see listSitemapUrls in
// src/lib/website/seo.ts). A type whose toggle is Off, or that is unknown,
// returns 404. Types whose source database lands with builder B's content
// model serve a valid but empty urlset until then.

import { getDb } from "@/lib/db";
import { listSitemapUrls, readSeoSettings, SITEMAP_TYPES, sitemapEnabled, siteUrl, type SitemapType } from "@/lib/website/seo";
import { publicSiteForRequest } from "@/lib/website/access";

export const dynamic = "force-dynamic";

function originOf(request: Request): string {
  const url = new URL(request.url);
  return `${url.protocol}//${url.host}`;
}

function escXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export async function GET(request: Request, { params }: { params: Promise<{ type: string }> }) {
  const { type } = await params;
  const clean = type.replace(/\.xml$/, "");
  if (!(SITEMAP_TYPES as readonly string[]).includes(clean)) {
    return new Response("Unknown sitemap type", { status: 404 });
  }
  const sitemapType = clean as SitemapType;
  const db = getDb();
  const settings = await readSeoSettings(db);
  if (!sitemapEnabled(settings, sitemapType)) {
    return new Response("Sitemap type disabled", { status: 404 });
  }
  const base = siteUrl(settings, originOf(request));
  const site = await publicSiteForRequest(db, request);
  const urls = site ? await listSitemapUrls(base, sitemapType, db, site) : [];
  const body =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    urls.map((u) => `  <url><loc>${escXml(u.loc)}</loc><lastmod>${u.lastmod}</lastmod></url>`).join("\n") +
    (urls.length ? "\n" : "") +
    `</urlset>\n`;
  return new Response(body, { headers: { "Content-Type": "application/xml; charset=utf-8" } });
}
