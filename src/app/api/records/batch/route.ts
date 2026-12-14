import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { fullSchema, jsonResponse, parseDbKey, touchMeta } from "@/lib/crm-server";
import { firstDeniedWriteColumn, resolveActingUser, restoreHiddenValues } from "@/lib/column-access";
import { AUDIT_DB_KEY, actorName, auditDbLabel, logAudit } from "@/lib/audit";
import { cellValueError, normalizeCellValue, relationSelfLinkError } from "@/lib/csv-import";
import { handleAutomationEvent, type AutomationEffect } from "@/lib/automation";
import { guardCrmWrite } from "@/lib/write-guards";
import { CompanyAccessError } from "@/lib/company-access";

export const dynamic = "force-dynamic";

// Upsert CRM records as edited in the detail panel, the relation picker, or
// a board drag. The client sends the full record plus any records touched by
// a name change cascade; the server stores exactly what it is given.
export async function POST(request: Request) {
  const body = (await request.json()) as { records?: { db: string; rec: Record<string, unknown> }[]; actor?: string };
  if (!Array.isArray(body.records)) return jsonResponse({ error: "records array required" }, 400);
  const db = getDb();
  // Capture the before-state of every record in the batch first: the
  // engine needs it to tell a stage change from a plain edit, and the
  // audit trail needs it to tell a create from an update.
  const beforeById = new Map<string, Record<string, unknown>>();
  for (const item of Array.isArray(body.records) ? body.records : []) {
    if (!item || (item.db !== "deals" && item.db !== "contacts" && item.db !== "companies") || typeof item.rec?.id !== "string") continue;
    const row = await db.prepare("SELECT data FROM crm_records WHERE db = ? AND id = ?").get(item.db, item.rec.id) as
      | { data: string }
      | undefined;
    if (row) beforeById.set(item.rec.id, JSON.parse(row.data) as Record<string, unknown>);
  }
  // Per-column access (Dec 11, 2026): an identified non-admin caller may
  // not change a column they cannot edit. Checked for the whole batch
  // before any write, so a denied column fails the batch with 403 and
  // nothing is half-saved. Values in columns the caller cannot see are
  // restored from the stored record first, so a full-record save from a
  // stripped boot payload cannot delete them.
  const session = await getSessionUser(request);
  const caller = await resolveActingUser(db, session, body.actor);
  if (caller && caller.role !== "Admin") {
    for (const item of body.records) {
      if (!item || typeof item.db !== "string" || !item.rec || typeof item.rec.id !== "string") continue;
      if (item.db !== "deals" && item.db !== "contacts" && item.db !== "companies") continue;
      const dbKey = "crm:" + item.db;
      const denied = await firstDeniedWriteColumn(db, dbKey, beforeById.get(item.rec.id) ?? null, item.rec, caller);
      if (denied) return jsonResponse({ error: "Column \"" + denied + "\" is read-only for your role." }, 403);
      await restoreHiddenValues(db, dbKey, beforeById.get(item.rec.id) ?? null, item.rec, caller);
    }
  }
  // Company isolation (Batch A P0): every record in the batch, stored
  // and incoming, must belong to a business the caller is assigned to.
  try {
    for (const item of body.records) {
      if (!item || typeof item.db !== "string" || !item.rec || typeof item.rec.id !== "string") continue;
      if (item.db !== "deals" && item.db !== "contacts" && item.db !== "companies") continue;
      guardCrmWrite(beforeById.get(item.rec.id) ?? null, item.rec, caller?.entities);
    }
  } catch (err) {
    if (err instanceof CompanyAccessError) return jsonResponse({ error: err.message }, 403);
    throw err;
  }
  // Server-side validation (Dec 12, 2026 sweep): an existing record
  // may not have its name cleared to blank, a relation may not link a
  // record to itself, and money fields round to cents.
  const schemaByDb = new Map<string, { id: string; type: string }[]>();
  for (const item of body.records) {
    if (!item || typeof item.db !== "string" || !item.rec || typeof item.rec.id !== "string") continue;
    if (item.db !== "deals" && item.db !== "contacts" && item.db !== "companies") continue;
    if (!schemaByDb.has(item.db)) {
      const parsed = await parseDbKey(db, "crm:" + item.db);
      schemaByDb.set(item.db, parsed ? await fullSchema(db, parsed) : []);
    }
    for (const col of schemaByDb.get(item.db) || []) {
      if ((col.type === "email" || col.type === "url") && item.rec[col.id] != null && String(item.rec[col.id]) !== "") {
        const err = cellValueError(col.type, item.rec[col.id]);
        if (err) return jsonResponse({ error: "Invalid " + col.type + ": " + String(item.rec[col.id]) }, 400);
      }
    }
    const before = beforeById.get(item.rec.id);
    if (before && "name" in item.rec && String(item.rec.name ?? "").trim() === "") {
      return jsonResponse({ error: "Name must not be blank." }, 400);
    }
    for (const [field, value] of Object.entries(item.rec)) {
      if (typeof value === "string" && value.startsWith("@")) {
        const selfError = relationSelfLinkError(value, item.rec.id);
        if (selfError) return jsonResponse({ error: selfError }, 400);
      }
      if (/value|amount|price|cost/i.test(field) && typeof value === "number") {
        item.rec[field] = normalizeCellValue("money", value);
      }
    }
  }
  const upsert = await db.prepare(
    "INSERT INTO crm_records (db, id, data, position) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(db, id) DO UPDATE SET data = excluded.data"
  );
  const maxPos = await db.prepare("SELECT db, COALESCE(MAX(position), -1) AS m FROM crm_records GROUP BY db");
  const positions = new Map<string, number>();
  for (const row of (await maxPos.all()) as { db: string; m: number }[]) positions.set(row.db, row.m);
  await db.exec("BEGIN");
  try {
    for (const item of body.records) {
      if (!item || typeof item.db !== "string" || !item.rec || typeof item.rec.id !== "string") continue;
      if (item.db !== "deals" && item.db !== "contacts" && item.db !== "companies") continue;
      const next = (positions.get(item.db) ?? -1) + 1;
      await upsert.run(item.db, item.rec.id, JSON.stringify(item.rec), next);
      positions.set(item.db, next);
      await touchMeta(db, "crm:" + item.db, item.rec.id, actorName(caller, body.actor));
    }
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  // Audit trail (bug 8): one entry per record that actually changed (a
  // create, or an update whose data differs); name-change cascades log
  // each record they touch. Logged after the commit, so an audit failure
  // can never roll back the save.
  let auditLogged = false;
  for (const item of body.records) {
    if (!item || typeof item.db !== "string" || !item.rec || typeof item.rec.id !== "string") continue;
    if (item.db !== "deals" && item.db !== "contacts" && item.db !== "companies") continue;
    const before = beforeById.get(item.rec.id);
    if (before && JSON.stringify(before) === JSON.stringify(item.rec)) continue;
    const logged = await logAudit(db, {
      action: before ? "edited" : "created",
      actor: actorName(caller, body.actor),
      dbKey: "crm:" + item.db,
      dbLabel: auditDbLabel("crm:" + item.db),
      rowId: item.rec.id,
      title: String(item.rec.name ?? item.rec.id),
      entity: typeof item.rec.entity === "string" && item.rec.entity ? item.rec.entity : "Entity 1",
    });
    if (logged) auditLogged = true;
  }
  // Flow automation: stage changes drive the rules (new lead assignment,
  // invoice draft on win). Engine errors never fail the save.
  const effects: AutomationEffect[] = [];
  for (const item of body.records) {
    if (!item || typeof item.db !== "string" || !item.rec || typeof item.rec.id !== "string") continue;
    const before = beforeById.get(item.rec.id);
    const type = !before ? "record.created" : "record.updated";
    if (type === "record.updated" && JSON.stringify(before) === JSON.stringify(item.rec)) continue;
    try {
      const run = await handleAutomationEvent(db, {
        type,
        db: item.db,
        rowId: item.rec.id,
        record: item.rec,
        before: before ?? null,
        after: item.rec,
      });
      effects.push(...run);
    } catch (err) {
      console.error("[automation] event failed:", err instanceof Error ? err.message : String(err));
    }
  }
  return jsonResponse({ ok: true, effects, ...(auditLogged ? { auditDbKey: AUDIT_DB_KEY } : {}) });
}
