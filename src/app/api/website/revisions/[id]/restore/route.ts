// Website revision restore API (builder F, feature 1).
import { getDb } from "@/lib/db";
import { websiteDb } from "@/lib/website/store";
import { restoreRevision } from "@/lib/website/content";
import { jsonResponse } from "@/lib/crm-server";
import { requireWebsiteAdminAuth, websiteErrorResponse } from "@/lib/website";

export const dynamic = "force-dynamic";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  // Restoring a revision overwrites live page content: a valid MCP token
  // or a same-origin request from the admin UI.
  try {
    await requireWebsiteAdminAuth(getDb(), request, "any");
  } catch (err) {
    return websiteErrorResponse(err);
  }
  const { id } = await ctx.params;
  const db = await websiteDb();
  const snapshot = await restoreRevision(db, id);
  if (!snapshot) return jsonResponse({ error: "revision not found" }, 404);
  return jsonResponse({ ok: true, content: snapshot });
}
