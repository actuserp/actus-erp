// robots.txt (feature 47): reads the stored text from
// website:seo-settings ("robots.txt"), always with an absolute
// Sitemap line for the serving origin. Served as plain text.
import { getDb } from "@/lib/db";
import { getRobotsTxt, readSeoSettings, siteUrl } from "@/lib/website/seo";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const settings = await readSeoSettings(getDb());
  const base = siteUrl(settings, `${url.protocol}//${url.host}`);
  return new Response(await getRobotsTxt(base), { headers: { "Content-Type": "text/plain" } });
}
