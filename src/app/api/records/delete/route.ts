import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { resolveActingUser } from "@/lib/column-access";
import { deleteMeta, jsonResponse } from "@/lib/crm-server";
import { AUDIT_DB_KEY, actorName, auditDbLabel, logAudit } from "@/lib/audit";
import { guardCrmWrite } from "@/lib/write-guards";
import { CompanyAccessError } from "@/lib/company-access";

export const dynamic = "force-dynamic";

// Delete one CRM record. The client clears the deleted record's id from
// related records in memory but does not save them, so the server clears the
// dangling links itself: a deleted company clears companyId on its deals and
// contacts, a deleted contact clears contactId on its deals. The
// denormalized name strings are left in place, exactly as the mockup does.
export async function POST(request: Request) {
  const body = (await request.json()) as { db?: string; id?: string; actor?: string };
  if (typeof body.db !== "string" || typeof body.id !== "string") {
    return jsonResponse({ error: "db and id required" }, 400);
  }
  if (body.db !== "deals" && body.db !== "contacts" && body.db !== "companies") {
    return jsonResponse({ error: "unknown database" }, 400);
  }
  const db = getDb();
  const session = await getSessionUser(request);
  const caller = await resolveActingUser(db, session, body.actor);
  const actor = actorName(caller, body.actor);
  // Audit trail (bug 8): capture the name before the delete removes it.
  const doomed = await db.prepare("SELECT data FROM crm_records WHERE db = ? AND id = ?").get(body.db, body.id) as
    | { data: string }
    | undefined;
  let doomedRec: Record<string, unknown> = {};
  try {
    doomedRec = doomed ? (JSON.parse(doomed.data) as Record<string, unknown>) : {};
  } catch {
    doomedRec = {};
  }
  try {
    guardCrmWrite(doomedRec, null, caller?.entities);
  } catch (err) {
    if (err instanceof CompanyAccessError) return jsonResponse({ error: err.message }, 403);
    throw err;
  }
  const clearLink = async (targetDb: string, field: string): Promise<void> => {
    const rows = (await db.prepare("SELECT id, data FROM crm_records WHERE db = ?").all(targetDb)) as {
      id: string;
      data: string;
    }[];
    const update = await db.prepare("UPDATE crm_records SET data = ? WHERE db = ? AND id = ?");
    for (const row of rows) {
      const rec = JSON.parse(row.data) as Record<string, unknown>;
      if (rec[field] === body.id) {
        rec[field] = null;
        await update.run(JSON.stringify(rec), targetDb, row.id);
      }
    }
  };
  await db.exec("BEGIN");
  try {
    if (body.db === "companies") {
      await clearLink("deals", "companyId");
      await clearLink("contacts", "companyId");
    }
    if (body.db === "contacts") {
      await clearLink("deals", "contactId");
    }
    await db.prepare("DELETE FROM crm_records WHERE db = ? AND id = ?").run(body.db, body.id);
    await deleteMeta(db, "crm:" + body.db, body.id);
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  const auditId = await logAudit(db, {
    action: "deleted",
    actor,
    dbKey: "crm:" + body.db,
    dbLabel: auditDbLabel("crm:" + body.db),
    rowId: body.id,
    title: String(doomedRec.name ?? body.id),
    entity: typeof doomedRec.entity === "string" && doomedRec.entity ? doomedRec.entity : "Entity 1",
  });
  return jsonResponse({ ok: true, ...(auditId ? { auditDbKey: AUDIT_DB_KEY } : {}) });
}
