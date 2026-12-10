// Publish one website post. Needs a Bearer MCP token with publish
// permission; a draft-only token is refused with 403.

import { getDb } from "@/lib/db";
import { publishPost, requireWebsiteAuth, websiteErrorResponse } from "@/lib/website";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const db = getDb();
    const auth = await requireWebsiteAuth(db, request, "publish");
    return Response.json({ post: await publishPost(db, id, auth) });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}
