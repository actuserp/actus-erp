// Website revisions API (builder F, feature 1).
import { getDb } from "@/lib/db";
import { websiteDb } from "@/lib/website/store";
import { listRevisions, createRevision } from "@/lib/website/content";
import type { PageContent } from "@/lib/website/types";
import { jsonResponse } from "@/lib/crm-server";
import { requireWebsiteAdminAuth, websiteErrorResponse } from "@/lib/website";
import { authorizeRow } from "@/lib/website/access";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  // Revision history is draft content, admin-only: a valid MCP token or
  // a same-origin request from the admin UI. (No public consumer reads
  // this route; the public renderer reads pages directly.)
  let editor;
  try {
    editor = (await requireWebsiteAdminAuth(getDb(), request, "any")).editor;
  } catch (err) {
    return websiteErrorResponse(err);
  }
  const pageId = new URL(request.url).searchParams.get("pageId") ?? "";
  if (!pageId) return jsonResponse({ error: "pageId required" }, 400);
  const db = await websiteDb();
  try {
    await authorizeRow(db, editor, "website:pages", pageId);
  } catch (err) {
    return websiteErrorResponse(err);
  }
  return jsonResponse({ ok: true, revisions: await listRevisions(db, pageId) });
}

export async function POST(request: Request) {
  // Creating a revision is an admin write: a valid MCP token or a
  // same-origin request from the admin UI.
  let editor;
  try {
    editor = (await requireWebsiteAdminAuth(getDb(), request, "any")).editor;
  } catch (err) {
    return websiteErrorResponse(err);
  }
  const body = (await request.json()) as { pageId?: string; content?: PageContent; author?: string; note?: string };
  if (!body.pageId || !body.content || !Array.isArray(body.content.blocks)) {
    return jsonResponse({ error: "pageId and content.blocks required" }, 400);
  }
  const db = await websiteDb();
  try {
    await authorizeRow(db, editor, "website:pages", body.pageId);
  } catch (err) {
    return websiteErrorResponse(err);
  }
  const rev = await createRevision(db, body.pageId, body.content, editor.name, body.note ?? "");
  return jsonResponse({ ok: true, revision: rev });
}
