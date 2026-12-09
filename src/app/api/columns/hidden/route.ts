import { getDb } from "@/lib/db";
import { jsonResponse, parseDbKey } from "@/lib/crm-server";

export const dynamic = "force-dynamic";

// Hide or show a column. Hidden columns stay in the database and come back
// from the Properties panel.
export async function POST(request: Request) {
  const body = (await request.json()) as { dbKey?: string; colId?: string; hidden?: boolean };
  if (typeof body.dbKey !== "string" || typeof body.colId !== "string" || typeof body.hidden !== "boolean") {
    return jsonResponse({ error: "dbKey, colId and hidden required" }, 400);
  }
  const db = getDb();
  const parsed = await parseDbKey(db, body.dbKey);
  if (!parsed) return jsonResponse({ error: "unknown database" }, 404);
  if (body.hidden) {
    await db.prepare("INSERT OR IGNORE INTO hidden_cols (db_key, col_id) VALUES (?, ?)").run(parsed.key, body.colId);
  } else {
    await db.prepare("DELETE FROM hidden_cols WHERE db_key = ? AND col_id = ?").run(parsed.key, body.colId);
  }
  return jsonResponse({ ok: true });
}
