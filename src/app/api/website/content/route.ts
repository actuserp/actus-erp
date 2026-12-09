// Website content API (builder F): list + bulk actions (features 4, 10).
import { websiteDb, listSeedRows } from "@/lib/website/store";
import { bulkAction, searchAll, type BulkAction } from "@/lib/website/content";
import { WEBSITE_DBS, type ContentKind } from "@/lib/website/types";
import { jsonResponse } from "@/lib/crm-server";

export const dynamic = "force-dynamic";

const KIND_KEY: Record<ContentKind, string> = { pages: WEBSITE_DBS.pages, posts: WEBSITE_DBS.posts };

async function serialize(dbKey: string) {
  const db = await websiteDb();
  const table = await listSeedRows(db, dbKey);
  return table.rows.map((r) => {
    const obj: Record<string, unknown> = { id: r.id };
    for (const c of table.cols) obj[c] = r.get(c);
    return obj;
  });
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const kind = (url.searchParams.get("kind") ?? "pages") as ContentKind;
  if (!(kind in KIND_KEY)) return jsonResponse({ error: "kind must be pages or posts" }, 400);
  const status = url.searchParams.get("status") ?? "";
  const q = url.searchParams.get("q") ?? "";
  let rows = await serialize(KIND_KEY[kind]);
  if (status) rows = rows.filter((r) => r.Status === status);
  if (q) {
    const db = await websiteDb();
    const hits = new Set((await searchAll(db, q)).filter((h) => h.dbKey === KIND_KEY[kind]).map((h) => h.id));
    rows = rows.filter((r) => hits.has(String(r.id)));
  }
  return jsonResponse({ ok: true, kind, rows });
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
  const result = await bulkAction(db, kind, body.ids, action, body.category);
  return jsonResponse({ ok: true, ...result });
}
