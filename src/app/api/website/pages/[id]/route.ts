// One website page: read it, or update it (draft-first: an update never
// publishes). Writes need a Bearer MCP token with the pages scope.

import { getDb } from "@/lib/db";
import { getPage, requireWebsiteAuth, updatePage, websiteErrorResponse } from "@/lib/website";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    return Response.json({ page: await getPage(getDb(), id) });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const db = getDb();
    const auth = await requireWebsiteAuth(db, request, "pages");
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return Response.json({ error: "request body must be JSON." }, { status: 400 });
    }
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
