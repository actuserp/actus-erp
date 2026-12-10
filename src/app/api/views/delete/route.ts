import { getDb } from "@/lib/db";
import { jsonResponse, parseDbKey, resetActiveView } from "@/lib/crm-server";

export const dynamic = "force-dynamic";

// Delete a view. The active view falls back to the first remaining view;
// when no views are left, the defaults are rebuilt (Table plus Board and
// Calendar when the database has a status or date column).
export async function POST(request: Request) {
  const body = (await request.json()) as { dbKey?: string; viewId?: string };
  if (typeof body.dbKey !== "string" || typeof body.viewId !== "string") {
    return jsonResponse({ error: "dbKey and viewId required" }, 400);
  }
  const db = getDb();
  const parsed = await parseDbKey(db, body.dbKey);
  if (!parsed) return jsonResponse({ error: "unknown database" }, 404);
  await db.exec("BEGIN");
  try {
    await db.prepare("DELETE FROM views WHERE db_key = ? AND view_id = ?").run(parsed.key, body.viewId);
    const active = await db.prepare("SELECT view_id FROM active_views WHERE db_key = ?").get(parsed.key) as
      | { view_id: string }
      | undefined;
    if (!active || active.view_id === body.viewId) await resetActiveView(db, parsed);
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  return jsonResponse({ ok: true });
}
