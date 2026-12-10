// Shared SEO wiring for the public /site pages (V3, f96). Not a route.
// Each public page builds its head tags from the per-post SEO row
// through getMetaFor, so the SEO title, meta description, canonical URL,
// robots, and Open Graph tags on the live site are the ones the editor
// saves in website:post-seo. When a page has no SEO row, the fallback
// title and description (the page's own title and text) are used.

import type { Metadata } from "next";
import { headers } from "next/headers";
import { getDb } from "@/lib/db";
import { absoluteCanonical, getMetaFor, readSeoSettings, siteUrl } from "@/lib/website/seo";

/** Origin of the current request, for absolute canonicals and JSON-LD. */
export async function requestOrigin(): Promise<string> {
  const h = await headers();
  const proto = h.get("x-forwarded-proto") ?? "http";
  const host = h.get("host") ?? "localhost:3000";
  return `${proto}://${host}`;
}

/** Site origin: the saved Site URL setting wins, else the request origin. */
export async function siteOrigin(): Promise<string> {
  const settings = await readSeoSettings(getDb());
  return siteUrl(settings, await requestOrigin());
}

/** Make a JSON-LD object's url absolute against the site origin, so the
 *  schema on the live page never carries a relative URL. */
export function absolutizeSchemaUrl(
  schema: Record<string, unknown> | null,
  base: string
): Record<string, unknown> | null {
  if (!schema) return null;
  if (typeof schema.url === "string" && schema.url.startsWith("/")) {
    return { ...schema, url: base.replace(/\/$/, "") + schema.url };
  }
  return schema;
}
export async function seoMetadataFor(
  targetId: string,
  publicPath: string,
  fallback: { title: string; description?: string }
): Promise<Metadata> {
  const db = getDb();
  const meta = await getMetaFor(targetId, db, publicPath);
  if (!meta) return { title: fallback.title, description: fallback.description };
  const base = await siteOrigin();
  const canonical = absoluteCanonical(meta.canonicalUrl, base);
  const description = meta.metaDescription || fallback.description;
  return {
    title: meta.title,
    description,
    robots: meta.robots,
    alternates: { canonical },
    openGraph: {
      title: meta.ogTitle,
      description,
      url: canonical,
      type: "website",
    },
    twitter: {
      card: meta.twitterCard,
      title: meta.ogTitle,
      description,
    },
  };
}
