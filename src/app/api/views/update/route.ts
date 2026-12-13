import { getDb } from "@/lib/db";
import { jsonResponse, parseDbKey } from "@/lib/crm-server";
import { getSessionUser } from "@/lib/auth";
import { resolveActingUser } from "@/lib/column-access";
import { AUDIT_DB_KEY, actorName, auditDbLabel, logAuditEvent } from "@/lib/audit";

export const dynamic = "force-dynamic";

// Rename a view, or retarget a board's grouping column / a calendar's date
// column. Only the fields present in the patch are changed.
export async function POST(request: Request) {
  const body = (await request.json()) as {
    dbKey?: string;
    viewId?: string;
    patch?: { name?: string; groupBy?: string; dateBy?: string; endBy?: string; coverBy?: string; addressBy?: string; settings?: unknown };
    actor?: string;
  };
  if (typeof body.dbKey !== "string" || typeof body.viewId !== "string" || !body.patch) {
    return jsonResponse({ error: "dbKey, viewId and patch required" }, 400);
  }
  const db = getDb();
  const parsed = await parseDbKey(db, body.dbKey);
  if (!parsed) return jsonResponse({ error: "unknown database" }, 404);
  const sets: string[] = [];
  const values: (string | null)[] = [];
  if (typeof body.patch.name === "string" && body.patch.name.trim()) {
    sets.push("name = ?");
    values.push(body.patch.name);
  }
  if (body.patch.groupBy === null || typeof body.patch.groupBy === "string") {
    sets.push("group_by = ?");
    values.push(body.patch.groupBy);
  }
  if (body.patch.dateBy === null || typeof body.patch.dateBy === "string") {
    sets.push("date_by = ?");
    values.push(body.patch.dateBy);
  }
  if (body.patch.endBy === null || typeof body.patch.endBy === "string") {
    sets.push("end_by = ?");
    values.push(body.patch.endBy);
  }
  if (body.patch.coverBy === null || typeof body.patch.coverBy === "string") {
    sets.push("cover_by = ?");
    values.push(body.patch.coverBy);
  }
  if (body.patch.addressBy === null || typeof body.patch.addressBy === "string") {
    sets.push("address_by = ?");
    values.push(body.patch.addressBy);
  }
  if (body.patch.settings === null || (body.patch.settings && typeof body.patch.settings === "object")) {
    sets.push("settings = ?");
    values.push(body.patch.settings === null ? null : JSON.stringify(body.patch.settings));
  }
  if (!sets.length) return jsonResponse({ error: "nothing to update" }, 400);
  await db.prepare(`UPDATE views SET ${sets.join(", ")} WHERE db_key = ? AND view_id = ?`).run(...values, parsed.key, body.viewId);
  const session = await getSessionUser(request);
  const actor = actorName(await resolveActingUser(db, session, body.actor), body.actor);
  const auditId = await logAuditEvent(db, {
    detail: `Updated view "${body.patch.name ?? body.viewId}" in ${auditDbLabel(body.dbKey)}`,
    dbKey: body.dbKey,
    dbLabel: auditDbLabel(body.dbKey),
    rowId: body.viewId,
    actor,
  });
  return jsonResponse({ ok: true, ...(auditId ? { auditDbKey: AUDIT_DB_KEY } : {}) });
}
