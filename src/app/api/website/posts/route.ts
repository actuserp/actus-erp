// Website posts, REST equivalents of the MCP post tools.
// F01: drafts are private; reads and writes need an authorized editor
// for the business, scoped to one site when named.

import { getDb } from "@/lib/db";
import {
  createPost,
  listPosts,
  websiteErrorResponse,
  WebsiteHttpError,
} from "@/lib/website";
import { authorizeSite, requireWebsiteEditor, rowBelongsToSite } from "@/lib/website/access";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const db = getDb();
    const params = new URL(request.url).searchParams;
    const editor = await requireWebsiteEditor(db, request, {
      scope: "read",
      entity: params.get("entity"),
    });
    let posts = await listPosts(db, editor.entity);
    const siteId = params.get("siteId");
    const siteName = params.get("site");
    if (siteId || siteName) {
      const site = await authorizeSite(db, editor, { siteId, siteName });
      posts = posts.filter((p) => rowBelongsToSite({ site: p.site, entity: p.entity }, site));
    }
    return Response.json({ posts });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const db = getDb();
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      throw new WebsiteHttpError(400, "request body must be JSON.");
    }
    const editor = await requireWebsiteEditor(db, request, {
      scope: "posts",
      entity: typeof body.entity === "string" ? body.entity : null,
    });
    let site = typeof body.site === "string" ? body.site : "";
    if (typeof body.siteId === "string" && body.siteId) {
      site = (await authorizeSite(db, editor, { siteId: body.siteId })).id;
    } else if (site) {
      site = (await authorizeSite(db, editor, { siteName: site })).id;
    }
    const auth = editor.auth ?? {
      tokenId: "session",
      name: editor.name,
      scopes: ["posts" as const],
      canPublish: editor.canPublish,
      entity: editor.entity,
    };
    const post = await createPost(
      db,
      { title: body.title as string, slug: body.slug as string, category: body.category as string | undefined, body: body.body, site },
      auth
    );
    return Response.json({ post }, { status: 201 });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}
