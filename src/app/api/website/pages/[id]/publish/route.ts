// Publish one website page. Needs a Bearer MCP token with publish
// permission; a draft-only token is refused with 403.

import { getDb } from "@/lib/db";
import { publishPage, requireWebsiteAuth, websiteErrorResponse } from "@/lib/website";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const db = getDb();
    const auth = await requireWebsiteAuth(db, request, "publish");
    return Response.json({ page: await publishPage(db, id, auth) });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}
