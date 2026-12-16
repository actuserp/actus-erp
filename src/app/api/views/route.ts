import { getDb } from "@/lib/db";
import { jsonResponse, parseDbKey } from "@/lib/crm-server";
import { getSessionUser } from "@/lib/auth";
import { resolveActingUser } from "@/lib/column-access";
import { AUDIT_DB_KEY, actorName, auditDbLabel, logAuditEvent } from "@/lib/audit";
import { personalUserKey, setPersonalActiveView } from "@/lib/personal-layout";

export const dynamic = "force-dynamic";

// Create a view (Table, Board grouped by a status column, or Calendar
// placed by a date column) and make it the active view, mirroring the
// mockup's createView.
export async function POST(request: Request) {
  const body = (await request.json()) as {
    dbKey?: string;
    entity?: string;
    view?: { id?: string; name?: string; type?: string; groupBy?: string; dateBy?: string; endBy?: string; coverBy?: string; addressBy?: string; settings?: unknown };
    actor?: string;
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
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  const session = await getSessionUser(request);
  const caller = await resolveActingUser(db, session, body.actor);
  const actor = actorName(caller, body.actor);
  // C1: a new view opens for its creator (personal choice); the
  // team default does not move for everyone else.
  try {
    const entity = (typeof body.entity === "string" && body.entity.trim()) ||
      caller?.defaultEntity || caller?.entities?.[0] || "Entity 1";
    await setPersonalActiveView(db, {
      entity, userKey: personalUserKey(caller), dbKey: parsed.key, viewId: body.view.id,
    });
  } catch { /* personal choice is best-effort; the view exists */ }
  const auditId = await logAuditEvent(db, {
    detail: `Created ${type} view "${name}" in ${auditDbLabel(body.dbKey)}`,
    dbKey: body.dbKey,
    dbLabel: auditDbLabel(body.dbKey),
    rowId: body.view.id,
    actor,
    after: type,
  });
  return jsonResponse({ ok: true, ...(auditId ? { auditDbKey: AUDIT_DB_KEY } : {}) });
}
