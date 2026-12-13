import { getDb } from "@/lib/db";
import { jsonResponse, parseDbKey, resetActiveView } from "@/lib/crm-server";
import { getSessionUser } from "@/lib/auth";
import { resolveActingUser } from "@/lib/column-access";
import { AUDIT_DB_KEY, actorName, auditDbLabel, logAuditEvent } from "@/lib/audit";

export const dynamic = "force-dynamic";

// Delete a view. The active view falls back to the first remaining view;
// when no views are left, the defaults are rebuilt (Table plus Board and
// Calendar when the database has a status or date column).
export async function POST(request: Request) {
  const body = (await request.json()) as { dbKey?: string; viewId?: string; actor?: string };
  if (typeof body.dbKey !== "string" || typeof body.viewId !== "string") {
    return jsonResponse({ error: "dbKey and viewId required" }, 400);
  }
  const db = getDb();
  const doomedView = (await db
    .prepare("SELECT name, type FROM views WHERE db_key = ? AND view_id = ?")
    .get(body.dbKey, body.viewId)) as { name: string; type: string } | undefined;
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
  const session = await getSessionUser(request);
  const actor = actorName(await resolveActingUser(db, session, body.actor), body.actor);
  const auditId = await logAuditEvent(db, {
    detail: `Deleted ${doomedView?.type ?? "table"} view "${doomedView?.name ?? body.viewId}" from ${auditDbLabel(body.dbKey)}`,
    dbKey: body.dbKey,
    dbLabel: auditDbLabel(body.dbKey),
    rowId: body.viewId,
    actor,
    before: doomedView?.name ?? body.viewId,
  });
  return jsonResponse({ ok: true, ...(auditId ? { auditDbKey: AUDIT_DB_KEY } : {}) });
}
