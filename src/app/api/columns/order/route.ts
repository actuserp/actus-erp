import { getDb } from "@/lib/db";
import { fullSchema, jsonResponse, parseDbKey } from "@/lib/crm-server";
import { setColumnOrder } from "@/lib/column-order";

export const dynamic = "force-dynamic";

// Save one database's column order (the display order after a header
// drag). Every id must be a real column of the database; unknown ids
// are rejected rather than stored, so a stale client cannot corrupt
// the order. The client keeps the order in memory and applies it on
// the next render; the boot payload carries the stored order.
export async function POST(request: Request) {
  const body = (await request.json()) as { dbKey?: string; colIds?: string[] };
  if (typeof body.dbKey !== "string" || !Array.isArray(body.colIds)) {
    return jsonResponse({ error: "dbKey and colIds array required" }, 400);
  }
  const db = getDb();
  const parsed = await parseDbKey(db, body.dbKey);
  if (!parsed) return jsonResponse({ error: "unknown database" }, 404);
  const known = new Set((await fullSchema(db, parsed)).map((c) => c.id));
  const unknown = body.colIds.filter((id) => typeof id !== "string" || !known.has(id));
  if (unknown.length) return jsonResponse({ error: "unknown column: " + unknown.join(", ") }, 400);
  await setColumnOrder(db, parsed.key, body.colIds);
  return jsonResponse({ ok: true });
}
