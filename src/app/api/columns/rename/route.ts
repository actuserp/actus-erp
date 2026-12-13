import { getDb } from "@/lib/db";
import { jsonResponse, parseDbKey } from "@/lib/crm-server";
import { getSessionUser } from "@/lib/auth";
import { resolveActingUser } from "@/lib/column-access";
import { AUDIT_DB_KEY, actorName, auditDbLabel, logAuditEvent } from "@/lib/audit";

export const dynamic = "force-dynamic";

// Rename a column. Custom columns rename in custom_cols. CRM base columns
// rename through col_labels. Seeded base columns rename in col_labels and
// in the stored seed_dbs column label, mirroring the mockup's
// renameColumnFlow, which keeps the stored label in sync for panel titles.
export async function POST(request: Request) {
  const body = (await request.json()) as { dbKey?: string; colId?: string; label?: string; actor?: string };
  if (typeof body.dbKey !== "string" || typeof body.colId !== "string" || typeof body.label !== "string") {
    return jsonResponse({ error: "dbKey, colId and label required" }, 400);
  }
  if (!body.label.trim()) return jsonResponse({ error: "label must not be empty" }, 400);
  const db = getDb();
  const parsed = await parseDbKey(db, body.dbKey);
  if (!parsed) return jsonResponse({ error: "unknown database" }, 404);
  const isCustom = await db.prepare("SELECT col_id FROM custom_cols WHERE db_key = ? AND col_id = ?").get(parsed.key, body.colId);
  await db.exec("BEGIN");
  try {
    if (isCustom) {
      await db.prepare("UPDATE custom_cols SET label = ? WHERE db_key = ? AND col_id = ?").run(
        body.label,
        parsed.key,
        body.colId
      );
    } else if (parsed.kind === "seed" && /^c\d+$/.test(body.colId)) {
      const idx = Number(body.colId.slice(1));
      const row = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(parsed.key)) as { cols: string } | undefined;
      if (row) {
        const cols = JSON.parse(row.cols) as [string, string?][];
        if (cols[idx]) {
          cols[idx][0] = body.label;
          await db.prepare("UPDATE seed_dbs SET cols = ? WHERE key = ?").run(JSON.stringify(cols), parsed.key);
        }
      }
      await db.prepare(
        "INSERT INTO col_labels (db_key, col_id, label) VALUES (?, ?, ?) " +
          "ON CONFLICT(db_key, col_id) DO UPDATE SET label = excluded.label"
      ).run(parsed.key, body.colId, body.label);
    } else {
      await db.prepare(
        "INSERT INTO col_labels (db_key, col_id, label) VALUES (?, ?, ?) " +
          "ON CONFLICT(db_key, col_id) DO UPDATE SET label = excluded.label"
      ).run(parsed.key, body.colId, body.label);
    }
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  const session = await getSessionUser(request);
  const actor = actorName(await resolveActingUser(db, session, body.actor), body.actor);
  const auditId = await logAuditEvent(db, {
    detail: `Renamed a column to "${body.label}" in ${auditDbLabel(body.dbKey)}`,
    dbKey: body.dbKey,
    dbLabel: auditDbLabel(body.dbKey),
    actor,
    after: body.label,
  });
  return jsonResponse({ ok: true, ...(auditId ? { auditDbKey: AUDIT_DB_KEY } : {}) });
}
