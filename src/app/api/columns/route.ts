import { getDb } from "@/lib/db";
import { crmDefaultFor, jsonResponse, parseDbKey, readOwners, seedDefaultFor } from "@/lib/crm-server";
import { getSessionUser } from "@/lib/auth";
import { resolveActingUser } from "@/lib/column-access";
import { AUDIT_DB_KEY, actorName, auditDbLabel, logAuditEvent } from "@/lib/audit";
import { isValidFormula } from "@/lib/formula";

// Automatic Created/Last-edited columns read from record_meta, so they
// store no per-row value.
const AUTO_TYPES = ["created_time", "created_by", "updated_time", "updated_by", "formula"];

export const dynamic = "force-dynamic";

// Add a user column to a CRM or seeded database. The client generates the
// column id (custom_<timestamp>) and sends it; the server stores the column
// definition and fills in a default value on every existing record, mirroring
// the mockup's addColumnToDb.
export async function POST(request: Request) {
  const body = (await request.json()) as {
    dbKey?: string;
    column?: { id?: string; label?: string; type?: string; options?: unknown[]; target?: string; formula?: string };
    actor?: string;
  };
  if (typeof body.dbKey !== "string" || !body.column || typeof body.column.id !== "string") {
    return jsonResponse({ error: "dbKey and column with id required" }, 400);
  }
  const type = typeof body.column.type === "string" ? body.column.type : "text";
  if (type === "formula") {
    const expr = typeof body.column.formula === "string" ? body.column.formula : "";
    if (!expr.trim() || !isValidFormula(expr)) {
      return jsonResponse({ error: "Formula must be an expression like {Amount} * {Quantity}." }, 400);
    }
  }
  const label = typeof body.column.label === "string" ? body.column.label : body.column.id;
  // Options are select/status/multi-select choices, stored as objects
  // {label, color} (plain strings from older clients are normalized too).
  // A Relation column stores its target database key as a single option.
  let options: unknown[] | undefined;
  if (type === "formula") options = [String(body.column.formula)];
  else if (type === "relation" && typeof body.column.target === "string") options = [body.column.target];
  else if (Array.isArray(body.column.options)) options = body.column.options.filter((o) => typeof o === "string" || (o && typeof o === "object"));
  const db = getDb();
  const parsed = await parseDbKey(db, body.dbKey);
  if (!parsed) return jsonResponse({ error: "unknown database" }, 404);
  await db.exec("BEGIN");
  try {
    const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM custom_cols WHERE db_key = ?").get(parsed.key)) as {
      m: number;
    };
    await db.prepare("INSERT INTO custom_cols (db_key, col_id, label, type, options, position) VALUES (?, ?, ?, ?, ?, ?)").run(
      parsed.key,
      body.column.id,
      label,
      type,
      options ? JSON.stringify(options) : null,
      pos.m + 1
    );
    const optionLabels =
      options && type !== "relation"
        ? options.map((o) => (typeof o === "string" ? o : (o as { label: string }).label))
        : undefined;
    if (parsed.kind === "crm" && !AUTO_TYPES.includes(type)) {
      const def = crmDefaultFor(type, optionLabels, readOwners());
      const rows = (await db.prepare("SELECT id, data FROM crm_records WHERE db = ?").all(parsed.db)) as {
        id: string;
        data: string;
      }[];
      const update = await db.prepare("UPDATE crm_records SET data = ? WHERE db = ? AND id = ?");
      for (const row of rows) {
        const rec = JSON.parse(row.data) as Record<string, unknown>;
        rec[body.column.id] = def;
        await update.run(JSON.stringify(rec), parsed.db, row.id);
      }
    } else if (!AUTO_TYPES.includes(type)) {
      const def = seedDefaultFor(type, optionLabels);
      const rows = (await db.prepare("SELECT id FROM seed_rows WHERE db_key = ?").all(parsed.key)) as { id: string }[];
      const insert = await db.prepare("INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, ?, ?, ?)");
      for (const row of rows) await insert.run(parsed.key, body.column.id, row.id, JSON.stringify(def));
    }
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  const session = await getSessionUser(request);
  const actor = actorName(await resolveActingUser(db, session, body.actor));
  const auditId = await logAuditEvent(db, {
    detail: `Added column "${label}" (${type}) to ${auditDbLabel(body.dbKey)}`,
    dbKey: body.dbKey,
    dbLabel: auditDbLabel(body.dbKey),
    actor,
    after: type,
  });
  return jsonResponse({ ok: true, ...(auditId ? { auditDbKey: AUDIT_DB_KEY } : {}) });
}
