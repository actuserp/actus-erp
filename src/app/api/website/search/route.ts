// Website search API. F14: scope is explicit. Public search only
// returns live content for the site resolved by host. Admin search
// requires an authorized editor and stays inside that business.
// Any other scope is rejected instead of falling through.
import { websiteDb } from "@/lib/website/store";
import { searchAll } from "@/lib/website/content";
import { jsonResponse } from "@/lib/crm-server";
import { publicSiteForRequest, requireWebsiteEditor } from "@/lib/website/access";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const q = url.searchParams.get("q") ?? "";
  const scope = url.searchParams.get("scope") ?? "public";
  if (scope !== "public" && scope !== "admin") {
    return jsonResponse({ ok: false, error: "unknown search scope" }, 400);
  }
  const db = await websiteDb();
  if (scope === "admin") {
    let editor;
    try { editor = await requireWebsiteEditor(db, request, { scope: "read" }); }
    catch (err) { const e = err as { status?: number; message?: string }; return jsonResponse({ ok: false, error: e.message ?? "Unauthorized" }, e.status ?? 401); }
    if (!q.trim()) return jsonResponse({ ok: true, hits: [] });
    const hits = await searchAll(db, q, { entity: editor.entity });
    return jsonResponse({ ok: true, hits });
  }
  if (!q.trim()) return jsonResponse({ ok: true, hits: [] });
  const site = await publicSiteForRequest(db, request);
  if (!site) return jsonResponse({ ok: true, hits: [] });
  const hits = await searchAll(db, q, { entity: site.entity, site, publicOnly: true });
  return jsonResponse({ ok: true, hits });
}
