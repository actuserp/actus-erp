import { getDb } from "@/lib/db";
import { jsonResponse, parseDbKey } from "@/lib/crm-server";
import { getSessionUser } from "@/lib/auth";
import { resolveActingUser } from "@/lib/column-access";
import { AUDIT_DB_KEY, actorName, auditDbLabel, logAuditEvent } from "@/lib/audit";
import { isValidFormula } from "@/lib/formula";

export const dynamic = "force-dynamic";

// Add a user column to a CRM or seeded database. The client generates the
// column id (custom_<timestamp>) and sends it; the server stores the column
// definition only. Existing records keep an empty value: writing a type
// default onto every row made a new Number column read 0 everywhere and a
// new Status column claim a status nobody chose. New records still get
// defaults when they are created.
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
    const expr =
      typeof body.column.formula === "string"
        ? body.column.formula
        : Array.isArray(body.column.options) && typeof body.column.options[0] === "string"
          ? body.column.options[0]
          : "";
    body.column.formula = expr;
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
  if (type === "relation") {
    const target = typeof body.column.target === "string" ? body.column.target : "";
    if (!target || !(await parseDbKey(db, target))) {
      return jsonResponse({ error: "Choose which database this relation links to." }, 400);
    }
  }
  // Idempotent by column id: a repeat submit of the same add (double
  // click, retry after a lost response) returns success without
  // inserting a second column or refilling defaults.
  const existing = (await db
    .prepare("SELECT col_id FROM custom_cols WHERE db_key = ? AND col_id = ?")
    .get(parsed.key, body.column.id)) as { col_id: string } | undefined;
  if (existing) return jsonResponse({ ok: true, existing: true });
  await db.exec("BEGIN");
  try {
    const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM custom_cols WHERE db_key = ?").get(parsed.key)) as {
      m: number;
    };
    await db
      .prepare(
        "INSERT INTO custom_cols (db_key, col_id, label, type, options, position) VALUES (?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT (db_key, col_id) DO NOTHING"
      )
      .run(parsed.key, body.column.id, label, type, options ? JSON.stringify(options) : null, pos.m + 1);
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  const session = await getSessionUser(request);
  const actor = actorName(await resolveActingUser(db, session, body.actor), body.actor);
  const auditId = await logAuditEvent(db, {
    detail: `Added column "${label}" (${type}) to ${auditDbLabel(body.dbKey)}`,
    dbKey: body.dbKey,
    dbLabel: auditDbLabel(body.dbKey),
    actor,
    after: type,
  });
  return jsonResponse({ ok: true, ...(auditId ? { auditDbKey: AUDIT_DB_KEY } : {}) });
}
