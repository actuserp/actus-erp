import { actusLlmsTxt } from "@/lib/website/actus-site";
import { getDb } from "@/lib/db";
import { listSeedRowMetadata } from "@/lib/website/store";
import { isPublicContent } from "@/lib/website/access";
export const dynamic = "force-dynamic";
// Draft-only sites list zero pages (F25): llms.txt never advertises
// unpublished drafts, and carries no campaign parameters.
export async function GET(req: Request) {
  const base = new URL(req.url).origin;
  let published: string[] = [];
  try {
    const meta = await listSeedRowMetadata(getDb(), "website:pages");
    published = meta.rows
      .filter((r) => isPublicContent({ status: r.get("Status"), publishAt: r.get("Publish at"), unpublishAt: r.get("Unpublish at") }))
      .map((r) => r.get("Slug").replace(/^\/+/, ""));
  } catch { published = []; }
  return new Response(actusLlmsTxt(base, published), { headers: { "Content-Type": "text/plain" } });
}
