// Website duplicate API (builder F, feature 5).
import { websiteDb } from "@/lib/website/store";
import { duplicateItem } from "@/lib/website/content";
import type { ContentKind } from "@/lib/website/types";
import { jsonResponse } from "@/lib/crm-server";
import { authorizeRow, requireWebsiteEditor } from "@/lib/website/access";
import { WEBSITE_DBS } from "@/lib/website/types";

export const dynamic = "force-dynamic";

export async function POST(request: Request, ctx: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = await ctx.params;
  if (kind !== "pages" && kind !== "posts") return jsonResponse({ error: "unknown kind" }, 400);
  const db = await websiteDb();
  try {
    const editor = await requireWebsiteEditor(db, request, { scope: kind as ContentKind });
    await authorizeRow(db, editor, kind === "pages" ? WEBSITE_DBS.pages : WEBSITE_DBS.posts, id);
  } catch (err) {
    const e = err as { status?: number; message?: string };
    return jsonResponse({ ok: false, error: e.message ?? "Unauthorized" }, e.status ?? 401);
  }
  const copyId = await duplicateItem(db, kind as ContentKind, id);
  if (!copyId) return jsonResponse({ error: "not found" }, 404);
  return jsonResponse({ ok: true, id: copyId });
}
