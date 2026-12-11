// Shared helpers for the CRM API routes: dbKey parsing, schemas, and the
// view housekeeping that mirrors the mockup's client-side behavior.

import type { ActusDb } from "./db";
import { CRM_COLS, defaultViews, readSeedJson } from "./seed";
import type { ColDef } from "./seed";

export function readOwners(): { name: string }[] {
  try {
    // Overlay read: a private install's owners name the private admin first.
    return readSeedJson<{ name: string }[]>("owners.json");
  } catch {
    return [{ name: "Ron Burgundy" }];
  }
}

export type DbKey =
  | { kind: "crm"; db: string; key: string }
  | { kind: "seed"; key: string };

export async function parseDbKey(db: ActusDb, dbKey: string): Promise<DbKey | null> {
  if (typeof dbKey !== "string") return null;
  if (dbKey.startsWith("crm:")) {
    const name = dbKey.slice(4);
    if (name === "deals" || name === "contacts" || name === "companies") {
      return { kind: "crm", db: name, key: dbKey };
    }
    // Not one of the three CRM tables: it may still be a seeded database
    // under the crm module (crm:client-portal, crm:support-tickets, ...),
    // so fall through to the seed_dbs lookup instead of returning null.
  }
  const row = (await db.prepare("SELECT key FROM seed_dbs WHERE key = ?").get(dbKey)) as { key: string } | undefined;
  if (row) return { kind: "seed", key: dbKey };
  return null;
}

// Base column metadata for a database: CRM columns from CRM_COLS, seeded
// columns from seed_dbs (id c{n}, first column is the title).
export async function baseSchema(db: ActusDb, parsed: DbKey): Promise<ColDef[]> {
  if (parsed.kind === "crm") {
    return CRM_COLS[parsed.db].map((c) => ({ id: c.id, label: c.label, type: c.type }));
  }
  const row = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(parsed.key)) as { cols: string } | undefined;
  if (!row) return [];
  const cols = JSON.parse(row.cols) as [string, string?][];
  return cols.map((c, i) => ({
    id: "c" + i,
    label: c[0],
    type:
      i === 0
        ? "title"
        : c[1] === "chip"
          ? "status"
          : c[1] === "money"
            ? "money"
            : c[1] === "number"
              ? "number"
              : c[1] === "date"
                ? "date"
                : c[1] === "file"
                  ? "file"
                  : c[1] === "place"
                    ? "place"
                    : c[1] === "checkbox"
                      ? "checkbox"
                      : "text",
  }));
}

export type FullCol = ColDef & { custom: boolean };

// Base columns plus user-added custom columns, in display order.
export async function fullSchema(db: ActusDb, parsed: DbKey): Promise<FullCol[]> {
  const base = (await baseSchema(db, parsed)).map((c) => ({ ...c, custom: false }));
  const custom = (await db
    .prepare("SELECT col_id, type FROM custom_cols WHERE db_key = ? ORDER BY position ASC")
    .all(parsed.key)) as { col_id: string; type: string }[];
  return base.concat(custom.map((c) => ({ id: c.col_id, type: c.type, custom: true })));
}

// Default value for a new custom column on CRM records, mirroring the
// mockup's addColumnToDb: status takes its first option, money/number 0,
// person the first owner, everything else an empty string.
// Today's date in local time (the app's date model is local, not UTC).
export function localToday(): string {
  const d = new Date();
  const p = (n: number) => (n < 10 ? "0" : "") + n;
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

// Record metadata for the automatic Created/Last-edited columns.
export async function insertMeta(db: ActusDb, dbKey: string, rowId: string, createdAt: string, createdBy: string): Promise<void> {
  await db.prepare(
    "INSERT INTO record_meta (db_key, row_id, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT (db_key, row_id) DO UPDATE SET created_at = EXCLUDED.created_at, created_by = EXCLUDED.created_by, " +
      "updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by"
  ).run(dbKey, rowId, createdAt, createdBy, createdAt, createdBy);
}

// Mark a record edited: refresh its Last edited time/user. If no meta row
// exists yet, create one stamped with the same values.
export async function touchMeta(db: ActusDb, dbKey: string, rowId: string, by: string): Promise<void> {
  const today = localToday();
  const existing = (await db
    .prepare("SELECT created_at, created_by FROM record_meta WHERE db_key = ? AND row_id = ?")
    .get(dbKey, rowId)) as { created_at: string; created_by: string } | undefined;
  if (!existing) {
    await insertMeta(db, dbKey, rowId, today, by);
    return;
  }
  await db.prepare("UPDATE record_meta SET updated_at = ?, updated_by = ? WHERE db_key = ? AND row_id = ?").run(
    today,
    by,
    dbKey,
    rowId
  );
}

export async function deleteMeta(db: ActusDb, dbKey: string, rowId: string): Promise<void> {
  await db.prepare("DELETE FROM record_meta WHERE db_key = ? AND row_id = ?").run(dbKey, rowId);
}

export function crmDefaultFor(type: string, options: string[] | undefined, owners: { name: string }[]): unknown {
  if (type === "status" || type === "select") return options && options.length ? options[0] : "";
  if (type === "money" || type === "number") return 0;
  if (type === "person") return owners.length ? owners[0].name : "";
  if (type === "checkbox") return false;
  return "";
}

// Default value for a new custom column on seeded rows: status takes its
// first option, everything else an empty string.
export function seedDefaultFor(type: string, options: string[] | undefined): unknown {
  if (type === "status" || type === "select") return options && options.length ? options[0] : "";
  if (type === "checkbox") return false;
  return "";
}

// Drop the views grouped or placed by a deleted column, then rebuild the
// default views (and reset the active view to Table) when none are left,
// mirroring the mockup's deleteColumnFlow + ensureViews.
export async function dropDependentViews(db: ActusDb, dbKey: string, colId: string): Promise<void> {
  await db.prepare(
    "DELETE FROM views WHERE db_key = ? AND (group_by = ? OR date_by = ? OR end_by = ? OR cover_by = ? OR address_by = ?)"
  ).run(dbKey, colId, colId, colId, colId, colId);
}

// Map a positional column id (c0, c1, ...) to its id after base column
// `deletedIdx` is deleted: later columns shift down one, and the deleted
// column itself maps to null. Non-positional ids (custom columns, CRM
// field names) pass through unchanged.
export function shiftColId(colId: string, deletedIdx: number): string | null {
  const m = /^c(\d+)$/.exec(colId);
  if (!m) return colId;
  const n = Number(m[1]);
  if (n === deletedIdx) return null;
  if (n > deletedIdx) return "c" + (n - 1);
  return colId;
}

// Remap every positional column reference after a seeded base column is
// deleted, in the caller's transaction. Deleting a base column splices the
// column list, so every stored c{n} id past the deleted one shifts down:
// views (group/date/end/cover/address-by, plus colWidths keys in the
// settings JSON), hidden columns, rename labels, base-column override
// rows in custom_cols, custom_values rows keyed by a base id, and saved
// searches pointing at this database (filters, groupBy, metric, sortBy,
// columns). References to the deleted column itself are dropped: views
// grouped or placed by it go, saved-search filters on it go, and a
// groupBy/metric/sortBy on it is cleared. A filter comparing against the
// deleted column (lt_col/gt_col valueCol) goes too.
export async function remapBaseColumnRefs(db: ActusDb, dbKey: string, deletedIdx: number): Promise<void> {
  // Views.
  const views = (await db
    .prepare("SELECT view_id, group_by, date_by, end_by, cover_by, address_by, settings FROM views WHERE db_key = ?")
    .all(dbKey)) as {
    view_id: string;
    group_by: string | null;
    date_by: string | null;
    end_by: string | null;
    cover_by: string | null;
    address_by: string | null;
    settings: string | null;
  }[];
  const dropView = await db.prepare("DELETE FROM views WHERE db_key = ? AND view_id = ?");
  const updateView = await db.prepare(
    "UPDATE views SET group_by = ?, date_by = ?, end_by = ?, cover_by = ?, address_by = ?, settings = ? WHERE db_key = ? AND view_id = ?"
  );
  for (const v of views) {
    const fields = [v.group_by, v.date_by, v.end_by, v.cover_by, v.address_by];
    const remapped = fields.map((f) => (f == null ? null : shiftColId(f, deletedIdx)));
    const dropped = fields.some((f, i) => f != null && remapped[i] === null);
    if (dropped) {
      await dropView.run(dbKey, v.view_id);
      continue;
    }
    let settings = v.settings;
    if (settings) {
      try {
        const parsed = JSON.parse(settings) as Record<string, unknown>;
        const widths = parsed?.colWidths;
        if (parsed && typeof parsed === "object" && widths && typeof widths === "object") {
          const next: Record<string, unknown> = {};
          let changed = false;
          for (const [k, val] of Object.entries(widths as Record<string, unknown>)) {
            const nk = shiftColId(k, deletedIdx);
            if (nk === null) {
              changed = true;
              continue;
            }
            if (nk !== k) changed = true;
            next[nk] = val;
          }
          if (changed) {
            parsed.colWidths = next;
            settings = JSON.stringify(parsed);
          }
        }
      } catch {
        // Unparsable settings keep their other fields; leave as-is.
      }
    }
    await updateView.run(remapped[0], remapped[1], remapped[2], remapped[3], remapped[4], settings, dbKey, v.view_id);
  }
  // Tables keyed by (db_key, col_id): hidden columns, rename labels,
  // base-column overrides in custom_cols, custom_values rows, and
  // per-column access rows. The deleted column's rows go; later columns
  // shift down one. Rows are deleted and re-inserted so primary-key
  // collisions cannot occur.
  for (const table of ["hidden_cols", "col_labels", "custom_cols", "custom_values", "column_access"]) {
    const rows = (await db.prepare(`SELECT * FROM ${table} WHERE db_key = ?`).all(dbKey)) as Record<string, unknown>[];
    if (!rows.length) continue;
    const cols = Object.keys(rows[0]);
    const del = await db.prepare(`DELETE FROM ${table} WHERE db_key = ? AND col_id = ?`);
    const ins = await db.prepare(
      `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`
    );
    for (const r of rows) {
      const m = /^c(\d+)$/.exec(String(r.col_id ?? ""));
      if (!m || Number(m[1]) < deletedIdx) continue;
      await del.run(dbKey, r.col_id as string);
      const shifted = shiftColId(String(r.col_id), deletedIdx);
      if (shifted === null) continue;
      const vals = cols.map((c) => (c === "col_id" ? shifted : r[c])) as (string | number | null)[];
      await ins.run(...vals);
    }
  }
  // Saved searches pointing at this database.
  type SearchDef = {
    dbKey?: string;
    filters?: { colId?: string; valueCol?: string }[];
    groupBy?: string | null;
    metric?: string | null;
    sortBy?: string;
    columns?: string[];
  };
  const searches = (await db.prepare("SELECT id, definition FROM saved_searches").all()) as { id: string; definition: string }[];
  const updateSearch = await db.prepare("UPDATE saved_searches SET definition = ? WHERE id = ?");
  for (const s of searches) {
    let def: SearchDef;
    try {
      def = JSON.parse(s.definition) as SearchDef;
    } catch {
      continue;
    }
    if (!def || def.dbKey !== dbKey) continue;
    let changed = false;
    if (Array.isArray(def.filters)) {
      const kept: { colId?: string; valueCol?: string }[] = [];
      for (const f of def.filters) {
        if (!f || typeof f.colId !== "string") {
          kept.push(f);
          continue;
        }
        const nc = shiftColId(f.colId, deletedIdx);
        if (nc === null) {
          changed = true;
          continue;
        }
        let nf = f;
        if (nc !== f.colId) {
          nf = { ...f, colId: nc };
          changed = true;
        }
        if (typeof f.valueCol === "string") {
          const nv = shiftColId(f.valueCol, deletedIdx);
          if (nv === null) {
            changed = true;
            continue;
          }
          if (nv !== f.valueCol) {
            nf = { ...nf, valueCol: nv };
            changed = true;
          }
        }
        kept.push(nf);
      }
      if (kept.length !== def.filters.length) changed = true;
      def.filters = kept;
    }
    if (typeof def.groupBy === "string") {
      const ng = shiftColId(def.groupBy, deletedIdx);
      if (ng === null) {
        def.groupBy = null;
        changed = true;
      } else if (ng !== def.groupBy) {
        def.groupBy = ng;
        changed = true;
      }
    }
    if (typeof def.metric === "string" && def.metric.startsWith("sum:")) {
      const nm = shiftColId(def.metric.slice(4), deletedIdx);
      if (nm === null) {
        def.metric = null;
        changed = true;
      } else if ("sum:" + nm !== def.metric) {
        def.metric = "sum:" + nm;
        changed = true;
      }
    }
    if (typeof def.sortBy === "string") {
      const ns = shiftColId(def.sortBy, deletedIdx);
      if (ns === null) {
        delete def.sortBy;
        changed = true;
      } else if (ns !== def.sortBy) {
        def.sortBy = ns;
        changed = true;
      }
    }
    if (Array.isArray(def.columns)) {
      const next = def.columns.filter((c) => {
        if (typeof c !== "string") return true;
        const nc = shiftColId(c, deletedIdx);
        if (nc === null) {
          changed = true;
          return false;
        }
        if (nc !== c) changed = true;
        return true;
      }).map((c) => (typeof c === "string" ? shiftColId(c, deletedIdx) ?? c : c));
      def.columns = next;
    }
    if (changed) await updateSearch.run(JSON.stringify(def), s.id);
  }
}

export async function ensureViewsExist(db: ActusDb, parsed: DbKey): Promise<void> {
  const remaining = (await db.prepare("SELECT COUNT(*) AS c FROM views WHERE db_key = ?").get(parsed.key)) as { c: number };
  if (remaining.c > 0) return;
  const views = await defaultViews(await fullSchema(db, parsed));
  const insert = await db.prepare(
    "INSERT INTO views (db_key, view_id, name, type, group_by, date_by, position) VALUES (?, ?, ?, ?, ?, ?, ?)"
  );
  for (let i = 0; i < views.length; i++) {
    const v = views[i];
    await insert.run(parsed.key, v.id, v.name, v.type, v.groupBy ?? null, v.dateBy ?? null, i);
  }
  await db.prepare("INSERT INTO active_views (db_key, view_id) VALUES (?, 'v-table') ON CONFLICT (db_key) DO UPDATE SET view_id = EXCLUDED.view_id").run(parsed.key);
}

// Reset the active view to the first remaining view (by position) after a
// view delete; rebuild defaults when the database has no views left.
export async function resetActiveView(db: ActusDb, parsed: DbKey): Promise<void> {
  const first = await db.prepare("SELECT view_id FROM views WHERE db_key = ? ORDER BY position ASC LIMIT 1").get(parsed.key) as
    | { view_id: string }
    | undefined;
  if (first) {
    await db.prepare("INSERT INTO active_views (db_key, view_id) VALUES (?, ?) ON CONFLICT (db_key) DO UPDATE SET view_id = EXCLUDED.view_id").run(parsed.key, first.view_id);
    return;
  }
  await ensureViewsExist(db, parsed);
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
