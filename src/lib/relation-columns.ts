// Relation columns, Notion style (Batch E, Dec 14, 2026).
//
// A relation column links records in one database to records in
// another. The stored value is one marker ("@sb:module:key:id", or
// "@co:"/"@ct:"/"@dl:" for the CRM tables) or, when the limit allows
// many, several markers joined with ", ". The column definition lives
// in custom_cols: options[0] is the target database key (the shape
// older clients read) and options[1], when present, is
// "relcfg:{json}" carrying { limit, twoWay, reciprocalLabel,
// reciprocalColId, reciprocalOf }.
//
// Two-way relations keep a reciprocal relation column on the target
// database. The reciprocal column is derived: syncReciprocalRelation
// recomputes it from the source column, so editing either side and
// re-saving the definition converges instead of drifting. Nothing
// here deletes records; a target change that would strand existing
// links is reported as a count first and only clears values when the
// caller confirms.

import type { ActusDb } from "./db";
import { parseDbKey } from "./crm-server";

export type RelationLimit = "one" | "many";

export type RelationConfig = {
  limit: RelationLimit;
  twoWay: boolean;
  reciprocalLabel: string;
  reciprocalColId: string;
  reciprocalOf: string;
};

export const DEFAULT_RELATION_CONFIG: RelationConfig = {
  limit: "many",
  twoWay: false,
  reciprocalLabel: "",
  reciprocalColId: "",
  reciprocalOf: "",
};

const CFG_PREFIX = "relcfg:";

export function encodeRelationOptions(target: string, cfg: Partial<RelationConfig>): string[] {
  const full: RelationConfig = { ...DEFAULT_RELATION_CONFIG, ...cfg };
  return [target, CFG_PREFIX + JSON.stringify(full)];
}

export function parseRelationConfig(options: unknown): RelationConfig {
  const out: RelationConfig = { ...DEFAULT_RELATION_CONFIG };
  if (!Array.isArray(options)) return out;
  for (const o of options) {
    if (typeof o !== "string" || !o.startsWith(CFG_PREFIX)) continue;
    try {
      const parsed = JSON.parse(o.slice(CFG_PREFIX.length)) as Partial<RelationConfig>;
      if (parsed.limit === "one" || parsed.limit === "many") out.limit = parsed.limit;
      if (typeof parsed.twoWay === "boolean") out.twoWay = parsed.twoWay;
      if (typeof parsed.reciprocalLabel === "string") out.reciprocalLabel = parsed.reciprocalLabel;
      if (typeof parsed.reciprocalColId === "string") out.reciprocalColId = parsed.reciprocalColId;
      if (typeof parsed.reciprocalOf === "string") out.reciprocalOf = parsed.reciprocalOf;
    } catch {
      // A malformed config reads as the defaults, never as a crash.
    }
  }
  return out;
}

export function relationTargetOf(options: unknown, storedTarget?: string | null): string {
  if (storedTarget) return storedTarget;
  if (Array.isArray(options)) {
    for (const o of options) {
      if (typeof o === "string" && o && !o.startsWith(CFG_PREFIX) && !o.startsWith("fmt:")) return o;
    }
  }
  return "";
}

/** Marker prefix a link to this database carries. */
export function markerPrefixFor(dbKey: string): string {
  if (dbKey === "crm:companies") return "@co:";
  if (dbKey === "crm:contacts") return "@ct:";
  if (dbKey === "crm:deals") return "@dl:";
  const parts = dbKey.split(":");
  return "@sb:" + parts[0] + ":" + parts.slice(1).join(":") + ":";
}

export function markerFor(dbKey: string, id: string): string {
  return markerPrefixFor(dbKey) + id;
}

/** Split a stored relation value into markers. */
export function relationMarkers(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => String(v)).filter(Boolean);
  const s = String(value ?? "").trim();
  if (!s) return [];
  return s.split(",").map((x) => x.trim()).filter(Boolean);
}

export function joinMarkers(markers: string[]): string {
  return [...new Set(markers.filter(Boolean))].join(", ");
}

/**
 * Conversion preview for pointing a column at a (new) relation
 * target: how many filled values already link to that target and
 * survive, and how many would be cleared because they are plain
 * text or link somewhere else. Pure; the caller decides.
 */
export function relationConversionPreview(
  values: Record<string, unknown>,
  targetDbKey: string
): { filled: number; kept: number; cleared: number; clearedIds: string[] } {
  const prefix = markerPrefixFor(targetDbKey);
  let filled = 0;
  let kept = 0;
  const clearedIds: string[] = [];
  for (const [rowId, v] of Object.entries(values)) {
    const markers = relationMarkers(v);
    if (!markers.length) continue;
    filled += 1;
    if (markers.every((m) => m.startsWith(prefix))) kept += 1;
    else clearedIds.push(rowId);
  }
  return { filled, kept, cleared: clearedIds.length, clearedIds };
}

/**
 * Plan the reciprocal column values from the source column values.
 * sourceValues: source row id -> stored value (markers to target).
 * Returns target row id -> joined markers back to the source rows.
 * Pure, so the sync rules are unit-testable without a database.
 */
export function planReciprocalValues(
  sourceDbKey: string,
  targetDbKey: string,
  sourceValues: Record<string, unknown>
): Record<string, string> {
  const prefix = markerPrefixFor(targetDbKey);
  const back: Record<string, string[]> = {};
  for (const [rowId, v] of Object.entries(sourceValues)) {
    for (const m of relationMarkers(v)) {
      if (!m.startsWith(prefix)) continue;
      const targetId = m.slice(prefix.length);
      if (!targetId) continue;
      (back[targetId] = back[targetId] || []).push(markerFor(sourceDbKey, rowId));
    }
  }
  const out: Record<string, string> = {};
  for (const [targetId, markers] of Object.entries(back)) out[targetId] = joinMarkers(markers);
  return out;
}

type ColRow = { col_id: string; label: string; type: string; options: string | null; target: string | null };

async function customCol(db: ActusDb, dbKey: string, colId: string): Promise<ColRow | undefined> {
  return (await db
    .prepare("SELECT col_id, label, type, options, target FROM custom_cols WHERE db_key = ? AND col_id = ?")
    .get(dbKey, colId)) as ColRow | undefined;
}

/** Read every stored value of one column, keyed by row id. */
export async function readColumnValues(db: ActusDb, dbKey: string, colId: string): Promise<Record<string, unknown>> {
  const parsed = await parseDbKey(db, dbKey);
  const out: Record<string, unknown> = {};
  if (!parsed) return out;
  if (parsed.kind === "crm") {
    const rows = (await db.prepare("SELECT id, data FROM crm_records WHERE db = ?").all(parsed.db)) as {
      id: string;
      data: string;
    }[];
    for (const r of rows) {
      try {
        out[r.id] = (JSON.parse(r.data) as Record<string, unknown>)[colId] ?? "";
      } catch {
        out[r.id] = "";
      }
    }
    return out;
  }
  if (/^c\d+$/.test(colId)) {
    const idx = Number(colId.slice(1));
    const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?").all(dbKey)) as {
      id: string;
      cells: string;
    }[];
    for (const r of rows) {
      try {
        out[r.id] = (JSON.parse(r.cells) as unknown[])[idx + 1] ?? "";
      } catch {
        out[r.id] = "";
      }
    }
    return out;
  }
  const rows = (await db
    .prepare("SELECT row_id, value FROM custom_values WHERE db_key = ? AND col_id = ?")
    .all(dbKey, colId)) as { row_id: string; value: string }[];
  for (const r of rows) {
    try {
      out[r.row_id] = JSON.parse(r.value) as unknown;
    } catch {
      out[r.row_id] = r.value;
    }
  }
  return out;
}

/** Write values for one column. Only the named rows change. */
export async function writeColumnValues(
  db: ActusDb,
  dbKey: string,
  colId: string,
  values: Record<string, unknown>
): Promise<void> {
  const parsed = await parseDbKey(db, dbKey);
  if (!parsed) return;
  if (parsed.kind === "crm") {
    const rows = (await db.prepare("SELECT id, data FROM crm_records WHERE db = ?").all(parsed.db)) as {
      id: string;
      data: string;
    }[];
    const update = await db.prepare("UPDATE crm_records SET data = ? WHERE db = ? AND id = ?");
    for (const r of rows) {
      if (!(r.id in values)) continue;
      const rec = JSON.parse(r.data) as Record<string, unknown>;
      rec[colId] = values[r.id];
      await update.run(JSON.stringify(rec), parsed.db, r.id);
    }
    return;
  }
  if (/^c\d+$/.test(colId)) {
    const idx = Number(colId.slice(1));
    const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?").all(dbKey)) as {
      id: string;
      cells: string;
    }[];
    const update = await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?");
    for (const r of rows) {
      if (!(r.id in values)) continue;
      const cells = JSON.parse(r.cells) as unknown[];
      cells[idx + 1] = values[r.id] ?? "";
      await update.run(JSON.stringify(cells), dbKey, r.id);
    }
    return;
  }
  const upsert = await db.prepare(
    "INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(db_key, col_id, row_id) DO UPDATE SET value = excluded.value"
  );
  for (const [rowId, v] of Object.entries(values)) await upsert.run(dbKey, colId, rowId, JSON.stringify(v));
}

/** Deterministic reciprocal column id for a source column. */
export function reciprocalColIdFor(sourceDbKey: string, sourceColId: string): string {
  let h = 0;
  const s = sourceDbKey + ":" + sourceColId;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return "rel_back_" + h.toString(36);
}

/**
 * Make the two-way relation real: ensure the reciprocal column exists
 * on the target database, then recompute its values from the source
 * column. Stale backlinks (a target row still pointing at a source
 * row that no longer links to it) are cleared, because the
 * reciprocal column is derived from the source. Returns the
 * reciprocal column id and how many target rows changed.
 */
export async function syncReciprocalRelation(
  db: ActusDb,
  input: {
    sourceDbKey: string;
    sourceColId: string;
    sourceLabel: string;
    targetDbKey: string;
    reciprocalLabel: string;
  }
): Promise<{ reciprocalColId: string; changed: number }> {
  const reciprocalColId = reciprocalColIdFor(input.sourceDbKey, input.sourceColId);
  const label = input.reciprocalLabel.trim() || input.sourceLabel;
  const existing = await customCol(db, input.targetDbKey, reciprocalColId);
  const options = encodeRelationOptions(input.sourceDbKey, {
    limit: "many",
    twoWay: true,
    reciprocalLabel: input.sourceLabel,
    reciprocalColId: input.sourceColId,
    reciprocalOf: input.sourceDbKey + ":" + input.sourceColId,
  });
  if (existing) {
    await db
      .prepare("UPDATE custom_cols SET label = ?, type = 'relation', options = ?, target = ? WHERE db_key = ? AND col_id = ?")
      .run(label, JSON.stringify(options), input.sourceDbKey, input.targetDbKey, reciprocalColId);
  } else {
    const pos = (await db
      .prepare("SELECT COALESCE(MAX(position), -1) AS m FROM custom_cols WHERE db_key = ?")
      .get(input.targetDbKey)) as { m: number };
    await db
      .prepare(
        "INSERT INTO custom_cols (db_key, col_id, label, type, options, target, position) VALUES (?, ?, ?, 'relation', ?, ?, ?) " +
          "ON CONFLICT(db_key, col_id) DO NOTHING"
      )
      .run(input.targetDbKey, reciprocalColId, label, JSON.stringify(options), input.sourceDbKey, pos.m + 1);
  }
  const sourceValues = await readColumnValues(db, input.sourceDbKey, input.sourceColId);
  const planned = planReciprocalValues(input.sourceDbKey, input.targetDbKey, sourceValues);
  const current = await readColumnValues(db, input.targetDbKey, reciprocalColId);
  const writes: Record<string, unknown> = {};
  for (const [rowId, v] of Object.entries(planned)) {
    if (String(current[rowId] ?? "") !== v) writes[rowId] = v;
  }
  for (const [rowId, v] of Object.entries(current)) {
    if (v !== "" && v != null && !(rowId in planned)) writes[rowId] = "";
  }
  if (Object.keys(writes).length) await writeColumnValues(db, input.targetDbKey, reciprocalColId, writes);
  return { reciprocalColId, changed: Object.keys(writes).length };
}

/**
 * After a relation value is edited, converge the other side.
 * Editing the source column recomputes the reciprocal column;
 * editing the reciprocal column itself first mirrors its values
 * back into the source column, then recomputes, so either side can
 * be edited and both agree. Best-effort: callers wrap in try/catch
 * so a sync problem never fails the save that triggered it.
 */
export async function syncRelationAfterValueEdit(db: ActusDb, dbKey: string, colId: string): Promise<void> {
  const col = await customCol(db, dbKey, colId);
  if (!col || col.type !== "relation") return;
  let options: unknown = [];
  try { options = JSON.parse(col.options || "[]"); } catch { options = []; }
  const cfg = parseRelationConfig(options);
  const target = relationTargetOf(options, col.target);
  if (!cfg.twoWay || !target) return;
  if (cfg.reciprocalOf) {
    const cut = cfg.reciprocalOf.lastIndexOf(":");
    const sourceDbKey = cfg.reciprocalOf.slice(0, cut);
    const sourceColId = cfg.reciprocalOf.slice(cut + 1);
    const sourceCol = await customCol(db, sourceDbKey, sourceColId);
    if (!sourceCol) return;
    const reciprocalValues = await readColumnValues(db, dbKey, colId);
    const planned = planReciprocalValues(dbKey, sourceDbKey, reciprocalValues);
    const current = await readColumnValues(db, sourceDbKey, sourceColId);
    const writes: Record<string, unknown> = {};
    for (const [rowId, v] of Object.entries(planned)) if (String(current[rowId] ?? "") !== v) writes[rowId] = v;
    for (const [rowId, v] of Object.entries(current)) if (v !== "" && v != null && !(rowId in planned)) writes[rowId] = "";
    if (Object.keys(writes).length) await writeColumnValues(db, sourceDbKey, sourceColId, writes);
    await syncReciprocalRelation(db, {
      sourceDbKey,
      sourceColId,
      sourceLabel: sourceCol.label,
      targetDbKey: dbKey,
      reciprocalLabel: col.label,
    });
    return;
  }
  await syncReciprocalRelation(db, {
    sourceDbKey: dbKey,
    sourceColId: colId,
    sourceLabel: col.label,
    targetDbKey: target,
    reciprocalLabel: cfg.reciprocalLabel,
  });
}

/** Sync every two-way relation column on one database (record saves). */
export async function syncRelationsForDb(db: ActusDb, dbKey: string): Promise<void> {
  const cols = (await db
    .prepare("SELECT col_id FROM custom_cols WHERE db_key = ? AND type = 'relation'")
    .all(dbKey)) as { col_id: string }[];
  for (const c of cols) await syncRelationAfterValueEdit(db, dbKey, c.col_id);
}
