import { getDb } from "@/lib/db";
import { dropDependentViews, ensureViewsExist, jsonResponse, parseDbKey, remapBaseColumnRefs } from "@/lib/crm-server";
import { deleteColumnAccess } from "@/lib/column-access";
import { removeFromColumnOrder, shiftColumnOrder } from "@/lib/column-order";
import { getSessionUser } from "@/lib/auth";
import { resolveActingUser } from "@/lib/column-access";
import { AUDIT_DB_KEY, actorName, auditDbLabel, logAuditEvent } from "@/lib/audit";

export const dynamic = "force-dynamic";

// Delete a column, mirroring the mockup's deleteColumnFlow exactly.
// - CRM custom: the column definition goes and the field is deleted from
//   every record.
// - CRM base: the data is kept. Note the mockup's code pushes the column to
//   its hidden list and then filters that same id back out in the same
//   function, so the column stays visible; the server mirrors the code, not
//   the comment, so a reload shows the same table the user just saw.
// - Seeded custom: the column definition, its per-row values, and its label
//   entry are removed.
// - Seeded base: the column is spliced out of the stored column list and
//   out of every row's cells, and every positional reference to a later
//   column shifts down one (views, hidden columns, rename labels, base
//   overrides, saved searches); only the deleted column's own label goes.
//   References to the deleted column itself drop their view or filter.
// In every case, views grouped or placed by the column are dropped, and the
// default views are rebuilt when none are left.
export async function POST(request: Request) {
  const body = (await request.json()) as {
    dbKey?: string;
    colId?: string;
    custom?: boolean;
    seedIdx?: number | null;
    actor?: string;
  };
  if (typeof body.dbKey !== "string" || typeof body.colId !== "string") {
    return jsonResponse({ error: "dbKey and colId required" }, 400);
  }
  const db = getDb();
  const parsed = await parseDbKey(db, body.dbKey);
  if (!parsed) return jsonResponse({ error: "unknown database" }, 404);
  const labelRow = (await db
    .prepare("SELECT label FROM custom_cols WHERE db_key = ? AND col_id = ?")
    .get(parsed.key, body.colId)) as { label: string } | undefined;
  const isCustom =
    body.custom === true ||
    !!await db.prepare("SELECT col_id FROM custom_cols WHERE db_key = ? AND col_id = ?").get(parsed.key, body.colId);
  await db.exec("BEGIN");
  try {
    // The mockup clears the column's hidden entry after every delete.
    // This runs before the base-column remap below: the remap shifts a
    // later hidden column down onto the deleted id, and clearing after
    // the remap would delete that shifted entry instead.
    await db.prepare("DELETE FROM hidden_cols WHERE db_key = ? AND col_id = ?").run(parsed.key, body.colId);
    // Per-column access (Dec 11, 2026): a deleted column drops its
    // access rule, so a re-added column with the same id never inherits
    // the old column's access.
    await deleteColumnAccess(db, parsed.key, body.colId);
    if (parsed.kind === "crm") {
      if (isCustom) {
        // The column is gone, so its order entry goes too.
        await removeFromColumnOrder(db, parsed.key, body.colId);
        await db.prepare("DELETE FROM custom_cols WHERE db_key = ? AND col_id = ?").run(parsed.key, body.colId);
        const rows = (await db.prepare("SELECT id, data FROM crm_records WHERE db = ?").all(parsed.db)) as {
          id: string;
          data: string;
        }[];
        const update = await db.prepare("UPDATE crm_records SET data = ? WHERE db = ? AND id = ?");
        for (const row of rows) {
          const rec = JSON.parse(row.data) as Record<string, unknown>;
          delete rec[body.colId];
          await update.run(JSON.stringify(rec), parsed.db, row.id);
        }
      }
      // CRM base columns keep their data and stay visible (see header note).
    } else if (isCustom) {
      await db.prepare("DELETE FROM custom_cols WHERE db_key = ? AND col_id = ?").run(parsed.key, body.colId);
      await db.prepare("DELETE FROM custom_values WHERE db_key = ? AND col_id = ?").run(parsed.key, body.colId);
      await db.prepare("DELETE FROM col_labels WHERE db_key = ? AND col_id = ?").run(parsed.key, body.colId);
      // The column is gone, so its order entry goes too.
      await removeFromColumnOrder(db, parsed.key, body.colId);
    } else {
      const idx = typeof body.seedIdx === "number" ? body.seedIdx : Number(body.colId.slice(1));
      const row = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(parsed.key)) as { cols: string } | undefined;
      if (row) {
        const cols = JSON.parse(row.cols) as [string, string?][];
        if (cols[idx]) {
          cols.splice(idx, 1);
          await db.prepare("UPDATE seed_dbs SET cols = ? WHERE key = ?").run(JSON.stringify(cols), parsed.key);
          const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?").all(parsed.key)) as {
            id: string;
            cells: string;
          }[];
          const update = await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?");
          for (const r of rows) {
            const cells = JSON.parse(r.cells) as unknown[];
            cells.splice(idx + 1, 1);
            await update.run(JSON.stringify(cells), parsed.key, r.id);
          }
          // Column ids past the deleted one shift down, so every stored
          // reference to them (views, hidden columns, labels, overrides,
          // saved searches) is remapped in this same transaction; the
          // deleted column's own label and override rows go with it.
          await remapBaseColumnRefs(db, parsed.key, idx);
          // The stored column order shifts the same way: the deleted id
          // drops and later positional ids move down one.
          await shiftColumnOrder(db, parsed.key, idx);
        }
      }
    }
    await dropDependentViews(db, parsed.key, body.colId);
    await ensureViewsExist(db, parsed);
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  const session = await getSessionUser(request);
  const actor = actorName(await resolveActingUser(db, session, body.actor), body.actor);
  const auditId = await logAuditEvent(db, {
    detail: `Deleted column "${labelRow?.label ?? body.colId}" from ${auditDbLabel(body.dbKey)}`,
    dbKey: body.dbKey,
    dbLabel: auditDbLabel(body.dbKey),
    actor,
    before: labelRow?.label ?? body.colId,
  });
  return jsonResponse({ ok: true, ...(auditId ? { auditDbKey: AUDIT_DB_KEY } : {}) });
}
