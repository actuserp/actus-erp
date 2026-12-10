// Relationship rendering (V3). Relation fields are custom columns of
// type "relation" (see seed-data/custom-columns.json); their values are
// markers like "@sb:hr:job-postings:jp1" (one) or comma-separated (many).
// This module resolves those markers to linked items with public URLs,
// so the public renderer can show e.g. a Project's related Jobs as
// navigable links. It also powers /api/website/relations.
//
// Interfaces for builder B's public renderer:
//   resolveRelations(dbKey, rowId) -> RelatedField[]
//   resolveRelationValue(value)    -> RelatedItem[]

import { getDb } from "@/lib/db";
import { publicUrlFor } from "./urls";
import type { ActusDb } from "../db";


export type RelatedItem = {
  /** Target seeded database key, e.g. "hr:job-postings". */
  dbKey: string;
  id: string;
  title: string;
  /** Public URL, or null when the type has no URL pattern yet. */
  url: string | null;
};

export type RelatedField = {
  columnId: string;
  label: string;
  targetDbKey: string;
  items: RelatedItem[];
};

export type RelationRef = { dbKey: string; id: string };

/** Parse one "@sb:<module>:<key>:<id>" marker, or null. */
export function parseRelationRef(value: string): RelationRef | null {
  const trimmed = value.trim();
  if (!trimmed.startsWith("@sb:")) return null;
  const parts = trimmed.slice(4).split(":");
  if (parts.length < 3) return null;
  const module = parts[0];
  const key = parts[1];
  const id = parts.slice(2).join(":");
  if (!module || !key || !id) return null;
  return { dbKey: `${module}:${key}`, id };
}

/** Parse a relation cell value (one marker or comma-separated many). */
export function parseRelationRefs(value: string): RelationRef[] {
  if (!value) return [];
  return value
    .split(",")
    .map((part) => parseRelationRef(part))
    .filter((r): r is RelationRef => r !== null);
}

async function findRow(db: ActusDb, dbKey: string, id: string): Promise<unknown[] | null> {
  try {
    const row = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get(dbKey, id) as { cells: string } | undefined;
    if (row) return JSON.parse(row.cells) as unknown[];
  } catch {
    return null;
  }
  return null;
}

/** Resolve relation markers to linked items with titles and public URLs. */
export async function resolveRelationValue(value: string, db?: ActusDb): Promise<RelatedItem[]> {
  const conn = db ?? getDb();
  const out: RelatedItem[] = [];
  for (const ref of parseRelationRefs(value)) {
    const row = await findRow(conn, ref.dbKey, ref.id);
    if (!row) continue;
    out.push({
      dbKey: ref.dbKey,
      id: ref.id,
      title: typeof row[1] === "string" ? row[1] : ref.id,
      url: publicUrlFor(ref.dbKey, row),
    });
  }
  return out;
}

/**
 * Resolve every relation custom column on one row. Returns one entry per
 * relation column that has at least one linked item. A row with no
 * relation columns (or no links) returns [].
 */
export async function resolveRelations(dbKey: string, rowId: string, db?: ActusDb): Promise<RelatedField[]> {
  const conn = db ?? getDb();
  const cols = await conn.prepare("SELECT col_id, label, target FROM custom_cols WHERE db_key = ? AND type = 'relation' ORDER BY position ASC").all(dbKey) as {
    col_id: string;
    label: string;
    target: string | null;
  }[];
  const out: RelatedField[] = [];
  for (const col of cols) {
    const valRow = await conn.prepare("SELECT value FROM custom_values WHERE db_key = ? AND col_id = ? AND row_id = ?").get(dbKey, col.col_id, rowId) as {
      value: string | null;
    } | undefined;
    if (!valRow?.value) continue;
    let raw = "";
    try {
      raw = JSON.parse(valRow.value) as string;
    } catch {
      raw = valRow.value;
    }
    if (typeof raw !== "string") continue;
    const items = await resolveRelationValue(raw, conn);
    if (!items.length) continue;
    out.push({ columnId: col.col_id, label: col.label, targetDbKey: col.target ?? "", items });
  }
  return out;
}
