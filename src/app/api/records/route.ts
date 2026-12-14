import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { insertMeta, jsonResponse, localToday } from "@/lib/crm-server";
import { firstDeniedWriteColumn, resolveActingUser } from "@/lib/column-access";
import { AUDIT_DB_KEY, actorName, auditDbLabel, logAudit } from "@/lib/audit";
import { handleAutomationEvent, type AutomationEffect } from "@/lib/automation";
import { guardCrmWrite } from "@/lib/write-guards";
import { CompanyAccessError } from "@/lib/company-access";
import { activeEntityFor } from "@/lib/active-entity";
import { syncRelationsForDb } from "@/lib/relation-columns";

export const dynamic = "force-dynamic";

// Create one CRM record. The client builds the record (id included) and
// unshifts it to the top of the list, so the server shifts every existing
// record down one position and inserts the new one at position 0.
export async function POST(request: Request) {
  const body = (await request.json()) as { db?: string; record?: Record<string, unknown>; actor?: string };
  if (typeof body.db !== "string" || !body.record || typeof body.record.id !== "string") {
    return jsonResponse({ error: "db and record with id required" }, 400);
  }
  if (body.db !== "deals" && body.db !== "contacts" && body.db !== "companies") {
    return jsonResponse({ error: "unknown database" }, 400);
  }
  const db = getDb();
  // Per-column access (Dec 11, 2026): an identified non-admin caller may
  // not set a column they cannot edit to anything but its default (a
  // create carries the defaults the system would assign anyway).
  const session = await getSessionUser(request);
  const caller = await resolveActingUser(db, session, body.actor);
  if (caller && caller.role !== "Admin") {
    const denied = await firstDeniedWriteColumn(db, "crm:" + body.db, null, body.record, caller);
    if (denied) return jsonResponse({ error: "Column \"" + denied + "\" is read-only for your role." }, 403);
  }
  // Entity implied by the active business: stamp it when the
  // client did not name one (the field is hidden in normal forms).
  if (typeof body.record.entity !== "string" || body.record.entity.trim() === "") {
    body.record.entity = await activeEntityFor(db, caller, session);
  }
  try {
    guardCrmWrite(null, body.record, caller?.entities);
  } catch (err) {
    if (err instanceof CompanyAccessError) return jsonResponse({ error: err.message }, 403);
    throw err;
  }
  await db.exec("BEGIN");
  try {
    await db.prepare("UPDATE crm_records SET position = position + 1 WHERE db = ?").run(body.db);
    await db.prepare("INSERT INTO crm_records (db, id, data, position) VALUES (?, ?, ?, 0)").run(
      body.db,
      body.record.id,
      JSON.stringify(body.record)
    );
    const by = actorName(caller, body.actor);
    const dateProps: Record<string, string> = { deals: "next", contacts: "follow", companies: "review" };
    const d = typeof body.record[dateProps[body.db]] === "string" && body.record[dateProps[body.db]] ? String(body.record[dateProps[body.db]]) : localToday();
    await insertMeta(db, "crm:" + body.db, body.record.id, d, by);
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  // Audit trail (bug 8): logged after the commit, so an audit failure
  // can never roll back the record itself.
  const auditId = await logAudit(db, {
    action: "created",
    actor: actorName(caller, body.actor),
    dbKey: "crm:" + body.db,
    dbLabel: auditDbLabel("crm:" + body.db),
    rowId: body.record.id,
    title: String(body.record.name ?? body.record.id),
    entity: typeof body.record.entity === "string" && body.record.entity ? body.record.entity : "Entity 1",
  });
  // Flow automation: a new lead starts the round-robin assignment rule.
  // Engine errors never fail the save.
  let effects: AutomationEffect[] = [];
  try {
    effects = await handleAutomationEvent(db, { type: "record.created", db: body.db, rowId: body.record.id, record: body.record });
  } catch (err) {
    console.error("[automation] event failed:", err instanceof Error ? err.message : String(err));
  }
  try {
    await syncRelationsForDb(db, "crm:" + body.db);
  } catch (err) {
    console.error("[relation] reciprocal sync failed:", err instanceof Error ? err.message : String(err));
  }
  return jsonResponse({ ok: true, effects, ...(auditId ? { auditDbKey: AUDIT_DB_KEY } : {}) });
}
