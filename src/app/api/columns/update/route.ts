import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { baseSchema, dropDependentViews, jsonResponse, parseDbKey } from "@/lib/crm-server";
import { firstNonEditableColumn, resolveActingUser } from "@/lib/column-access";
import { AUDIT_DB_KEY, actorName, auditDbLabel, logAuditEvent } from "@/lib/audit";
import { carryStageMeaningRenames, type StageRename } from "@/lib/constraints";
import {
  encodeRelationOptions,
  parseRelationConfig,
  readColumnValues,
  relationConversionPreview,
  relationTargetOf,
  syncReciprocalRelation,
  type RelationConfig,
} from "@/lib/relation-columns";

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
    target?: string;
    relation?: Partial<RelationConfig>;
    confirmClear?: boolean;
    optionRenames?: unknown;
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
  const existing = (await db.prepare("SELECT col_id, label, type, options, target FROM custom_cols WHERE db_key = ? AND col_id = ?").get(
    parsed.key,
    body.colId
  )) as { col_id: string; label: string; type: string; options: string | null; target: string | null } | undefined;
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
  let newOptions = body.options !== undefined ? JSON.stringify(body.options) : null;
  // Relation columns (Batch E): the target and the Notion-style
  // relation settings (limit, two-way, reciprocal name) are editable
  // after creation. Pointing the column at a new target, or turning
  // another type into a relation, previews the loss first: values
  // that do not link to the new target would clear, and the write
  // only proceeds when the caller confirms that count.
  const wantsRelation = newType === "relation" || typeof body.target === "string" || body.relation !== undefined;
  let relationTarget = "";
  let relationCfg: RelationConfig | null = null;
  if (wantsRelation) {
    const oldOptions = existing?.options ? (JSON.parse(existing.options) as unknown) : undefined;
    relationTarget =
      (typeof body.target === "string" && body.target) || relationTargetOf(oldOptions, existing?.target);
    if (!relationTarget || !(await parseDbKey(db, relationTarget))) {
      return jsonResponse({ error: "Choose which database this relation links to." }, 400);
    }
    relationCfg = { ...parseRelationConfig(oldOptions), ...(body.relation ?? {}) };
    const currentValues = body.values && typeof body.values === "object"
      ? body.values
      : await readColumnValues(db, parsed.key, body.colId);
    const preview = relationConversionPreview(currentValues, relationTarget);
    if (preview.cleared > 0 && body.confirmClear !== true) {
      return jsonResponse(
        {
          error:
            preview.cleared + " value" + (preview.cleared === 1 ? "" : "s") +
            " do not link to the new target and would be cleared. Confirm to continue.",
          preview,
          needsConfirm: true,
        },
        409
      );
    }
    if (preview.cleared > 0) {
      body.values = { ...(body.values ?? {}) };
      for (const id of preview.clearedIds) body.values[id] = "";
    }
    if (relationCfg.limit === "one") {
      const vals = body.values && typeof body.values === "object" ? body.values : currentValues;
      const multi = Object.entries(vals).filter(([, v]) => String(v ?? "").includes(","));
      if (multi.length && body.confirmClear !== true) {
        return jsonResponse(
          { error: multi.length + " records link to more than one record. A one-record limit would keep only the first link. Confirm to continue.", needsConfirm: true, preview: { filled: multi.length, kept: 0, cleared: multi.length } },
          409
        );
      }
      if (multi.length) {
        body.values = { ...(body.values ?? {}) };
        for (const [id, v] of multi) body.values[id] = String(v).split(",")[0].trim();
      }
    }
    newOptions = JSON.stringify(encodeRelationOptions(relationTarget, relationCfg));
  }
  const typeChanged = newType !== null && oldType !== null && newType !== oldType;
  // Batch B (ID 22): an option rename carries any explicit stage
  // meaning mapping to the new name, so the constraint finder reads
  // the renamed stage the same way. Scope: only the Stage/Status
  // column of a constraint source database carries mappings.
  // Renaming an option on any other column (Source, Department,
  // and so on) must not move a stage mapping that happens to share
  // the label. The client sends the renames it staged, which also
  // covers a stage no record currently uses; without them, renames
  // are derived from the converted values as old to new pairs, so
  // several renames in one edit all carry, not just a lone pair.
  let stageRenames: StageRename[] = [];
  {
    const colLabel = existing?.label
      ?? (await baseSchema(db, parsed).catch(() => [])).find((c) => c.id === body.colId)?.label
      ?? "";
    const isStageColumn = colLabel === "Stage" || colLabel === "Status";
    if (isStageColumn && Array.isArray(body.optionRenames)) {
      stageRenames = body.optionRenames
        .filter((r): r is StageRename =>
          !!r && typeof r === "object" &&
          typeof (r as StageRename).oldLabel === "string" &&
          typeof (r as StageRename).newLabel === "string")
        .map((r) => ({ oldLabel: r.oldLabel, newLabel: r.newLabel }));
    }
    if (isStageColumn && !stageRenames.length && body.values && typeof body.values === "object" && body.options !== undefined) {
      try {
        const pairs = new Map<string, StageRename>();
        const notePair = (oldLabel: string, newLabel: string) => {
          if (oldLabel && newLabel && oldLabel !== newLabel) {
            pairs.set(oldLabel + "\u0000" + newLabel, { oldLabel, newLabel });
          }
        };
        if (parsed.kind === "crm") {
          const rows = (await db.prepare("SELECT id, data FROM crm_records WHERE db = ?").all(parsed.db)) as { id: string; data: string }[];
          for (const row of rows) {
            if (!(row.id in body.values)) continue;
            const rec = JSON.parse(row.data) as Record<string, unknown>;
            notePair(String(rec[body.colId] ?? ""), String(body.values[row.id] ?? ""));
          }
        } else if (parsed.kind === "seed" && /^c\d+$/.test(body.colId)) {
          const idx = Number(body.colId.slice(1));
          const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?").all(parsed.key)) as { id: string; cells: string }[];
          for (const row of rows) {
            if (!(row.id in body.values)) continue;
            const cells = JSON.parse(row.cells) as unknown[];
            notePair(String(cells[idx + 1] ?? ""), String(body.values[row.id] ?? ""));
          }
        }
        stageRenames = [...pairs.values()];
      } catch {
        stageRenames = [];
      }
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
      if (relationTarget) { sets.push("target = ?"); vals.push(relationTarget); }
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
        "INSERT INTO custom_cols (db_key, col_id, label, type, options, target, position) VALUES (?, ?, ?, ?, ?, ?, 0) " +
          "ON CONFLICT(db_key, col_id) DO UPDATE SET label = excluded.label, type = excluded.type, options = excluded.options, target = excluded.target"
      ).run(parsed.key, body.colId, label, type, newOptions, relationTarget || null);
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
  if (stageRenames.length) await carryStageMeaningRenames(db, parsed.key, stageRenames);
  // Two-way relation: create or refresh the reciprocal column on the
  // target database and recompute its backlinks from this column.
  // Turning two-way off never deletes the reciprocal column or its
  // values; it just stops syncing, the same never-delete rule the
  // repair follows for kept databases.
  let reciprocal: { reciprocalColId: string; changed: number } | null = null;
  if (relationCfg && relationCfg.twoWay && relationTarget) {
    reciprocal = await syncReciprocalRelation(db, {
      sourceDbKey: parsed.key,
      sourceColId: body.colId,
      sourceLabel: newLabel ?? existing?.label ?? body.colId,
      targetDbKey: relationTarget,
      reciprocalLabel: relationCfg.reciprocalLabel,
    });
  }
  return jsonResponse({ ok: true, ...(reciprocal ? { reciprocal } : {}), ...(auditId ? { auditDbKey: AUDIT_DB_KEY } : {}) });
}
