// Publish one website page. Needs publish permission: an
// Admin or Manager session, or an MCP token with publish permission,
// for the owning business (F01/F04).

import { getDb } from "@/lib/db";
import { publishPage, getPage, websiteErrorResponse } from "@/lib/website";
import { requireWebsiteEditor } from "@/lib/website/access";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const db = getDb();
    const editor = await requireWebsiteEditor(db, request, { publish: true });
    const existing = await getPage(db, id);
    if (!editor.entities.includes(existing.entity ?? "Entity 1")) {
      return Response.json({ error: "You do not have access to that business." }, { status: 403 });
    }
    const auth = editor.auth ?? {
      tokenId: "session",
      name: editor.name,
      scopes: ["pages" as const],
      canPublish: true,
      entity: existing.entity ?? editor.entity,
    };
    return Response.json({ page: await publishPage(db, id, auth) });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}
