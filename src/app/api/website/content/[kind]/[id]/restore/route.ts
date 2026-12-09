// Website restore-from-trash API (builder F, feature 9).
import { websiteDb } from "@/lib/website/store";
import { restoreItem } from "@/lib/website/content";
import type { ContentKind } from "@/lib/website/types";
import { jsonResponse } from "@/lib/crm-server";

export const dynamic = "force-dynamic";

export async function POST(_request: Request, ctx: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = await ctx.params;
  if (kind !== "pages" && kind !== "posts") return jsonResponse({ error: "unknown kind" }, 400);
  const db = await websiteDb();
  if (!await restoreItem(db, kind as ContentKind, id)) return jsonResponse({ error: "not found" }, 404);
  return jsonResponse({ ok: true, restored: id });
}
