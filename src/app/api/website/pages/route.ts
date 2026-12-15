// Website pages, REST equivalents of the MCP page tools.
// F01: drafts are private. Reads and writes need an authorized editor
// (signed-in profile assigned to the business, or an MCP grant for
// that business); anonymous and wrong-business callers get 401/403
// with no page markers. Results are scoped to the editor business,
// and to one site when ?siteId= or ?site= names it.

import { getDb } from "@/lib/db";
import {
  createPage,
  listPages,
  websiteErrorResponse,
  WebsiteHttpError,
} from "@/lib/website";
import { authorizeSite, requireWebsiteEditor, rowBelongsToSite } from "@/lib/website/access";

export const dynamic = "force-dynamic";

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    return (await request.json()) as Record<string, unknown>;
  } catch {
    throw new WebsiteHttpError(400, "request body must be JSON.");
  }
}

export async function GET(request: Request) {
  try {
    const db = getDb();
    const params = new URL(request.url).searchParams;
    const editor = await requireWebsiteEditor(db, request, {
      scope: "read",
      entity: params.get("entity"),
    });
    let pages = await listPages(db, editor.entity);
    const siteId = params.get("siteId");
    const siteName = params.get("site");
    if (siteId || siteName) {
      const site = await authorizeSite(db, editor, { siteId, siteName });
      pages = pages.filter((p) => rowBelongsToSite({ site: p.site, entity: p.entity }, site));
    }
    return Response.json({ pages });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const db = getDb();
    const body = await readJson(request);
    const editor = await requireWebsiteEditor(db, request, {
      scope: "pages",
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
      scopes: ["pages" as const],
      canPublish: editor.canPublish,
      entity: editor.entity,
    };
    const page = await createPage(
      db,
      { title: body.title as string, slug: body.slug as string, templateId: body.templateId as string | undefined, body: body.body, site },
      auth
    );
    return Response.json({ page }, { status: 201 });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}
