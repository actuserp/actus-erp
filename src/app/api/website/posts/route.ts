// Website posts, REST equivalents of the MCP post tools.
// Reads are public, like the rest of the local app; every write needs a
// Bearer MCP token with the posts scope.

import { getDb } from "@/lib/db";
import {
  createPost,
  listPosts,
  requireWebsiteAuth,
  websiteErrorResponse,
  WebsiteHttpError,
} from "@/lib/website";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json({ posts: await listPosts(getDb()) });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const db = getDb();
    const auth = await requireWebsiteAuth(db, request, "posts");
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      throw new WebsiteHttpError(400, "request body must be JSON.");
    }
    const post = await createPost(
      db,
      { title: body.title as string, slug: body.slug as string, category: body.category as string | undefined, body: body.body },
      auth
    );
    return Response.json({ post }, { status: 201 });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}
