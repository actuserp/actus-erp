// Website duplicate API (builder F, feature 5).
import { websiteDb } from "@/lib/website/store";
import { duplicateItem } from "@/lib/website/content";
import type { ContentKind } from "@/lib/website/types";
import { jsonResponse } from "@/lib/crm-server";

export const dynamic = "force-dynamic";

export async function POST(_request: Request, ctx: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = await ctx.params;
  if (kind !== "pages" && kind !== "posts") return jsonResponse({ error: "unknown kind" }, 400);
  const db = await websiteDb();
  const copyId = await duplicateItem(db, kind as ContentKind, id);
  if (!copyId) return jsonResponse({ error: "not found" }, 404);
  return jsonResponse({ ok: true, id: copyId });
}
