import { getDb } from "@/lib/db";
import { jsonResponse, parseDbKey, touchMeta } from "@/lib/crm-server";

export const dynamic = "force-dynamic";

// Set the value of a user-added column on one seeded row. Seeded rows are
// plain arrays, so custom-column values live in custom_values, not in the
// row itself.
export async function POST(request: Request) {
  const body = (await request.json()) as { dbKey?: string; colId?: string; rowId?: string; value?: unknown };
  if (typeof body.dbKey !== "string" || typeof body.colId !== "string" || typeof body.rowId !== "string") {
    return jsonResponse({ error: "dbKey, colId and rowId required" }, 400);
  }
  const db = getDb();
  const parsed = await parseDbKey(db, body.dbKey);
  if (!parsed || parsed.kind !== "seed") return jsonResponse({ error: "unknown seeded database" }, 404);
  await db.prepare(
    "INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(db_key, col_id, row_id) DO UPDATE SET value = excluded.value"
  ).run(parsed.key, body.colId, body.rowId, JSON.stringify(body.value ?? ""));
  await touchMeta(db, parsed.key, body.rowId, "Ron Burgundy");
  return jsonResponse({ ok: true });
}
