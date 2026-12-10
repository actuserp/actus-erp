// robots.txt (feature 47): reads the stored text from
// website:seo-settings ("robots.txt"). Served as plain text.
import { getRobotsTxt } from "@/lib/website/seo";

export const dynamic = "force-dynamic";

export async function GET() {
  return new Response(await getRobotsTxt(), { headers: { "Content-Type": "text/plain" } });
}
