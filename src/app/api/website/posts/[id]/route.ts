// One website post: read or update it. F01/F04: the editor must
// belong to the post business. A status change to Published needs
// publish permission.

import { getDb } from "@/lib/db";
import { getPost, updatePost, websiteErrorResponse, WebsiteHttpError } from "@/lib/website";
import { requireWebsiteEditor } from "@/lib/website/access";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const db = getDb();
    const editor = await requireWebsiteEditor(db, request, { scope: "read" });
    const post = await getPost(db, id);
    if (!editor.entities.includes(post.entity ?? "Entity 1")) {
      return Response.json({ error: "You do not have access to that business." }, { status: 403 });
    }
    return Response.json({ post });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const db = getDb();
    const editor = await requireWebsiteEditor(db, request, { scope: "posts" });
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      throw new WebsiteHttpError(400, "request body must be JSON.");
    }
    const existing = await getPost(db, id);
    if (!editor.entities.includes(existing.entity ?? "Entity 1")) {
      return Response.json({ error: "You do not have access to that business." }, { status: 403 });
    }
    const auth = editor.auth ?? {
      tokenId: "session",
      name: editor.name,
      scopes: ["posts" as const],
      canPublish: editor.canPublish,
      entity: existing.entity ?? editor.entity,
    };
    const post = await updatePost(
      db,
      id,
      {
        title: body.title as string | undefined,
        slug: body.slug as string | undefined,
        category: body.category as string | undefined,
        body: body.body,
        status: body.status as string | undefined,
      },
      auth
    );
    return Response.json({ post });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}
