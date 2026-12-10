// XML sitemap index at /sitemap.xml (V3).
// Lists one child sitemap per enabled post type, from the
// wd-seo-sitemap-* toggles in website:seo-settings. The SEO screen links
// here with one-click view and copy-URL.

import { getDb } from "@/lib/db";
import { readSeoSettings, sitemapIndexEntries, siteUrl } from "@/lib/website/seo";

export const dynamic = "force-dynamic";

function originOf(request: Request): string {
  const url = new URL(request.url);
  return `${url.protocol}//${url.host}`;
}

export async function GET(request: Request) {
  const db = getDb();
  const settings = await readSeoSettings(db);
  const base = siteUrl(settings, originOf(request));
  const entries = await sitemapIndexEntries(base, db);
  const body =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    entries.map((e) => `  <sitemap><loc>${e.url}</loc></sitemap>`).join("\n") +
    `\n</sitemapindex>\n`;
  return new Response(body, { headers: { "Content-Type": "application/xml; charset=utf-8" } });
}
