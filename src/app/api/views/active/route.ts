import { getDb } from "@/lib/db";
import { jsonResponse, parseDbKey } from "@/lib/crm-server";

export const dynamic = "force-dynamic";

// Switch the active view tab for a database.
export async function POST(request: Request) {
  const body = (await request.json()) as { dbKey?: string; viewId?: string };
  if (typeof body.dbKey !== "string" || typeof body.viewId !== "string") {
    return jsonResponse({ error: "dbKey and viewId required" }, 400);
  }
  const db = getDb();
  const parsed = await parseDbKey(db, body.dbKey);
  if (!parsed) return jsonResponse({ error: "unknown database" }, 404);
  await db.prepare("INSERT INTO active_views (db_key, view_id) VALUES (?, ?) ON CONFLICT (db_key) DO UPDATE SET view_id = EXCLUDED.view_id").run(parsed.key, body.viewId);
  return jsonResponse({ ok: true });
}
