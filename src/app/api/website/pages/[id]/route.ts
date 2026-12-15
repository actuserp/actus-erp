// One website page: read or update it (draft-first: an update never
// publishes). F01/F04: the editor must belong to the page business;
// foreign pages refuse with 403 and no content.

import { getDb } from "@/lib/db";
import { getPage, updatePage, websiteErrorResponse } from "@/lib/website";
import { requireWebsiteEditor } from "@/lib/website/access";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const db = getDb();
    const editor = await requireWebsiteEditor(db, request, { scope: "read" });
    const page = await getPage(db, id);
    if (!editor.entities.includes(page.entity ?? "Entity 1")) {
      return Response.json({ error: "You do not have access to that business." }, { status: 403 });
    }
    return Response.json({ page });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const db = getDb();
    const editor = await requireWebsiteEditor(db, request, { scope: "pages" });
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return Response.json({ error: "request body must be JSON." }, { status: 400 });
    }
    const auth = editor.auth ?? {
      tokenId: "session",
      name: editor.name,
      scopes: ["pages" as const],
      canPublish: editor.canPublish,
      entity: editor.entity,
    };
    // A session editor assigned to several businesses acts on the
    // page business; updatePage re-checks it against the grant.
    const existing = await getPage(db, id);
    if (!editor.entities.includes(existing.entity ?? "Entity 1")) {
      return Response.json({ error: "You do not have access to that business." }, { status: 403 });
    }
    auth.entity = existing.entity ?? editor.entity;
    const page = await updatePage(
      db,
      id,
      { title: body.title as string | undefined, slug: body.slug as string | undefined, body: body.body },
      auth
    );
    return Response.json({ page });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}
