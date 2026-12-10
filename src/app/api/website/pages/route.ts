// Website pages, REST equivalents of the MCP page tools.
// Reads are public, like the rest of the local app; every write needs a
// Bearer MCP token with the pages scope (publish needs publish permission).

import { getDb } from "@/lib/db";
import {
  createPage,
  listPages,
  requireWebsiteAuth,
  websiteErrorResponse,
  WebsiteHttpError,
} from "@/lib/website";

export const dynamic = "force-dynamic";

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    return (await request.json()) as Record<string, unknown>;
  } catch {
    throw new WebsiteHttpError(400, "request body must be JSON.");
  }
}

export async function GET() {
  try {
    return Response.json({ pages: await listPages(getDb()) });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const db = getDb();
    const auth = await requireWebsiteAuth(db, request, "pages");
    const body = await readJson(request);
    const page = await createPage(
      db,
      { title: body.title as string, slug: body.slug as string, templateId: body.templateId as string | undefined, body: body.body },
      auth
    );
    return Response.json({ page }, { status: 201 });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}
