import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { baseSchema, dropDependentViews, jsonResponse, parseDbKey } from "@/lib/crm-server";
import { firstNonEditableColumn, resolveActingUser } from "@/lib/column-access";
import { AUDIT_DB_KEY, actorName, auditDbLabel, logAuditEvent } from "@/lib/audit";
import { carryStageMeaningRename } from "@/lib/constraints";

export const dynamic = "force-dynamic";

// Update a column's label, type, and options, and apply the client-computed
// converted values for every record in one transaction. Base columns are
// stored as an override row in custom_cols (col_id = the base column id),
// which the client merges onto the base column instead of appending as an
// extra column. Changing a type drops views grouped or placed by the column,
// the same as deleting it would.
export async function POST(request: Request) {
  const body = (await request.json()) as {
    dbKey?: string;
    colId?: string;
    label?: string;
    type?: string;
    options?: unknown;
    values?: Record<string, unknown>;
    actor?: string;
  };
  if (typeof body.dbKey !== "string" || typeof body.colId !== "string") {
    return jsonResponse({ error: "dbKey and colId required" }, 400);
  }
  const db = getDb();
  const parsed = await parseDbKey(db, body.dbKey);
  if (!parsed) return jsonResponse({ error: "unknown database" }, 404);
  // Per-column access (Dec 11, 2026): converted values are writes to
  // this column, so an identified non-admin caller who cannot edit it
  // is refused before the transaction starts. (Label/type/option
  // changes stay under the existing role-permission model.)
  if (body.values && typeof body.values === "object") {
    const session = await getSessionUser(request);
    const caller = await resolveActingUser(db, session, body.actor);
    if (caller && caller.role !== "Admin") {
      const denied = await firstNonEditableColumn(db, parsed.key, [body.colId], caller);
      if (denied) return jsonResponse({ error: "Column \"" + denied + "\" is read-only for your role." }, 403);
    }
  }
  const existing = (await db.prepare("SELECT col_id, label, type, options FROM custom_cols WHERE db_key = ? AND col_id = ?").get(
    parsed.key,
    body.colId
  )) as { col_id: string; label: string; type: string; options: string | null } | undefined;
  const isBase = !existing && (parsed.kind === "crm" || /^c\d+$/.test(body.colId));
  // The old type matters for base columns too: changing a base Date column
  // must drop the calendar views that use it, same as a custom column.
  const oldType = existing
    ? existing.type
    : isBase
      ? ((await baseSchema(db, parsed)).find((c) => c.id === body.colId)?.type ?? null)
      : null;
  const newLabel = typeof body.label === "string" && body.label.trim() ? body.label.trim() : null;
  const newType = typeof body.type === "string" && body.type ? body.type : null;
  const newOptions = body.options !== undefined ? JSON.stringify(body.options) : null;
  const typeChanged = newType !== null && oldType !== null && newType !== oldType;
  // Batch B (ID 22): an option rename carries any explicit stage
  // meaning mapping to the new name, so the constraint finder reads
  // the renamed stage the same way. The pair is derived from the
  // converted values against the stored values before the write.
  let stageRename: { oldLabel: string; newLabel: string } | null = null;
  if (body.values && typeof body.values === "object" && body.options !== undefined) {
    try {
      const newLabels = [...new Set(Object.values(body.values).map((v) => String(v ?? "")).filter(Boolean))];
      const oldLabels = new Set<string>();
      if (parsed.kind === "crm") {
        const rows = (await db.prepare("SELECT id, data FROM crm_records WHERE db = ?").all(parsed.db)) as { id: string; data: string }[];
        for (const row of rows) {
          if (!(row.id in body.values)) continue;
          const rec = JSON.parse(row.data) as Record<string, unknown>;
          const old = String(rec[body.colId] ?? "");
          if (old) oldLabels.add(old);
        }
      } else if (parsed.kind === "seed" && /^c\d+$/.test(body.colId)) {
        const idx = Number(body.colId.slice(1));
        const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?").all(parsed.key)) as { id: string; cells: string }[];
        for (const row of rows) {
          if (!(row.id in body.values)) continue;
          const cells = JSON.parse(row.cells) as unknown[];
          const old = String(cells[idx + 1] ?? "");
          if (old) oldLabels.add(old);
        }
      }
      if (oldLabels.size === 1 && newLabels.length === 1) {
        const oldLabel = [...oldLabels][0];
        if (oldLabel !== newLabels[0]) stageRename = { oldLabel, newLabel: newLabels[0] };
      }
    } catch {
      stageRename = null;
    }
  }
  await db.exec("BEGIN");
  try {
    if (existing) {
      const sets: string[] = [];
      const vals: string[] = [];
      if (newLabel !== null) { sets.push("label = ?"); vals.push(newLabel); }
      if (newType !== null) { sets.push("type = ?"); vals.push(newType); }
      if (newOptions !== null) { sets.push("options = ?"); vals.push(newOptions); }
      if (sets.length) await db.prepare(`UPDATE custom_cols SET ${sets.join(", ")} WHERE db_key = ? AND col_id = ?`).run(...vals, parsed.key, body.colId);
    } else if (isBase) {
      // Base column override: label/type/options live in custom_cols under
      // the base column id; the client merges it onto the base column.
      let label = newLabel;
      let type = newType;
      if (parsed.kind === "seed") {
        const idx = Number(body.colId.slice(1));
        const row = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(parsed.key)) as { cols: string } | undefined;
        const cols = row ? (JSON.parse(row.cols) as [string, string?][]) : [];
        if (cols[idx]) {
          if (!label) label = cols[idx][0];
          if (!type) type = idx === 0 ? "title" : cols[idx][1] === "chip" ? "status" : cols[idx][1] === "money" ? "money" : cols[idx][1] === "date" ? "date" : cols[idx][1] === "file" ? "file" : cols[idx][1] === "place" ? "place" : "text";
          if (newLabel !== null) {
            cols[idx][0] = newLabel;
            await db.prepare("UPDATE seed_dbs SET cols = ? WHERE key = ?").run(JSON.stringify(cols), parsed.key);
          }
        }
      } else {
        /* A base column edited without a new label or type keeps its own:
           falling back to "text" here would silently retype a Status
           column (and hide its options) the next time it loads. */
        const base = (await baseSchema(db, parsed)).find((c) => c.id === body.colId);
        if (!label) label = base?.label ?? body.colId;
        if (!type) type = base?.type ?? "text";
      }
      if (!label) label = body.colId;
      if (!type) type = "text";
      await db.prepare(
        "INSERT INTO custom_cols (db_key, col_id, label, type, options, position) VALUES (?, ?, ?, ?, ?, 0) " +
          "ON CONFLICT(db_key, col_id) DO UPDATE SET label = excluded.label, type = excluded.type, options = excluded.options"
      ).run(parsed.key, body.colId, label, type, newOptions);
      if (newLabel !== null) {
        await db.prepare(
          "INSERT INTO col_labels (db_key, col_id, label) VALUES (?, ?, ?) " +
            "ON CONFLICT(db_key, col_id) DO UPDATE SET label = excluded.label"
        ).run(parsed.key, body.colId, newLabel);
      }
    } else {
      await db.exec("ROLLBACK");
      return jsonResponse({ error: "unknown column" }, 404);
    }
    // Converted values, keyed by record/row id.
    if (body.values && typeof body.values === "object") {
      if (parsed.kind === "crm") {
        const rows = (await db.prepare("SELECT id, data FROM crm_records WHERE db = ?").all(parsed.db)) as { id: string; data: string }[];
        const update = await db.prepare("UPDATE crm_records SET data = ? WHERE db = ? AND id = ?");
        for (const row of rows) {
          if (!(row.id in body.values)) continue;
          const rec = JSON.parse(row.data) as Record<string, unknown>;
          rec[body.colId] = body.values[row.id];
          await update.run(JSON.stringify(rec), parsed.db, row.id);
        }
      } else if (parsed.kind === "seed" && /^c\d+$/.test(body.colId)) {
        // A seeded base column keeps its values in the row cells, even
        // once an override row exists in custom_cols for its options:
        // custom_values is only read for custom columns, so writing
        // there would orphan the renamed values on the next load.
        const idx = Number(body.colId.slice(1));
        const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?").all(parsed.key)) as { id: string; cells: string }[];
        const update = await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?");
        for (const row of rows) {
          if (!(row.id in body.values)) continue;
          const cells = JSON.parse(row.cells) as unknown[];
          cells[idx + 1] = body.values[row.id] ?? "";
          await update.run(JSON.stringify(cells), parsed.key, row.id);
        }
      } else if (existing) {
        const upsert = await db.prepare(
          "INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, ?, ?, ?) " +
            "ON CONFLICT(db_key, col_id, row_id) DO UPDATE SET value = excluded.value"
        );
        for (const [rowId, v] of Object.entries(body.values)) await upsert.run(parsed.key, body.colId, rowId, JSON.stringify(v));
      }
    }
    if (typeChanged) await dropDependentViews(db, parsed.key, body.colId);
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  let auditId: string | null = null;
  if (newLabel !== null || typeChanged) {
    const session = await getSessionUser(request);
    const actor = actorName(await resolveActingUser(db, session, body.actor), body.actor);
    auditId = await logAuditEvent(db, {
      detail:
        `Changed column "${newLabel ?? existing?.label ?? body.colId}" in ${auditDbLabel(body.dbKey)}` +
        (typeChanged ? ` from ${oldType} to ${newType}` : ""),
      dbKey: body.dbKey,
      dbLabel: auditDbLabel(body.dbKey),
      actor,
      before: oldType ?? "",
      after: newType ?? newLabel ?? "",
    });
  }
  if (stageRename) await carryStageMeaningRename(db, parsed.key, stageRename.oldLabel, stageRename.newLabel);
  return jsonResponse({ ok: true, ...(auditId ? { auditDbKey: AUDIT_DB_KEY } : {}) });
}
