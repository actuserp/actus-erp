// Read-only MCP tools for Actus: list/get/search records and run saved
// searches over the local SQLite database. Everything here only reads.
// There is deliberately no create/update/delete tool, and no tool in this
// file writes to the database: running a saved search does NOT stamp its
// Last run date, unlike the REST route, because that would be a write.

import fs from "node:fs";
import path from "node:path";
import { CRM_COLS, readSeedJson, seedDataDir } from "./seed";
import { displayValue, getDbRows, loadSavedSearches, runSavedSearch, type DbCol } from "./saved-search";
import type { ActusDb } from "./db";
import { canViewColumn, listColumnAccess, type Caller, type ColumnAccessRule } from "./column-access";
import { locationGrantsByEntity, normalizeEntityTag } from "./company-access";
import { listLocationGrants } from "./accounting-reports";
import { SECRET_DB_KEYS, redactSecretText } from "./integration-secrets";

/** Who a read runs for: one business, plus field permissions when a user is known. */
export type ReadScope = {
  entity?: string | null;
  caller?: Caller;
};


export type McpDbInfo = {
  key: string;
  module: string;
  label: string;
  kind: "crm" | "seed";
  rowCount: number;
};

export type McpRow = {
  id: string;
  values: Record<string, string>;
};

type Subpage = { label: string; icon: string; desc: string; db?: string; key?: string };

function readJsonFile<T>(name: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(path.join(seedDataDir(), name), "utf8")) as T;
  } catch {
    return fallback;
  }
}

async function displayRow(db: ActusDb, cols: DbCol[], values: Record<string, unknown>): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const c of cols) out[c.id] = redactSecretText(await displayValue(db, values[c.id]));
  return out;
}

function rowInScope(dbKey: string, cols: DbCol[], row: { id: string; values: Record<string, unknown> }, scope?: ReadScope): boolean {
  if (!scope?.entity) return true;
  if (dbKey === "users:entities") {
    const tagCol = cols.find((c) => c.label === "Entity");
    return tagCol ? String(row.values[tagCol.id] ?? "") === scope.entity : false;
  }
  if (dbKey === "users:entity-access") return false;
  const entityCol = cols.find((c) => c.label === "Entity" || c.id === "entity");
  if (!entityCol) return true;
  return normalizeEntityTag(row.values[entityCol.id]) === scope.entity;
}

async function scopedRows(
  db: ActusDb,
  dbKey: string,
  data: { cols: DbCol[]; rows: { id: string; values: Record<string, unknown> }[] },
  scope?: ReadScope
): Promise<{ cols: DbCol[]; rows: { id: string; values: Record<string, unknown> }[] }> {
  let rows = data.rows.filter((r) => rowInScope(dbKey, data.cols, r, scope));
  if (scope?.entity && dbKey === "accounting:journal-lines") {
    const entries = await getDbRows(db, "accounting:journal-entries");
    if (entries) {
      const visible = new Set(
        entries.rows.filter((r) => rowInScope("accounting:journal-entries", entries.cols, r, scope)).map((r) => r.id)
      );
      const entryCol = data.cols.find((c) => c.label === "Entry");
      if (entryCol) rows = rows.filter((r) => visible.has(String(r.values[entryCol.id] ?? "")));
    }
  }
  if (scope?.entity && dbKey === "users:audit-trail") {
    rows = rows.filter((r) => {
      const tags = Object.values(r.values).join(" ").match(/Entity \d+/g) || [];
      return tags.every((t) => t === scope.entity);
    });
  }
  // Field permissions: blank values in columns this caller may not see.
  if (scope?.caller && scope.caller.role !== "Admin") {
    const rules = (await listColumnAccess(db))[dbKey] || {};
    const caller = scope.caller;
    const hidden = Object.keys(rules).filter((colId) => !canViewColumn(rules[colId], caller));
    if (hidden.length) {
      rows = rows.map((r) => {
        const values = { ...r.values };
        for (const colId of hidden) if (colId !== "c0" && colId !== "name") values[colId] = "";
        return { ...r, values };
      });
    }
  }
  return { cols: data.cols, rows };
}

// ---------------------------------------------------------------------------
// Batched catalog (audit F37). One request reads the catalog once:
// seed database definitions, custom columns, and user database labels
// in three statements total, however many databases the install has.
// Counts and search then work from that catalog instead of loading
// every database row by row. Before this, listing the catalog for a
// scoped caller loaded every row of every database, and one chat
// question repeated that scan for the catalog plus once per keyword.
// ---------------------------------------------------------------------------

export type CatalogEntry = {
  key: string;
  module: string;
  label: string;
  kind: "crm" | "seed";
  cols: DbCol[];
  /** Base columns stored in the row cells; custom columns follow. */
  baseCount: number;
};
export type Catalog = { entries: CatalogEntry[]; byKey: Map<string, CatalogEntry> };

function seedColType(raw: string | undefined, index: number): string {
  if (index === 0) return "title";
  switch (raw) {
    case "chip": return "status";
    case "money": return "money";
    case "number": return "number";
    case "date": return "date";
    case "file": return "file";
    case "place": return "place";
    case "checkbox": return "checkbox";
    default: return "text";
  }
}

export async function loadCatalog(db: ActusDb): Promise<Catalog> {
  const crmMeta = readJsonFile<Record<string, { label?: string }>>("crm.json", {});
  let subpages: Record<string, Subpage[]> = {};
  try {
    subpages = readSeedJson<Record<string, Subpage[]>>("subpages.json");
  } catch {
    subpages = {};
  }
  const [seedDbRows, customRows, userRows] = await Promise.all([
    db.prepare("SELECT key, module, sub_key, cols FROM seed_dbs ORDER BY key ASC").all() as Promise<
      { key: string; module: string; sub_key: string; cols: string }[]
    >,
    db.prepare("SELECT db_key, col_id, label, type FROM custom_cols ORDER BY db_key ASC, position ASC").all() as Promise<
      { db_key: string; col_id: string; label: string; type: string }[]
    >,
    (async () => {
      try {
        return (await db.prepare("SELECT module, sub_key, label FROM user_dbs").all()) as {
          module: string; sub_key: string; label: string;
        }[];
      } catch {
        return [];
      }
    })(),
  ]);
  const customsByKey = new Map<string, { col_id: string; label: string; type: string }[]>();
  for (const c of customRows) {
    const list = customsByKey.get(c.db_key) ?? [];
    list.push(c);
    customsByKey.set(c.db_key, list);
  }
  const withCustoms = (key: string, base: DbCol[]): DbCol[] => {
    const baseIds = new Set(base.map((c) => c.id));
    const customs = (customsByKey.get(key) ?? [])
      .filter((c) => !baseIds.has(c.col_id))
      .map((c) => ({ id: c.col_id, label: c.label ?? c.col_id, type: c.type, custom: true }));
    return base.concat(customs);
  };
  const entries: CatalogEntry[] = [];
  for (const name of ["deals", "contacts", "companies"]) {
    const base = CRM_COLS[name].map((c) => ({ id: c.id, label: c.label, type: c.type }));
    entries.push({
      key: "crm:" + name,
      module: "crm",
      label: crmMeta[name]?.label ?? name,
      kind: "crm",
      cols: withCustoms("crm:" + name, base),
      baseCount: base.length,
    });
  }
  const userLabels = new Map<string, string>();
  for (const r of userRows) userLabels.set(r.module + ":" + r.sub_key, r.label);
  for (const s of seedDbRows) {
    if (SECRET_DB_KEYS.has(s.key)) continue;
    const rawCols = JSON.parse(s.cols) as [string, string?][];
    const base = rawCols.map((c, i) => ({ id: "c" + i, label: c[0], type: seedColType(c[1], i) }));
    entries.push({
      key: s.key,
      module: s.module,
      label:
        userLabels.get(s.module + ":" + s.sub_key) ??
        (subpages[s.module] ?? []).find((p) => p.key === s.sub_key)?.label ??
        s.sub_key,
      kind: "seed",
      cols: withCustoms(s.key, base),
      baseCount: base.length,
    });
  }
  return { entries, byKey: new Map(entries.map((e) => [e.key, e])) };
}

/** Cell index (id cell plus base index) of a base column, or -1. */
function baseCellIndex(entry: CatalogEntry, col: DbCol | undefined): number {
  if (!col || col.custom) return -1;
  const idx = entry.cols.indexOf(col);
  return idx >= 0 && idx < entry.baseCount ? idx + 1 : -1;
}

function entityColumn(entry: CatalogEntry): DbCol | undefined {
  return entry.cols.find((c) => c.label === "Entity" || c.id === "entity");
}

/**
 * Scoped row counts for the whole catalog in a handful of statements:
 * one grouped count for CRM, one for seed rows with the entity cell
 * picked per database by a CASE over the catalog, and small exact
 * reads for the two tables whose scope is not an entity cell
 * (journal lines belong to their entry, audit rows name their
 * business in the change text). Totals match the row-by-row scope
 * rules in rowInScope and scopedRows exactly.
 *
 * Cell indexes are cast (?::int) at every jsonb array access: an
 * untyped parameter resolves to the text-key overload of ->>, the
 * lookup misses, and the COALESCE fallback classifies every row
 * as Entity 1, leaking other businesses' journal lines into an
 * Entity 1 scoped search (Codex PR #41).
 */
async function catalogCounts(
  db: ActusDb,
  catalog: Catalog,
  scope?: ReadScope
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const e of catalog.entries) counts.set(e.key, 0);
  const entity = scope?.entity ?? null;

  const crmRows = (await db
    .prepare(
      entity
        ? "SELECT db, COUNT(*) AS c FROM crm_records " +
            "WHERE COALESCE(NULLIF(TRIM(data::jsonb ->> 'entity'), ''), 'Entity 1') = ? GROUP BY db"
        : "SELECT db, COUNT(*) AS c FROM crm_records GROUP BY db"
    )
    .all(...(entity ? [entity] : []))) as { db: string; c: number }[];
  for (const r of crmRows) {
    if (counts.has("crm:" + r.db)) counts.set("crm:" + r.db, Number(r.c));
  }

  const seedEntries = catalog.entries.filter((e) => e.kind === "seed");
  if (!entity) {
    const rows = (await db
      .prepare("SELECT db_key, COUNT(*) AS c FROM seed_rows GROUP BY db_key")
      .all()) as { db_key: string; c: number }[];
    for (const r of rows) if (counts.has(r.db_key)) counts.set(r.db_key, Number(r.c));
    return counts;
  }

  // Normal seed tables: no entity column counts every row, an entity
  // column counts rows whose normalized tag is this business, and
  // users:entities counts only its own tag row. users:entity-access
  // never counts for a scoped caller.
  const params: (string | number)[] = [];
  const cases: string[] = [];
  for (const e of seedEntries) {
    if (e.key === "users:entity-access" || e.key === "accounting:journal-lines" || e.key === "users:audit-trail") continue;
    const cell = baseCellIndex(e, entityColumn(e));
    if (cell < 0) {
      cases.push("WHEN db_key = ? THEN TRUE");
      params.push(e.key);
    } else if (e.key === "users:entities") {
      cases.push("WHEN db_key = ? THEN cells::jsonb ->> (?::int) = ?");
      params.push(e.key, cell, entity);
    } else {
      cases.push(
        "WHEN db_key = ? THEN COALESCE(NULLIF(TRIM(cells::jsonb ->> (?::int)), ''), 'Entity 1') = ?"
      );
      params.push(e.key, cell, entity);
    }
  }
  if (cases.length) {
    const rows = (await db
      .prepare(
        "SELECT db_key, COUNT(*) AS c FROM seed_rows WHERE CASE " +
          cases.join(" ") +
          " ELSE FALSE END GROUP BY db_key"
      )
      .all(...params)) as { db_key: string; c: number }[];
    for (const r of rows) if (counts.has(r.db_key)) counts.set(r.db_key, Number(r.c));
  }

  // Journal lines: visible when their entry is in scope.
  const lines = catalog.byKey.get("accounting:journal-lines");
  const entriesDb = catalog.byKey.get("accounting:journal-entries");
  if (lines && entriesDb) {
    const entryCell = baseCellIndex(lines, lines.cols.find((c) => c.label === "Entry"));
    const entityCell = baseCellIndex(entriesDb, entityColumn(entriesDb));
    if (entryCell >= 0 && entityCell >= 0) {
      const rows = (await db
        .prepare(
          "SELECT COUNT(*) AS c FROM seed_rows l WHERE l.db_key = 'accounting:journal-lines' " +
            "AND l.cells::jsonb ->> (?::int) IN (" +
            "SELECT id FROM seed_rows WHERE db_key = 'accounting:journal-entries' " +
            "AND COALESCE(NULLIF(TRIM(cells::jsonb ->> (?::int)), ''), 'Entity 1') = ?)"
        )
        .get(entryCell, entityCell, entity)) as { c: number };
      counts.set(lines.key, Number(rows.c));
    }
  }
  // Audit trail: a row is in scope when every business tag in its
  // text is this business. Read that one table's cells and apply the
  // exact rule.
  if (catalog.byKey.has("users:audit-trail")) {
    const rows = (await db
      .prepare(
        "SELECT r.cells, COALESCE(string_agg(cv.value, ' '), '') AS custom_text " +
          "FROM seed_rows r LEFT JOIN custom_values cv " +
          "ON cv.db_key = r.db_key AND cv.row_id = r.id " +
          "WHERE r.db_key = 'users:audit-trail' GROUP BY r.id, r.cells"
      )
      .all()) as { cells: string; custom_text: string }[];
    let n = 0;
    for (const r of rows) {
      const cells = (JSON.parse(r.cells) as unknown[]).slice(1);
      const tags =
        (cells.map((c) => String(c ?? "")).join(" ") + " " + r.custom_text).match(/Entity \d+/g) || [];
      if (tags.every((t) => t === entity)) n++;
    }
    counts.set("users:audit-trail", n);
  }
  return counts;
}

export async function listDatabases(
  db: ActusDb,
  scope?: ReadScope,
  catalog?: Catalog
): Promise<McpDbInfo[]> {
  const cat = catalog ?? (await loadCatalog(db));
  const counts = await catalogCounts(db, cat, scope);
  return cat.entries.map((e) => ({
    key: e.key,
    module: e.module,
    label: e.label,
    kind: e.kind,
    rowCount: counts.get(e.key) ?? 0,
  }));
}

export async function getRecord(db: ActusDb, dbKey: string, id: string, scope?: ReadScope): Promise<{ dbKey: string; id: string; columns: DbCol[]; values: Record<string, string> }> {
  if (SECRET_DB_KEYS.has(dbKey)) throw new Error("unknown database: " + dbKey);
  const raw = await getDbRows(db, dbKey);
  if (!raw) throw new Error("unknown database: " + dbKey);
  const data = await scopedRows(db, dbKey, raw, scope);
  const row = data.rows.find((r) => r.id === id);
  if (!row) throw new Error("no record " + id + " in " + dbKey);
  return { dbKey, id: row.id, columns: data.cols, values: await displayRow(db, data.cols, row.values) };
}

export async function listRecords(
  db: ActusDb,
  dbKey: string,
  limit: number,
  offset: number,
  scope?: ReadScope
): Promise<{ dbKey: string; columns: DbCol[]; rows: McpRow[]; total: number; limit: number; offset: number }> {
  if (SECRET_DB_KEYS.has(dbKey)) throw new Error("unknown database: " + dbKey);
  const raw = await getDbRows(db, dbKey);
  if (!raw) throw new Error("unknown database: " + dbKey);
  const data = await scopedRows(db, dbKey, raw, scope);
  const total = data.rows.length;
  const page = data.rows.slice(offset, offset + limit);
  return {
    dbKey,
    columns: data.cols,
    rows: await Promise.all(page.map((r) => displayRow(db, data.cols, r.values).then((values) => ({ id: r.id, values })))),
    total,
    limit,
    offset,
  };
}

function likePattern(needle: string): string {
  return "%" + needle.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
}

type CandidateRow = {
  entry: CatalogEntry;
  id: string;
  position: number;
  values: Record<string, unknown>;
};

/**
 * Search every database for one term (audit F37).
 *
 * The catalog and the caller's column permissions load once. SQL
 * prefilters candidate rows by raw text, by custom-column values,
 * and by relation markers pointing at records whose display name
 * matches, so relation-name matches are not lost. Scope and field
 * permissions are applied to candidates before any matching or
 * ranking: a value the caller may not see can never produce a match,
 * and matches come back in catalog order, then row position, capped
 * at 50, exactly as the old full scan returned them. Only candidate
 * rows are read; page bodies in unopened databases never load.
 */
export async function searchRecords(
  db: ActusDb,
  query: string,
  dbKey?: string,
  scope?: ReadScope,
  catalog?: Catalog
): Promise<{ query: string; matches: { dbKey: string; id: string; matchedColumns: string[]; values: Record<string, string> }[] }> {
  const needle = query.toLowerCase();
  const pattern = likePattern(query);
  const cat = catalog ?? (await loadCatalog(db));
  const entries = (dbKey ? cat.entries.filter((e) => e.key === dbKey) : cat.entries).filter(
    (e) => !SECRET_DB_KEYS.has(e.key)
  );
  if (dbKey && entries.length === 0) throw new Error("unknown database: " + dbKey);
  const entryOrder = new Map(cat.entries.map((e, i) => [e.key, i]));

  // Column permissions once for the whole search, not once per
  // database. Hidden columns are blanked before matching.
  let access: Record<string, Record<string, ColumnAccessRule>> = {};
  if (scope?.caller && scope.caller.role !== "Admin") {
    access = await listColumnAccess(db);
  }
  const hiddenFor = (key: string): Set<string> => {
    if (!scope?.caller || scope.caller.role === "Admin") return new Set();
    const caller = scope.caller;
    const rules = access[key] || {};
    return new Set(
      Object.keys(rules).filter(
        (colId) => colId !== "c0" && colId !== "name" && !canViewColumn(rules[colId], caller)
      )
    );
  };

  // Relation targets whose display name matches: rows pointing at
  // them match on the resolved name, so their markers join the
  // candidate prefilter.
  const [crmTargets, seedTargets] = await Promise.all([
    db.prepare(
      "SELECT db, id, data::jsonb ->> 'name' AS name FROM crm_records WHERE data::jsonb ->> 'name' ILIKE ?"
    ).all(pattern) as Promise<{ db: string; id: string; name: string }[]>,
    db.prepare(
      "SELECT db_key, id, cells::jsonb ->> 1 AS name FROM seed_rows WHERE cells::jsonb ->> 1 ILIKE ?"
    ).all(pattern) as Promise<{ db_key: string; id: string; name: string }[]>,
  ]);
  const displayNames = new Map<string, string>();
  const markers: string[] = [];
  const crmMarker = { companies: "@co:", contacts: "@ct:", deals: "@dl:" } as Record<string, string>;
  for (const t of crmTargets) {
    const marker = (crmMarker[t.db] ?? "") + t.id;
    if (crmMarker[t.db]) {
      markers.push(marker);
      displayNames.set(marker, t.name ?? marker);
    }
  }
  for (const t of seedTargets) {
    const marker = "@sb:" + t.db_key + ":" + t.id;
    markers.push(marker);
    displayNames.set(marker, t.name ?? marker);
  }
  const markerClause = markers.length
    ? " OR " + markers.map(() => "cells LIKE ?").join(" OR ")
    : "";
  const markerParams = markers.map((m) => "%" + m.replace(/[\\%_]/g, (c) => "\\" + c) + "%");
  // A custom relation column keeps its marker in custom_values,
  // not in the row cells, so the marker prefilter checks there
  // too or those rows never become candidates (Codex PR #41).
  const customMarkerClause = markers.length
    ? " OR EXISTS (SELECT 1 FROM custom_values cvm WHERE cvm.db_key = seed_rows.db_key " +
      "AND cvm.row_id = seed_rows.id AND (" +
      markers.map(() => "cvm.value LIKE ?").join(" OR ") +
      "))"
    : "";
  const crmMarkerClause = markers.length
    ? " OR " + markers.map(() => "data LIKE ?").join(" OR ")
    : "";

  const seedKeys = entries.filter((e) => e.kind === "seed").map((e) => e.key);
  const crmKeys = entries.filter((e) => e.kind === "crm");
  const candidates: CandidateRow[] = [];

  if (seedKeys.length) {
    const keyPlaceholders = seedKeys.map(() => "?").join(", ");
    const rows = (await db
      .prepare(
        "SELECT db_key, id, cells, position FROM seed_rows WHERE db_key IN (" +
          keyPlaceholders +
          ") AND (cells ILIKE ?" +
          markerClause +
          customMarkerClause +
          " OR EXISTS (SELECT 1 FROM custom_values cv WHERE cv.db_key = seed_rows.db_key " +
          "AND cv.row_id = seed_rows.id AND cv.value ILIKE ?)) " +
          "ORDER BY db_key ASC, position ASC"
      )
      .all(...seedKeys, pattern, ...markerParams, ...markerParams, pattern)) as {
      db_key: string; id: string; cells: string; position: number;
    }[];
    // Custom-column values for the candidate rows only.
    const customByRow = new Map<string, Map<string, unknown>>();
    if (rows.length) {
      const valueRows = (await db
        .prepare(
          "SELECT db_key, col_id, row_id, value FROM custom_values WHERE db_key IN (" +
            keyPlaceholders +
            ") AND row_id IN (SELECT id FROM seed_rows WHERE db_key IN (" +
            keyPlaceholders +
            ") AND (cells ILIKE ?" +
            markerClause +
            customMarkerClause +
            " OR EXISTS (SELECT 1 FROM custom_values cv2 WHERE cv2.db_key = seed_rows.db_key " +
            "AND cv2.row_id = seed_rows.id AND cv2.value ILIKE ?)))"
        )
        .all(...seedKeys, ...seedKeys, pattern, ...markerParams, ...markerParams, pattern)) as {
        db_key: string; col_id: string; row_id: string; value: string | null;
      }[];
      for (const v of valueRows) {
        let val: unknown = v.value;
        if (v.value != null) {
          try { val = JSON.parse(v.value); } catch { val = v.value; }
        }
        const mapKey = v.db_key + "\0" + v.row_id;
        const byCol = customByRow.get(mapKey) ?? new Map<string, unknown>();
        byCol.set(v.col_id, val ?? "");
        customByRow.set(mapKey, byCol);
      }
    }
    for (const r of rows) {
      const entry = cat.byKey.get(r.db_key);
      if (!entry) continue;
      const cells = JSON.parse(r.cells) as unknown[];
      const customs = customByRow.get(r.db_key + "\0" + r.id);
      const values: Record<string, unknown> = {};
      let baseIdx = 0;
      for (const c of entry.cols) {
        if (c.custom) values[c.id] = customs?.get(c.id) ?? "";
        else values[c.id] = cells[baseIdx++ + 1] ?? "";
      }
      candidates.push({ entry, id: r.id, position: Number(r.position), values });
    }
  }

  if (crmKeys.length) {
    const names = crmKeys.map((e) => e.key.slice(4));
    const owners = (() => {
      try {
        return JSON.parse(
          fs.readFileSync(path.join(seedDataDir(), "owners.json"), "utf8")
        ) as { name: string }[];
      } catch {
        return [{ name: "Ron Burgundy" }];
      }
    })();
    // The CRM owner is stored as a numeric index into owners.json,
    // so the raw-text prefilter can never see an owner name. Rows
    // whose owner index names a match join the candidates, and the
    // resolved name below does the actual matching (Codex PR #41).
    // A missing or non-numeric owner displays as owners[0], so
    // index 0 also matches those rows.
    const ownerIdx = owners
      .map((o, i) => (String(o.name ?? "").toLowerCase().includes(needle) ? i : -1))
      .filter((i) => i >= 0);
    const ownerClause = ownerIdx.length
      ? " OR data::jsonb ->> 'owner' IN (" +
        ownerIdx.map(() => "?").join(", ") +
        ")" +
        (ownerIdx.includes(0)
          ? " OR data::jsonb -> 'owner' IS NULL OR jsonb_typeof(data::jsonb -> 'owner') <> 'number'"
          : "")
      : "";
    const rows = (await db
      .prepare(
        "SELECT db, id, data, position FROM crm_records WHERE db IN (" +
          names.map(() => "?").join(", ") +
          ") AND (data ILIKE ?" +
          crmMarkerClause +
          ownerClause +
          ") ORDER BY db ASC, position ASC"
      )
      .all(...names, pattern, ...markerParams, ...ownerIdx.map(String))) as {
      db: string; id: string; data: string; position: number;
    }[];
    for (const r of rows) {
      const entry = cat.byKey.get("crm:" + r.db);
      if (!entry) continue;
      const rec = JSON.parse(r.data) as Record<string, unknown>;
      const values: Record<string, unknown> = {};
      for (const c of entry.cols) {
        if (c.id === "owner") {
          const o = owners[typeof rec.owner === "number" ? rec.owner : 0];
          values[c.id] = o ? o.name : "";
        } else values[c.id] = rec[c.id] ?? "";
      }
      candidates.push({ entry, id: String(rec.id ?? r.id), position: Number(r.position), values });
    }
  }

  // Journal lines scope by their entry, as in scopedRows.
  let visibleEntries: Set<string> | null = null;
  if (scope?.entity && candidates.some((c) => c.entry.key === "accounting:journal-lines")) {
    const entriesDb = cat.byKey.get("accounting:journal-entries");
    const entityCell = entriesDb ? baseCellIndex(entriesDb, entityColumn(entriesDb)) : -1;
    if (entriesDb && entityCell >= 0) {
      const rows = (await db
        .prepare(
          "SELECT id FROM seed_rows WHERE db_key = 'accounting:journal-entries' " +
            "AND COALESCE(NULLIF(TRIM(cells::jsonb ->> (?::int)), ''), 'Entity 1') = ?"
        )
        .all(entityCell, scope.entity)) as { id: string }[];
      visibleEntries = new Set(rows.map((r) => r.id));
    }
  }

  // Scope and permissions before matching or ranking.
  const inScope = candidates.filter((c) => {
    if (!rowInScope(c.entry.key, c.entry.cols, { id: c.id, values: c.values }, scope)) return false;
    if (scope?.entity && c.entry.key === "accounting:journal-lines" && visibleEntries) {
      const entryCol = c.entry.cols.find((col) => col.label === "Entry");
      if (entryCol && !visibleEntries.has(String(c.values[entryCol.id] ?? ""))) return false;
    }
    if (scope?.entity && c.entry.key === "users:audit-trail") {
      const tags = Object.values(c.values).join(" ").match(/Entity \d+/g) || [];
      if (!tags.every((t) => t === scope.entity)) return false;
    }
    return true;
  });
  for (const c of inScope) {
    const hidden = hiddenFor(c.entry.key);
    for (const colId of hidden) c.values[colId] = "";
  }
  inScope.sort(
    (a, b) =>
      (entryOrder.get(a.entry.key) ?? 0) - (entryOrder.get(b.entry.key) ?? 0) ||
      a.position - b.position
  );

  // Resolve relation display names for candidate values in two
  // batched reads, only for markers not already resolved above.
  const wanted = new Set<string>();
  for (const c of inScope) {
    for (const v of Object.values(c.values)) {
      const s = String(v ?? "");
      if (s.startsWith("@") && !displayNames.has(s)) wanted.add(s);
    }
  }
  if (wanted.size) {
    const crmWanted = [...wanted].filter((m) => /^@(co|ct|dl):/.test(m));
    const seedWanted = [...wanted].filter((m) => m.startsWith("@sb:"));
    if (crmWanted.length) {
      const ids = crmWanted.map((m) => m.split(":")[1]);
      const rows = (await db
        .prepare(
          "SELECT db, id, data::jsonb ->> 'name' AS name FROM crm_records WHERE id IN (" +
            ids.map(() => "?").join(", ") +
            ")"
        )
        .all(...ids)) as { db: string; id: string; name: string }[];
      for (const r of rows) {
        const marker = (crmMarker[r.db] ?? "") + r.id;
        if (crmMarker[r.db]) displayNames.set(marker, r.name ?? marker);
      }
    }
    if (seedWanted.length) {
      const pairs = seedWanted
        .map((m) => m.split(":"))
        .filter((parts) => parts.length === 4)
        .map((parts) => ({ key: parts[1] + ":" + parts[2], id: parts[3] }));
      if (pairs.length) {
        const rows = (await db
          .prepare(
            "SELECT db_key, id, cells::jsonb ->> 1 AS name FROM seed_rows WHERE (db_key, id) IN (" +
              pairs.map(() => "(?, ?)").join(", ") +
              ")"
          )
          .all(...pairs.flatMap((p) => [p.key, p.id]))) as {
          db_key: string; id: string; name: string;
        }[];
        for (const r of rows) {
          displayNames.set("@sb:" + r.db_key + ":" + r.id, r.name ?? "");
        }
      }
    }
  }
  const display = (raw: unknown): string => {
    if (raw == null) return "";
    const s = String(raw);
    if (!s.startsWith("@")) return s;
    return displayNames.get(s) ?? s;
  };

  const matches: { dbKey: string; id: string; matchedColumns: string[]; values: Record<string, string> }[] = [];
  for (const c of inScope) {
    const values: Record<string, string> = {};
    for (const col of c.entry.cols) {
      values[col.id] = redactSecretText(display(c.values[col.id]));
    }
    const matchedColumns = c.entry.cols
      .filter((col) => (values[col.id] ?? "").toLowerCase().includes(needle))
      .map((col) => col.id);
    if (matchedColumns.length > 0) {
      matches.push({ dbKey: c.entry.key, id: c.id, matchedColumns, values });
      if (matches.length >= 50) break;
    }
  }
  return { query, matches };
}

export async function runSavedSearchById(db: ActusDb, idOrName: string, scope?: ReadScope): Promise<Record<string, unknown>> {
  const searches = await loadSavedSearches(db);
  const visible = scope?.entity
    ? searches.filter((s) => !s.entity || s.entity === scope.entity)
    : searches;
  const search =
    visible.find((s) => s.id === idOrName) ??
    visible.find((s) => s.name.toLowerCase() === idOrName.toLowerCase());
  if (!search) throw new Error("unknown saved search: " + idOrName);
  let hidden: string[] = [];
  if (scope?.caller && scope.caller.role !== "Admin") {
    const caller = scope.caller;
    const rules = (await listColumnAccess(db))[search.def.dbKey] || {};
    hidden = Object.keys(rules).filter((colId) => !canViewColumn(rules[colId], caller));
  }
  if (SECRET_DB_KEYS.has(search.def.dbKey)) throw new Error("unknown saved search: " + idOrName);
  const caller = scope?.caller;
  const locationGrants = caller && caller.role !== "Admin" && caller.role !== "Owner"
    ? locationGrantsByEntity(caller.role, await listLocationGrants(db, [caller.name, caller.email || "", caller.userId || ""]))
    : null;
  const result = await runSavedSearch(db, search.def, undefined, hidden, scope?.entity ?? null, locationGrants);
  if (!result) throw new Error("saved search points at an unknown database: " + search.def.dbKey);
  // Read-only: unlike the REST run-report route, this does NOT stamp the
  // search's Last run date. Reading must not write.
  return {
    id: search.id,
    name: search.name,
    kind: search.kind,
    dbKey: result.dbKey,
    total: result.total,
    moneyTotals: result.moneyTotals,
    groups: result.groups,
    columns: result.cols,
    rows: await Promise.all(result.rows.map((r) => displayRow(db, result.cols, r.values).then((values) => ({ id: r.id, values })))),
  };
}
