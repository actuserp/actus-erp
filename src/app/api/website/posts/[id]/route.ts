// One website post: read it, or update it. An update never publishes on
// its own: a status change to Published needs a token with publish
// permission (posts have no separate publish tool on MCP). Writes need a
// Bearer MCP token with the posts scope.

import { getDb } from "@/lib/db";
import { getPost, requireWebsiteAuth, updatePost, websiteErrorResponse, WebsiteHttpError } from "@/lib/website";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    return Response.json({ post: await getPost(getDb(), id) });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const db = getDb();
    const auth = await requireWebsiteAuth(db, request, "posts");
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      throw new WebsiteHttpError(400, "request body must be JSON.");
    }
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
