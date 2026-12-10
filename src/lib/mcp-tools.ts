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
  for (const c of cols) out[c.id] = await displayValue(db, values[c.id]);
  return out;
}

export async function listDatabases(db: ActusDb): Promise<McpDbInfo[]> {
  const out: McpDbInfo[] = [];
  const crmMeta = readJsonFile<Record<string, { label?: string }>>("crm.json", {});
  for (const name of ["deals", "contacts", "companies"]) {
    const count = await db.prepare("SELECT COUNT(*) AS c FROM crm_records WHERE db = ?").get(name) as { c: number };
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
    const count = await db.prepare("SELECT COUNT(*) AS c FROM seed_rows WHERE db_key = ?").get(s.key) as { c: number };
    const label =
      userLabels.get(s.module + ":" + s.sub_key) ??
      (subpages[s.module] ?? []).find((p) => p.key === s.sub_key)?.label ??
      s.sub_key;
    out.push({ key: s.key, module: s.module, label, kind: "seed", rowCount: count.c });
  }
  return out;
}

export async function getRecord(db: ActusDb, dbKey: string, id: string): Promise<{ dbKey: string; id: string; columns: DbCol[]; values: Record<string, string> }> {
  const data = await getDbRows(db, dbKey);
  if (!data) throw new Error("unknown database: " + dbKey);
  const row = data.rows.find((r) => r.id === id);
  if (!row) throw new Error("no record " + id + " in " + dbKey);
  return { dbKey, id: row.id, columns: data.cols, values: await displayRow(db, data.cols, row.values) };
}

export async function listRecords(
  db: ActusDb,
  dbKey: string,
  limit: number,
  offset: number
): Promise<{ dbKey: string; columns: DbCol[]; rows: McpRow[]; total: number; limit: number; offset: number }> {
  const data = await getDbRows(db, dbKey);
  if (!data) throw new Error("unknown database: " + dbKey);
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
  dbKey?: string
): Promise<{ query: string; matches: { dbKey: string; id: string; matchedColumns: string[]; values: Record<string, string> }[] }> {
  const needle = query.toLowerCase();
  const keys = dbKey ? [dbKey] : (await listDatabases(db)).map((d) => d.key);
  const matches: { dbKey: string; id: string; matchedColumns: string[]; values: Record<string, string> }[] = [];
  for (const key of keys) {
    const data = await getDbRows(db, key);
    if (!data) throw new Error("unknown database: " + key);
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

export async function runSavedSearchById(db: ActusDb, idOrName: string): Promise<Record<string, unknown>> {
  const searches = await loadSavedSearches(db);
  const search =
    searches.find((s) => s.id === idOrName) ??
    searches.find((s) => s.name.toLowerCase() === idOrName.toLowerCase());
  if (!search) throw new Error("unknown saved search: " + idOrName);
  const result = await runSavedSearch(db, search.def);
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
