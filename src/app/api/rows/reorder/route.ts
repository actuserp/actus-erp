import { getDb } from "@/lib/db";
import { jsonResponse, parseDbKey } from "@/lib/crm-server";
import { AUDIT_IMMUTABLE_ERROR, isAuditTrailDb } from "@/lib/audit";

export const dynamic = "force-dynamic";

// Persist a table row order (Batch E Notion-style drag handle).
// Body: { dbKey, ids } with the full visible order; positions are
// rewritten in one transaction. Unknown ids are ignored, rows not
// named keep their place after the named ones.
export async function POST(request: Request) {
  const body = (await request.json()) as { dbKey?: string; ids?: unknown };
  if (typeof body.dbKey !== "string" || !Array.isArray(body.ids)) {
    return jsonResponse({ error: "dbKey and ids required" }, 400);
  }
  if (isAuditTrailDb(body.dbKey)) return jsonResponse({ error: AUDIT_IMMUTABLE_ERROR }, 403);
  const ids = body.ids.filter((x): x is string => typeof x === "string" && x !== "");
  if (!ids.length || ids.length > 5000) return jsonResponse({ error: "ids must list the rows in order" }, 400);
  const db = getDb();
  const parsed = await parseDbKey(db, body.dbKey);
  if (!parsed) return jsonResponse({ error: "unknown database" }, 404);
  await db.exec("BEGIN");
  try {
    if (parsed.kind === "crm") {
      const update = await db.prepare("UPDATE crm_records SET position = ? WHERE db = ? AND id = ?");
      for (let i = 0; i < ids.length; i++) await update.run(i, parsed.db, ids[i]);
    } else {
      const update = await db.prepare("UPDATE seed_rows SET position = ? WHERE db_key = ? AND id = ?");
      for (let i = 0; i < ids.length; i++) await update.run(i, parsed.key, ids[i]);
    }
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  return jsonResponse({ ok: true, count: ids.length });
}
