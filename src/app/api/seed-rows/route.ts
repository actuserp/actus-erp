import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { insertMeta, jsonResponse, localToday, parseDbKey, seedDefaultFor } from "@/lib/crm-server";
import { canViewColumn, listColumnAccess, resolveActingUser } from "@/lib/column-access";
import { handleAutomationEvent, type AutomationEffect } from "@/lib/automation";
import { AUDIT_DB_KEY, AUDIT_IMMUTABLE_ERROR, actorName, auditDbLabel, isAuditTrailDb, logAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

// Read one seeded database back, in the shape loadState returns it
// ({ cols, rows }), so the client can refresh a table the automation
// engine just wrote to (tasks, the notification feed, a drafted
// invoice) without reloading the whole app state.
export async function GET(request: Request) {
  const dbKey = new URL(request.url).searchParams.get("dbKey");
  if (!dbKey) return jsonResponse({ error: "dbKey required" }, 400);
  const db = getDb();
  const parsed = await parseDbKey(db, dbKey);
  if (!parsed || parsed.kind !== "seed") return jsonResponse({ error: "unknown seeded database" }, 404);
  const dbRow = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(parsed.key)) as { cols: string } | undefined;
  if (!dbRow) return jsonResponse({ error: "unknown seeded database" }, 404);
  const rows = (await db
    .prepare("SELECT cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC")
    .all(parsed.key)) as { cells: string }[];
  const cells = rows.map((r) => JSON.parse(r.cells) as unknown[]);
  // Per-column access (Dec 11, 2026): values in columns the caller may
  // not see are blanked in place (removing a cell would shift every
  // later column). Identity is the Supabase session when one exists,
  // else the ?asUser= name.
  const session = await getSessionUser(request);
  const caller = await resolveActingUser(db, session, new URL(request.url).searchParams.get("asUser"));
  if (caller && caller.role !== "Admin") {
    const rules = (await listColumnAccess(db))[parsed.key] || {};
    for (const [colId, rule] of Object.entries(rules)) {
      if (canViewColumn(rule, caller)) continue;
      // The title column (c0) is the record's name and stays visible.
      if (colId === "c0") continue;
      const m = /^c(\d+)$/.exec(colId);
      if (!m) continue;
      const idx = Number(m[1]);
      for (const row of cells) if (idx + 1 < row.length) row[idx + 1] = "";
    }
  }
  return jsonResponse({ ok: true, dbKey, cols: JSON.parse(dbRow.cols), rows: cells });
}

// Append one row to a seeded database, with a default cell per column and
// a default value for every user-added column, mirroring the mockup's
// "+ New record" on seeded tables. Returns the new row id and cells so the
// client can open the record right away.
export async function POST(request: Request) {
  const body = (await request.json()) as { dbKey?: string; actor?: string };
  if (typeof body.dbKey !== "string") return jsonResponse({ error: "dbKey required" }, 400);
  if (isAuditTrailDb(body.dbKey)) return jsonResponse({ error: AUDIT_IMMUTABLE_ERROR }, 403);
  const db = getDb();
  const session = await getSessionUser(request);
  const actor = actorName(await resolveActingUser(db, session, body.actor));
  const parsed = await parseDbKey(db, body.dbKey);
  if (!parsed || parsed.kind !== "seed") return jsonResponse({ error: "unknown seeded database" }, 404);
  const dbRow = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(parsed.key)) as { cols: string } | undefined;
  if (!dbRow) return jsonResponse({ error: "unknown seeded database" }, 404);
  const cols = JSON.parse(dbRow.cols) as [string, string?][];
  const id = "r" + Date.now().toString(36);
  const cells: unknown[] = [id];
  for (let i = 0; i < cols.length; i++) cells.push(cols[i][1] === "money" ? 0 : "");
  const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(parsed.key)) as {
    m: number;
  };
  await db.exec("BEGIN");
  try {
    await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
      parsed.key,
      id,
      JSON.stringify(cells),
      pos.m + 1
    );
    const custom = (await db.prepare("SELECT col_id, type, options FROM custom_cols WHERE db_key = ?").all(parsed.key)) as {
      col_id: string;
      type: string;
      options: string | null;
    }[];
    const insertVal = await db.prepare("INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, ?, ?, ?)");
    for (const c of custom) {
      // Automatic Created/Last-edited columns read from record_meta, so
      // they store no per-row value.
      if (c.type === "created_time" || c.type === "created_by" || c.type === "updated_time" || c.type === "updated_by") continue;
      const opts = c.options ? (JSON.parse(c.options) as unknown[]) : undefined;
      const labels = Array.isArray(opts) ? opts.map((o) => (typeof o === "string" ? o : (o as { label: string }).label)) : undefined;
      const isCategory = c.col_id === "category" && (parsed.key === "workflows:workflows" || parsed.key === "workflows:process-maps");
      await insertVal.run(parsed.key, c.col_id, id, JSON.stringify(isCategory ? "" : seedDefaultFor(c.type, labels)));
    }
    await insertMeta(db, parsed.key, id, localToday(), actor);
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  // Flow automation: a blank new row can be a Pending approval request.
  // Engine errors never fail the save.
  let effects: AutomationEffect[] = [];
  try {
    effects = await handleAutomationEvent(db, { type: "seed_row.created", dbKey: body.dbKey, rowId: id, after: cells });
  } catch (err) {
    console.error("[automation] event failed:", err instanceof Error ? err.message : String(err));
  }
  const auditId = await logAudit(db, {
    action: "created",
    actor,
    dbKey: body.dbKey,
    dbLabel: auditDbLabel(body.dbKey),
    rowId: id,
    title: String(cells[1] ?? "") || "Untitled",
  });
  return jsonResponse({ ok: true, id, cells, effects, ...(auditId ? { auditDbKey: AUDIT_DB_KEY } : {}) });
}
