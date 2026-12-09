import { getDb } from "@/lib/db";
import { jsonResponse, parseDbKey } from "@/lib/crm-server";

export const dynamic = "force-dynamic";

// Create a view (Table, Board grouped by a status column, or Calendar
// placed by a date column) and make it the active view, mirroring the
// mockup's createView.
export async function POST(request: Request) {
  const body = (await request.json()) as {
    dbKey?: string;
    view?: { id?: string; name?: string; type?: string; groupBy?: string; dateBy?: string; endBy?: string; coverBy?: string; addressBy?: string; settings?: unknown };
  };
  if (typeof body.dbKey !== "string" || !body.view || typeof body.view.id !== "string") {
    return jsonResponse({ error: "dbKey and view with id required" }, 400);
  }
  const db = getDb();
  const parsed = await parseDbKey(db, body.dbKey);
  if (!parsed) return jsonResponse({ error: "unknown database" }, 404);
  const name = typeof body.view.name === "string" && body.view.name ? body.view.name : body.view.type ?? "Table";
  const type = typeof body.view.type === "string" ? body.view.type : "table";
  await db.exec("BEGIN");
  try {
    const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM views WHERE db_key = ?").get(parsed.key)) as {
      m: number;
    };
    await db.prepare(
      "INSERT INTO views (db_key, view_id, name, type, group_by, date_by, end_by, cover_by, address_by, settings, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(
      parsed.key,
      body.view.id,
      name,
      type,
      typeof body.view.groupBy === "string" ? body.view.groupBy : null,
      typeof body.view.dateBy === "string" ? body.view.dateBy : null,
      typeof body.view.endBy === "string" ? body.view.endBy : null,
      typeof body.view.coverBy === "string" ? body.view.coverBy : null,
      typeof body.view.addressBy === "string" ? body.view.addressBy : null,
      body.view.settings && typeof body.view.settings === "object" ? JSON.stringify(body.view.settings) : null,
      pos.m + 1
    );
    await db.prepare("INSERT INTO active_views (db_key, view_id) VALUES (?, ?) ON CONFLICT (db_key) DO UPDATE SET view_id = EXCLUDED.view_id").run(parsed.key, body.view.id);
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  return jsonResponse({ ok: true });
}
