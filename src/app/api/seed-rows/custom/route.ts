import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { jsonResponse, parseDbKey, touchMeta } from "@/lib/crm-server";
import { firstNonEditableColumn, resolveActingUser } from "@/lib/column-access";

export const dynamic = "force-dynamic";

// Set the value of a user-added column on one seeded row. Seeded rows are
// plain arrays, so custom-column values live in custom_values, not in the
// row itself.
export async function POST(request: Request) {
  const body = (await request.json()) as { dbKey?: string; colId?: string; rowId?: string; value?: unknown; actor?: string };
  if (typeof body.dbKey !== "string" || typeof body.colId !== "string" || typeof body.rowId !== "string") {
    return jsonResponse({ error: "dbKey, colId and rowId required" }, 400);
  }
  const db = getDb();
  const parsed = await parseDbKey(db, body.dbKey);
  if (!parsed || parsed.kind !== "seed") return jsonResponse({ error: "unknown seeded database" }, 404);
  // Per-column access (Dec 11, 2026): an identified non-admin caller may
  // not write a column they cannot edit.
  const session = await getSessionUser(request);
  const caller = await resolveActingUser(db, session, body.actor);
  if (caller && caller.role !== "Admin") {
    const denied = await firstNonEditableColumn(db, parsed.key, [body.colId], caller);
    if (denied) return jsonResponse({ error: "Column \"" + denied + "\" is read-only for your role." }, 403);
  }
  await db.prepare(
    "INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(db_key, col_id, row_id) DO UPDATE SET value = excluded.value"
  ).run(parsed.key, body.colId, body.rowId, JSON.stringify(body.value ?? ""));
  await touchMeta(db, parsed.key, body.rowId, "Ron Burgundy");
  return jsonResponse({ ok: true });
}
