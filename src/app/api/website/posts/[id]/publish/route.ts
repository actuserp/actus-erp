// Publish one website post. Needs publish permission: an
// Admin or Manager session, or an MCP token with publish permission,
// for the owning business (F01/F04).

import { getDb } from "@/lib/db";
import { publishPost, getPost, websiteErrorResponse } from "@/lib/website";
import { requireWebsiteEditor } from "@/lib/website/access";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const db = getDb();
    const editor = await requireWebsiteEditor(db, request, { publish: true });
    const existing = await getPost(db, id);
    if (!editor.entities.includes(existing.entity ?? "Entity 1")) {
      return Response.json({ error: "You do not have access to that business." }, { status: 403 });
    }
    const auth = editor.auth ?? {
      tokenId: "session",
      name: editor.name,
      scopes: ["posts" as const],
      canPublish: true,
      entity: existing.entity ?? editor.entity,
    };
    return Response.json({ post: await publishPost(db, id, auth) });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}
