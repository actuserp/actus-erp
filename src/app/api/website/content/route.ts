// Website content API: editor-only metadata list + bulk actions.
// F01/F04/F38: anonymous callers get nothing, rows stay inside the
// editor business, bodies and preview tokens never serialize in a
// list, and bulk writes roll back wholly on any failure.
import { websiteDb, listSeedRowMetadata } from "@/lib/website/store";
import { bulkAction, searchAll, type BulkAction } from "@/lib/website/content";
import { WEBSITE_DBS, type ContentKind } from "@/lib/website/types";
import { jsonResponse } from "@/lib/crm-server";
import { entityTag, requireWebsiteEditor, rowBelongsToSite, authorizeSite } from "@/lib/website/access";

export const dynamic = "force-dynamic";

const KIND_KEY: Record<ContentKind, string> = { pages: WEBSITE_DBS.pages, posts: WEBSITE_DBS.posts };

export async function GET(request: Request) {
  const url = new URL(request.url);
  const kind = (url.searchParams.get("kind") ?? "pages") as ContentKind;
  if (!(kind in KIND_KEY)) return jsonResponse({ error: "kind must be pages or posts" }, 400);
  const db = await websiteDb();
  try {
    const editor = await requireWebsiteEditor(db, request, { scope: "read" });
    const siteRef = url.searchParams.get("siteId") || url.searchParams.get("site");
    const site = siteRef ? await authorizeSite(db, editor, { siteId: siteRef, siteName: siteRef }) : null;
    const status = url.searchParams.get("status") ?? "";
    const q = url.searchParams.get("q") ?? "";
    const table = await listSeedRowMetadata(db, KIND_KEY[kind]);
    let rows = table.rows
      .filter((r) => entityTag(r.get("Entity")) === editor.entity)
      .filter((r) => !site || rowBelongsToSite({ site: r.get("Site"), entity: r.get("Entity") }, site))
      .map((r) => {
        const obj: Record<string, unknown> = { id: r.id };
        for (const c of table.cols) {
          if (c === "Body" || c === "Preview token" || c === "Content") continue;
          obj[c] = r.get(c);
        }
        return obj;
      });
    if (status) rows = rows.filter((r) => r.Status === status);
    if (q) {
      const hits = new Set(
        (await searchAll(db, q, { entity: editor.entity, site })).filter((h) => h.dbKey === KIND_KEY[kind]).map((h) => h.id)
      );
      rows = rows.filter((r) => hits.has(String(r.id)));
    }
    return jsonResponse({ ok: true, kind, rows: rows.slice(0, 500) });
  } catch (err) {
    const e = err as { status?: number; message?: string };
    return jsonResponse({ ok: false, error: e.message ?? "Unauthorized" }, e.status ?? 401);
  }
}

export async function POST(request: Request) {
  const body = (await request.json()) as { kind?: string; ids?: string[]; action?: string; category?: string };
  const kind = body.kind as ContentKind;
  if (!(kind in KIND_KEY) || !Array.isArray(body.ids) || body.ids.length === 0) {
    return jsonResponse({ error: "kind and non-empty ids required" }, 400);
  }
  const action = body.action as BulkAction;
  if (!["publish", "trash", "restore", "categorize"].includes(action)) {
    return jsonResponse({ error: "unknown bulk action" }, 400);
  }
  if (action === "categorize" && !body.category) return jsonResponse({ error: "category required" }, 400);
  const db = await websiteDb();
  try {
    const editor = await requireWebsiteEditor(db, request, {
      scope: kind,
      publish: action === "publish",
    });
    const result = await bulkAction(db, kind, body.ids, action, body.category, editor);
    return jsonResponse({ ok: true, ...result });
  } catch (err) {
    const e = err as { status?: number; message?: string };
    return jsonResponse({ ok: false, error: e.message ?? "Bulk action failed" }, e.status ?? 500);
  }
}
