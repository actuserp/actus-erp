// Website search API (builder F, features 10, 17).
// scope=admin scans everything; scope=public returns only live pages
// and posts (scheduled/draft/trashed never leak to visitors).
import { websiteDb, listSeedRows } from "@/lib/website/store";
import { searchAll, isLiveNow } from "@/lib/website/content";
import { WEBSITE_DBS } from "@/lib/website/types";
import { jsonResponse } from "@/lib/crm-server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const q = url.searchParams.get("q") ?? "";
  const scope = url.searchParams.get("scope") ?? "public";
  if (!q.trim()) return jsonResponse({ ok: true, hits: [] });
  const db = await websiteDb();
  let hits = await searchAll(db, q);
  if (scope === "public") {
    hits = hits.filter((h) => {
      if (h.dbKey !== WEBSITE_DBS.pages && h.dbKey !== WEBSITE_DBS.posts) return false;
      return true;
    });
    const liveIds = new Set<string>();
    for (const key of [WEBSITE_DBS.pages, WEBSITE_DBS.posts]) {
      for (const row of (await listSeedRows(db, key)).rows) {
        if (isLiveNow(row.get("Status"), row.get("Publish at"), row.get("Unpublish at"))) liveIds.add(row.id);
      }
    }
    hits = hits.filter((h) => liveIds.has(h.id));
  }
  return jsonResponse({ ok: true, hits });
}
