// Saved searches: the one definition behind both dashboard charts and
// reports. A chart is a saved search rendered as a visual (bar, line, pie,
// table); a report is the same saved search run as a tabular detail list
// that can be exported and scheduled. Dashboards are ordered lists of
// chart widgets. This module is the server-side runner; the client in
// crm-app.js mirrors it (runSavedSearchClient) for live rendering.

import type { ActusDb } from "./db";
import fs from "node:fs";
import path from "node:path";
import { CRM_COLS, seedDataDir } from "./seed";
import { baseSchema, parseDbKey } from "./crm-server";
import { localToday } from "./crm-server";
import {
  aggregateChart,
  chartBlockedColumn,
  chartConfigFromLegacy,
  normalizeBlocks,
  normalizeChartConfig,
  type ChartConfig,
  type DashboardBlock,
} from "./charting";
import { SECRET_DB_KEYS, redactSecretText } from "./integration-secrets";
import { LOCATION_SCOPED_DBS, normalizeEntityTag } from "./company-access";

export type SavedFilter = {
  colId: string;
  op: "is" | "is_not" | "contains" | "not_contains" | "is_empty" | "is_not_empty" | "before" | "after" | "lt" | "gt" | "lt_col" | "gt_col";
  value?: string;
  valueCol?: string;
};

export type SavedSearchDef = {
  dbKey: string;
  filters: SavedFilter[];
  groupBy?: string | null;
  metric?: string | null;
  chartType?: "bar" | "line" | "pie" | "table";
  /** Notion-style chart config (Dec 12, 2026). When present it is the
   * source of truth; groupBy, metric, and chartType above are kept in
   * sync as the legacy reading of the same chart. */
  chart?: ChartConfig;
  sortBy?: string;
  sortDir?: "asc" | "desc";
  columns?: string[];
};

export type SavedSearch = {
  id: string;
  kind: "chart" | "report";
  name: string;
  def: SavedSearchDef;
  schedule: string;
  lastRun: string | null;
  /** Business tag the chart or report belongs to. Null on rows from
   * before migration 0019; the doctor repair backfills Demo. */
  entity?: string | null;
};

export type DashboardLayout = {
  id: string;
  name: string;
  owner: string;
  chartIds: string[];
  /** Entity tag the dashboard belongs to; null for dashboards from
   * before entity scoping, which show in every entity. */
  entity: string | null;
  /** Ordered chart blocks with sizes; derived from chartIds when the
   * dashboard was never saved with blocks. */
  blocks: DashboardBlock[];
};

export type DbCol = { id: string; label: string; type: string; custom?: boolean };
export type DbRow = { id: string; values: Record<string, unknown>; displayValues?: Record<string, string> };

function readOwners(): { name: string }[] {
  try {
    return JSON.parse(fs.readFileSync(path.join(seedDataDir(), "owners.json"), "utf8")) as { name: string }[];
  } catch {
    return [{ name: "Ron Burgundy" }];
  }
}

// Display text for a stored cell: relation markers resolve to the linked
// record's name, so grouping by Company or Deal groups by name, not marker.
export async function displayValue(db: ActusDb, raw: unknown, entity?: string | null): Promise<string> {
  if (raw == null) return "";
  const s = String(raw);
  if (!s.startsWith("@")) return s;
  const parts = s.split(":");
  if (parts[0] === "@co" || parts[0] === "@ct" || parts[0] === "@dl") {
    const table = parts[0] === "@co" ? "companies" : parts[0] === "@ct" ? "contacts" : "deals";
    const row = await db.prepare("SELECT data FROM crm_records WHERE db = ? AND id = ?").get(table, parts[1]) as
      | { data: string }
      | undefined;
    if (!row) return s;
    const rec = JSON.parse(row.data) as { name?: string; entity?: string };
    if (entity && (rec.entity || "Entity 1") !== entity) return "";
    return rec.name ?? s;
  }
  if (parts[0] === "@sb" && parts.length === 4) {
    const target = parts[1] + ":" + parts[2];
    if (SECRET_DB_KEYS.has(target)) return "";
    const row = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get(parts[1] + ":" + parts[2], parts[3]) as
      | { cells: string }
      | undefined;
    if (!row) return s;
    const cells = JSON.parse(row.cells) as unknown[];
    if (entity) {
      const meta = await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(target) as {cols: string} | undefined;
      if (!meta) return "";
      const idx = (JSON.parse(meta.cols) as string[][]).findIndex(c => c[0] === "Entity");
      if (idx >= 0 && (cells[idx + 1] || "Entity 1") !== entity) return "";
    }
    return cells.length > 1 ? String(cells[1] ?? "") : s;
  }
  return s;
}

export async function getDbRows(db: ActusDb, dbKey: string): Promise<{ cols: DbCol[]; rows: DbRow[] } | null> {
  const parsed = await parseDbKey(db, dbKey);
  if (!parsed) return null;
  const base = await baseSchema(db, parsed);
  // User-added columns come after the base columns. Rows in custom_cols
  // whose id matches a base column are type/label overrides for that base
  // column, not extra columns, so they are excluded here.
  const baseIds = new Set(base.map((c) => c.id));
  const customRows = (await db
    .prepare("SELECT col_id, label, type FROM custom_cols WHERE db_key = ? ORDER BY position ASC")
    .all(parsed.key)) as { col_id: string; label: string; type: string }[];
  const customs = customRows.filter((c) => !baseIds.has(c.col_id));
  const cols: DbCol[] = base
    .map((c) => ({ id: c.id, label: c.label ?? c.id, type: c.type }))
    .concat(customs.map((c) => ({ id: c.col_id, label: c.label ?? c.col_id, type: c.type, custom: true })));
  const rows: DbRow[] = [];
  if (parsed.kind === "crm") {
    const owners = readOwners();
    const recs = (await db.prepare("SELECT data FROM crm_records WHERE db = ? ORDER BY position ASC").all(parsed.db)) as {
      data: string;
    }[];
    for (const r of recs) {
      const rec = JSON.parse(r.data) as Record<string, unknown>;
      const values: Record<string, unknown> = {};
      for (const c of cols) {
        if (c.id === "owner") {
          const o = owners[typeof rec.owner === "number" ? rec.owner : 0];
          values[c.id] = o ? o.name : "";
        } else {
          values[c.id] = rec[c.id] ?? "";
        }
      }
      rows.push({ id: String(rec.id), values });
    }
    return { cols, rows };
  }
  // Custom-column values live in custom_values as JSON-encoded values,
  // keyed by (column, row); a missing entry reads as empty.
  const customVals = new Map<string, unknown>();
  const valueRows = (await db.prepare("SELECT col_id, row_id, value FROM custom_values WHERE db_key = ?").all(parsed.key)) as {
    col_id: string;
    row_id: string;
    value: string | null;
  }[];
  for (const v of valueRows) {
    let val: unknown = v.value;
    if (v.value != null) {
      try {
        val = JSON.parse(v.value);
      } catch {
        val = v.value;
      }
    }
    customVals.set(v.col_id + "\0" + v.row_id, val ?? "");
  }
  const seedRows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC").all(parsed.key)) as {
    id: string;
    cells: string;
  }[];
  for (const r of seedRows) {
    const cells = JSON.parse(r.cells) as unknown[];
    const values: Record<string, unknown> = {};
    // Base columns live in the row cells at position (base index + 1);
    // custom columns are appended after the base columns, so count base
    // columns separately instead of using the position in cols.
    let baseIdx = 0;
    for (const c of cols) {
      if (c.custom) values[c.id] = customVals.get(c.id + "\0" + r.id) ?? "";
      else values[c.id] = cells[baseIdx++ + 1] ?? "";
    }
    rows.push({ id: r.id, values });
  }
  return { cols, rows };
}

export function moneyValue(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const n = Number(v.replace(/[$,\s]/g, ""));
    return Number.isFinite(n) && v.trim() !== "" ? n : null;
  }
  return null;
}

function filterValue(f: SavedFilter, row: DbRow, today: string): string {
  if (f.value === "$today") return today;
  if (f.op === "lt_col" || f.op === "gt_col") {
    const other = f.valueCol ? row.values[f.valueCol] : undefined;
    return other == null ? "" : String(other);
  }
  return f.value ?? "";
}

export async function matchSavedFilter(db: ActusDb, row: DbRow, f: SavedFilter, today: string, entity?: string | null): Promise<boolean> {
  // A filter row with no value yet is still being typed in the chart
  // settings: it must not filter anything.
  if (f.op !== "is_empty" && f.op !== "is_not_empty" && f.op !== "lt_col" && f.op !== "gt_col" && !f.value) return true;
  const col = f.colId;
  const raw = row.values[col];
  const v = await displayValue(db, raw, entity);
  const fv = filterValue(f, row, today);
  const vl = v.toLowerCase();
  const fl = fv.toLowerCase();
  switch (f.op) {
    case "is":
      return vl === fl;
    case "is_not":
      return vl !== fl;
    case "contains":
      return vl.indexOf(fl) !== -1;
    case "not_contains":
      return vl.indexOf(fl) === -1;
    case "is_empty":
      return v === "";
    case "is_not_empty":
      return v !== "";
    case "before":
      return v !== "" && v < fv;
    case "after":
      return v !== "" && v > fv;
    case "lt":
    case "lt_col": {
      const a = moneyValue(raw);
      const b = moneyValue(f.op === "lt_col" ? row.values[f.valueCol ?? ""] : f.value);
      return a != null && b != null && a < b;
    }
    case "gt":
    case "gt_col": {
      const a = moneyValue(raw);
      const b = moneyValue(f.op === "gt_col" ? row.values[f.valueCol ?? ""] : f.value);
      return a != null && b != null && a > b;
    }
    default:
      return true;
  }
}

export type RunResult = {
  dbKey: string;
  /** Set when the chart reads a column the caller may not see; the
   * result then carries no rows, groups, or totals. */
  accessDenied?: boolean;
  cols: DbCol[];
  rows: DbRow[];
  groups: { label: string; value: number; count: number }[];
  total: number;
  moneyTotals: Record<string, number>;
};

export async function runSavedSearch(
  db: ActusDb,
  def: SavedSearchDef,
  today: string = localToday(),
  hiddenColIds: Iterable<string> = [],
  scopeEntity?: string | null,
  locationGrants?: Map<string, Set<string>> | null
): Promise<RunResult | null> {
  const raw = await getDbRows(db, def.dbKey);
  if (!raw) return null;
  // Audit Batch 1: secret-settings databases never report out, and
  // secret-shaped values are redacted from any other report.
  if (SECRET_DB_KEYS.has(def.dbKey)) {
    return { dbKey: def.dbKey, cols: raw.cols, rows: [], groups: [], total: 0, moneyTotals: {}, accessDenied: true };
  }
  for (const r of raw.rows) {
    for (const k of Object.keys(r.values)) {
      if (typeof r.values[k] === "string") r.values[k] = redactSecretText(r.values[k] as string);
    }
  }
  // Company isolation (Batch A P0): rows for other businesses never
  // enter the filters, groups, or totals.
  let data = raw;
  if (scopeEntity) {
    const entityCol = raw.cols.find((c) => c.label === "Entity" || c.id === "entity");
    if (entityCol) {
      data = {
        cols: raw.cols,
        rows: raw.rows.filter(
          (r) => (String(r.values[entityCol.id] ?? "").trim() || "Entity 1") === scopeEntity
        ),
      };
    } else if (def.dbKey === "accounting:journal-lines") {
      const entries = await getDbRows(db, "accounting:journal-entries");
      const tag = entries?.cols.find(c => c.label === "Entity");
      const parent = raw.cols.find(c => c.label === "Entry");
      const ids = new Set(entries?.rows.filter(r => tag && (r.values[tag.id] || "Entity 1") === scopeEntity).map(r => r.id));
      data = { cols: raw.cols, rows: raw.rows.filter(r => parent &&
        ids.has(String(r.values[parent.id]).replace(/^@sb:accounting:journal-entries:/, ""))) };
    } else if (def.dbKey === "users:audit-trail") {
      data = { cols: raw.cols, rows: raw.rows.filter(r =>
        (Object.values(r.values).join(" ").match(/Entity \d+/g) || []).every(tag => tag === scopeEntity)) };
    } else if (def.dbKey === "users:entity-access" || def.dbKey === "users:multi-company") {
      return { dbKey: def.dbKey, cols: [], rows: [], groups: [], total: 0, moneyTotals: {}, accessDenied: true };
    }
  }
  // Location restriction (Codex PR #56): a non-admin granted only
  // some locations in a business must not see other locations' rows
  // through a server-run report, its totals, or its CSV. Same rule
  // as seedRowLocationVisible for list views: no grant rows for a
  // business means no narrowing there, and a blank Location reads
  // as No location. Journal lines carry no Location of their own,
  // so they follow their entry.
  if (locationGrants && locationGrants.size) {
    const rowVisible = (cols: DbCol[], row: DbRow): boolean => {
      const entityCol = cols.find((c) => c.label === "Entity" || c.id === "entity");
      const entity = normalizeEntityTag(entityCol ? row.values[entityCol.id] : scopeEntity);
      const granted = locationGrants.get(entity);
      if (!granted) return true;
      const locationCol = cols.find((c) => c.label === "Location" || c.id === "location");
      if (!locationCol) return true;
      const location = String(row.values[locationCol.id] ?? "").trim();
      if (!location) return granted.has("__none__") || granted.has("No location");
      return granted.has(location);
    };
    if (LOCATION_SCOPED_DBS.has(def.dbKey)) {
      data = { cols: data.cols, rows: data.rows.filter((r) => rowVisible(data.cols, r)) };
    } else if (def.dbKey === "accounting:journal-lines") {
      const entries = await getDbRows(db, "accounting:journal-entries");
      const parent = data.cols.find((c) => c.label === "Entry");
      if (entries && parent) {
        const visible = new Set(entries.rows.filter((r) => rowVisible(entries.cols, r)).map((r) => r.id));
        data = { cols: data.cols, rows: data.rows.filter((r) =>
          visible.has(String(r.values[parent.id] ?? "").replace(/^@sb:accounting:journal-entries:/, ""))) };
      }
    }
  }
  // Restrict both exported cells and derived values. An inaccessible
  // grouping or filter must not disclose information through a count.
  const hidden = new Set(hiddenColIds);
  const chartCfg = def.chart ? normalizeChartConfig(def.chart) : null;
  const reads = [def.groupBy, def.sortBy, def.metric?.replace(/^sum:/, ""),
    ...(def.filters || []).flatMap(f => [f.colId, f.valueCol])];
  if (hidden.size) {
    data = { cols: data.cols.filter(c => !hidden.has(c.id)), rows: data.rows };
    if (reads.some(id => id && hidden.has(id)) || (chartCfg && chartBlockedColumn(chartCfg, hidden))) {
      return { dbKey: def.dbKey, cols: data.cols, rows: [], groups: [], total: 0, moneyTotals: {}, accessDenied: true };
    }
    for (const row of data.rows) for (const id of hidden) delete row.values[id];
  }
  const filtered: DbRow[] = [];
  for (const r of data.rows) {
    let ok = true;
    for (const f of def.filters || []) {
      if (!(await matchSavedFilter(db, r, f, today, scopeEntity))) {
        ok = false;
        break;
      }
    }
    if (ok) filtered.push(r);
  }
  const moneyTotals: Record<string, number> = {};
  for (const c of data.cols) {
    if (c.type !== "money" && c.type !== "number") continue;
    let sum = 0;
    let any = false;
    for (const r of filtered) {
      const n = moneyValue(r.values[c.id]);
      if (n != null) {
        sum += n;
        any = true;
      }
    }
    if (any) moneyTotals[c.id] = sum;
  }
  let groups: { label: string; value: number; count: number }[] = [];
  let total = 0;
  if (chartCfg) {
    const xCol = data.cols.find((c) => c.id === chartCfg.xCol);
    // Display values for the columns the chart reads, so relation
    // markers group by the linked record's name, like the legacy path.
    const displayCols = [chartCfg.xCol, chartCfg.groupCol, ...chartCfg.filters.map((f) => f.colId)].filter(
      (c): c is string => !!c
    );
    const chartRows = [];
    for (const r of filtered) {
      const values: Record<string, unknown> = { ...r.values };
      for (const c of displayCols) values[c] = await displayValue(db, r.values[c], scopeEntity);
      chartRows.push({ values, raws: r.values });
    }
    const agg = aggregateChart(chartRows, chartCfg, { xIsDate: xCol?.type === "date", today });
    groups = agg.points.map((p) => ({ label: p.label, value: p.total, count: p.count }));
    total = agg.total;
  } else if (def.groupBy) {
    const by = new Map<string, { value: number; count: number }>();
    const metricCol = def.metric && def.metric.startsWith("sum:") ? def.metric.slice(4) : null;
    for (const r of filtered) {
      const label = await displayValue(db, r.values[def.groupBy], scopeEntity) || "(No value)";
      const cur = by.get(label) ?? { value: 0, count: 0 };
      cur.count += 1;
      if (metricCol) {
        const n = moneyValue(r.values[metricCol]);
        if (n != null) cur.value += n;
      } else {
        cur.value = cur.count;
      }
      by.set(label, cur);
    }
    groups = [...by.entries()]
      .map(([label, g]) => ({ label, value: g.value, count: g.count }))
      .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
    total = groups.reduce((t, g) => t + g.value, 0);
  } else {
    total = filtered.length;
  }
  let rows = filtered.slice();
  if (def.sortBy) {
    const key = def.sortBy;
    const dir = def.sortDir === "desc" ? -1 : 1;
    rows.sort((a, b) => {
      const av = a.values[key];
      const bv = b.values[key];
      const an = moneyValue(av);
      const bn = moneyValue(bv);
      if (an != null && bn != null) return (an - bn) * dir;
      return String(av ?? "").localeCompare(String(bv ?? "")) * dir;
    });
  }
  // Display values (Codex PR #56): relation markers resolve to the
  // linked record's name for rendering, while values stay raw for
  // money math and CSV resolution. Ungrouped reports previously
  // showed "@co:..." in the table even though CSV resolved names.
  const displayCache = new Map<string, string>();
  for (const row of rows) {
    const displayValues: Record<string, string> = {};
    for (const c of data.cols) {
      const raw = row.values[c.id];
      if (typeof raw === "string" && raw.startsWith("@")) {
        if (!displayCache.has(raw)) displayCache.set(raw, await displayValue(db, raw, scopeEntity));
        displayValues[c.id] = displayCache.get(raw)!;
      } else {
        displayValues[c.id] = raw == null ? "" : String(raw);
      }
    }
    row.displayValues = displayValues;
  }
  return { dbKey: def.dbKey, cols: data.cols, rows, groups, total, moneyTotals };
}

export async function loadSavedSearches(db: ActusDb): Promise<SavedSearch[]> {
  type Row = { id: string; kind: string; name: string; definition: string; schedule: string | null; last_run: string | null; entity?: string | null };
  let rows: Row[];
  try {
    rows = (await db
      .prepare("SELECT id, kind, name, definition, schedule, last_run, entity FROM saved_searches ORDER BY position ASC")
      .all()) as Row[];
  } catch {
    // A database that predates migration 0019 has no entity column.
    try {
      rows = (await db
        .prepare("SELECT id, kind, name, definition, schedule, last_run FROM saved_searches ORDER BY position ASC")
        .all()) as Row[];
    } catch {
      return [];
    }
  }
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind === "report" ? "report" : "chart",
    name: r.name,
    def: JSON.parse(r.definition) as SavedSearchDef,
    schedule: r.schedule ?? "None",
    lastRun: r.last_run,
    entity: r.entity ?? null,
  }));
}

export async function loadDashboards(db: ActusDb): Promise<DashboardLayout[]> {
  type Row = { id: string; name: string; owner: string; chart_ids: string; entity?: string | null; blocks?: string | null };
  let rows: Row[];
  try {
    rows = (await db
      .prepare("SELECT id, name, owner, chart_ids, entity, blocks FROM dashboard_layouts ORDER BY position ASC")
      .all()) as Row[];
  } catch {
    // A database that predates migration 0013 has no entity or blocks
    // columns: dashboards read as shared, one medium block per chart.
    try {
      rows = (await db.prepare("SELECT id, name, owner, chart_ids FROM dashboard_layouts ORDER BY position ASC").all()) as Row[];
    } catch {
      return [];
    }
  }
  return rows.map((r) => {
    let chartIds: string[] = [];
    try {
      chartIds = JSON.parse(r.chart_ids) as string[];
    } catch {
      chartIds = [];
    }
    let blocksRaw: unknown = null;
    if (r.blocks) {
      try {
        blocksRaw = JSON.parse(r.blocks);
      } catch {
        blocksRaw = null;
      }
    }
    const blocks = normalizeBlocks(blocksRaw, chartIds);
    return {
      id: r.id,
      name: r.name,
      owner: r.owner,
      chartIds: blocks.map((b) => b.chartId),
      entity: r.entity ?? null,
      blocks,
    };
  });
}

/** The chart config a saved chart renders with: its stored config, or
 * the legacy definition converted. */
export function chartConfigForDef(def: SavedSearchDef): ChartConfig {
  return def.chart ? normalizeChartConfig(def.chart) : chartConfigFromLegacy(def);
}

// CSV: RFC 4180 quoting, one row per line.
export function toCsv(headers: string[], rows: string[][]): string {
  const cell = (v: string): string => {
    const s = v ?? "";
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return [headers, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

// Small CSV parser: handles quoted cells, escaped quotes, CRLF.
export function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cur);
      cur = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cur);
      cur = "";
      out.push(row);
      row = [];
    } else {
      cur += ch;
    }
  }
  if (cur !== "" || row.length) {
    row.push(cur);
    out.push(row);
  }
  return out.filter((r) => r.length > 1 || (r.length === 1 && r[0] !== ""));
}

// CRM column metadata, for row export (CRM_COLS lives in seed.ts).
export function crmCols(dbName: string): DbCol[] {
  return (CRM_COLS[dbName] ?? []).map((c) => ({ id: c.id, label: c.label, type: c.type }));
}
