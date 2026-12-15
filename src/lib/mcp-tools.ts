// Read-only MCP tools for Actus: list/get/search records and run saved
// searches over the local SQLite database. Everything here only reads.
// There is deliberately no create/update/delete tool, and no tool in this
// file writes to the database: running a saved search does NOT stamp its
// Last run date, unlike the REST route, because that would be a write.

import fs from "node:fs";
import path from "node:path";
import { readSeedJson, seedDataDir } from "./seed";
import { displayValue, getDbRows, loadSavedSearches, runSavedSearch, type DbCol } from "./saved-search";
import type { ActusDb } from "./db";
import { canViewColumn, listColumnAccess, type Caller } from "./column-access";
import { normalizeEntityTag } from "./company-access";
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

export async function listDatabases(db: ActusDb, scope?: ReadScope): Promise<McpDbInfo[]> {
  const out: McpDbInfo[] = [];
  const crmMeta = readJsonFile<Record<string, { label?: string }>>("crm.json", {});
  for (const name of ["deals", "contacts", "companies"]) {
    let count = await db.prepare("SELECT COUNT(*) AS c FROM crm_records WHERE db = ?").get(name) as { c: number };
    if (scope?.entity) {
      const data = await getDbRows(db, "crm:" + name);
      if (data) count = { c: (await scopedRows(db, "crm:" + name, data, scope)).rows.length };
    }
    out.push({
      key: "crm:" + name,
      module: "crm",
      label: crmMeta[name]?.label ?? name,
      kind: "crm",
      rowCount: count.c,
    });
  }
  // Overlay read: a private install's subpages add the bpic/mbp rail sections.
  let subpages: Record<string, Subpage[]> = {};
  try {
    subpages = readSeedJson<Record<string, Subpage[]>>("subpages.json");
  } catch {
    subpages = {};
  }
  const userLabels = new Map<string, string>();
  try {
    const rows = await db.prepare("SELECT module, sub_key, label FROM user_dbs").all() as {
      module: string;
      sub_key: string;
      label: string;
    }[];
    for (const r of rows) userLabels.set(r.module + ":" + r.sub_key, r.label);
  } catch {
    // Databases created before the user_dbs table existed: none.
  }
  const seedRows = await db.prepare("SELECT key, module, sub_key FROM seed_dbs ORDER BY key ASC").all() as {
    key: string;
    module: string;
    sub_key: string;
  }[];
  for (const s of seedRows) {
    // Secret settings never reach AI or MCP reads (audit Batch 1).
    if (SECRET_DB_KEYS.has(s.key)) continue;
    let count = await db.prepare("SELECT COUNT(*) AS c FROM seed_rows WHERE db_key = ?").get(s.key) as { c: number };
    if (scope?.entity) {
      const data = await getDbRows(db, s.key);
      if (data) count = { c: (await scopedRows(db, s.key, data, scope)).rows.length };
    }
    const label =
      userLabels.get(s.module + ":" + s.sub_key) ??
      (subpages[s.module] ?? []).find((p) => p.key === s.sub_key)?.label ??
      s.sub_key;
    out.push({ key: s.key, module: s.module, label, kind: "seed", rowCount: count.c });
  }
  return out;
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

export async function searchRecords(
  db: ActusDb,
  query: string,
  dbKey?: string,
  scope?: ReadScope
): Promise<{ query: string; matches: { dbKey: string; id: string; matchedColumns: string[]; values: Record<string, string> }[] }> {
  const needle = query.toLowerCase();
  const keys = (dbKey ? [dbKey] : (await listDatabases(db, scope)).map((d) => d.key)).filter(
    (k) => !SECRET_DB_KEYS.has(k)
  );
  const matches: { dbKey: string; id: string; matchedColumns: string[]; values: Record<string, string> }[] = [];
  for (const key of keys) {
    const raw = await getDbRows(db, key);
    if (!raw) throw new Error("unknown database: " + key);
    const data = await scopedRows(db, key, raw, scope);
    for (const row of data.rows) {
      const values = await displayRow(db, data.cols, row.values);
      const matchedColumns = data.cols
        .filter((c) => (values[c.id] ?? "").toLowerCase().includes(needle))
        .map((c) => c.id);
      if (matchedColumns.length > 0) {
        matches.push({ dbKey: key, id: row.id, matchedColumns, values });
        if (matches.length >= 50) return { query, matches };
      }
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
  const result = await runSavedSearch(db, search.def, undefined, hidden, scope?.entity ?? null);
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
