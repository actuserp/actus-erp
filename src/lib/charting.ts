// Notion-style chart aggregation (Dec 12, 2026 reporting dashboards).
//
// One pure engine behind both chart surfaces: a Chart view on any
// database (config in views.settings.chart) and chart blocks on a
// dashboard (config in saved_searches.definition.chart). The browser
// client mirrors this module in src/app/erp/crm-app.js
// (aggregateChartClient) so charts render live from the boot payload,
// the same twin pattern saved searches already use. Keep the two in
// step; tests/reporting-dashboards.test.mjs pins both.
//
// A chart answers: for each value of the X column ("What to show"),
// what is the Y measure (a count of records, or the sum or average of
// a number or money column)? An optional second column splits each X
// value into grouped series. Date X columns bucket by day, week, or
// month. Filters, sorting, omit-zero, and cumulative are applied in
// that order: filter rows, aggregate, drop zero X values when asked,
// sort, then accumulate when cumulative is on.

export type ChartType = "vbar" | "hbar" | "line" | "donut" | "number";
export type ChartMeasure = "count" | "sum" | "average";
export type ChartSort = "x-asc" | "x-desc" | "y-asc" | "y-desc";
export type DateBucket = "day" | "week" | "month";

export type ChartFilter = {
  colId: string;
  op: string;
  value?: string;
  valueCol?: string;
};

export type ChartConfig = {
  chartType: ChartType;
  /** X axis column id ("What to show"). Null only for a bare number. */
  xCol: string | null;
  measure: ChartMeasure;
  /** Y column id for sum and average; null for count. */
  yCol: string | null;
  /** Optional second grouping column id. */
  groupCol: string | null;
  sort: ChartSort;
  omitZero: boolean;
  cumulative: boolean;
  dateBucket: DateBucket;
  /** Palette key, see CHART_PALETTES in the client. */
  color: string;
  filters: ChartFilter[];
};

export const CHART_TYPES: ChartType[] = ["vbar", "hbar", "line", "donut", "number"];
export const CHART_COLORS = ["green", "blue", "amber", "purple", "teal", "red", "orange", "slate"] as const;

/** Column types the X axis offers, Notion-style. */
export const CHART_X_TYPES = ["status", "select", "tags", "person", "date", "checkbox", "text", "title", "relation"];
/** Column types sum and average accept. */
export const CHART_Y_TYPES = ["number", "money", "percent"];

export function defaultChartConfig(partial?: Partial<ChartConfig>): ChartConfig {
  return normalizeChartConfig({ chartType: "vbar", measure: "count", sort: "x-asc", ...partial });
}

/** Coerce stored JSON into a safe config; unknown values fall back. */
export function normalizeChartConfig(raw: unknown): ChartConfig {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const chartType = CHART_TYPES.includes(r.chartType as ChartType) ? (r.chartType as ChartType) : "vbar";
  const measure: ChartMeasure = r.measure === "sum" || r.measure === "average" ? r.measure : "count";
  const sort: ChartSort =
    r.sort === "x-desc" || r.sort === "y-asc" || r.sort === "y-desc" ? r.sort : "x-asc";
  const dateBucket: DateBucket = r.dateBucket === "week" || r.dateBucket === "month" ? r.dateBucket : "day";
  const color = typeof r.color === "string" && (CHART_COLORS as readonly string[]).includes(r.color) ? r.color : "green";
  const filters: ChartFilter[] = Array.isArray(r.filters)
    ? r.filters
        .filter((f): f is Record<string, unknown> => !!f && typeof f === "object" && typeof f.colId === "string")
        .map((f) => ({
          colId: String(f.colId),
          op: typeof f.op === "string" ? f.op : "is",
          value: typeof f.value === "string" ? f.value : undefined,
          valueCol: typeof f.valueCol === "string" ? f.valueCol : undefined,
        }))
    : [];
  return {
    chartType,
    xCol: typeof r.xCol === "string" && r.xCol ? r.xCol : null,
    measure,
    yCol: measure === "count" ? null : typeof r.yCol === "string" && r.yCol ? r.yCol : null,
    groupCol: typeof r.groupCol === "string" && r.groupCol ? r.groupCol : null,
    sort,
    omitZero: r.omitZero === true,
    cumulative: r.cumulative === true,
    dateBucket,
    color,
    filters,
  };
}

/**
 * Convert a legacy saved-search chart definition (groupBy plus metric
 * "count" or "sum:<col>", chartType bar, line, pie, or table) into a
 * chart config. Legacy bars rendered horizontally, so bar maps to
 * hbar and the seeded dashboards keep their shape. A legacy table
 * chart has no chart type of its own and maps to hbar as well; the
 * client still renders the table form when the stored definition
 * says table and carries no chart config.
 */
export function chartConfigFromLegacy(def: {
  groupBy?: string | null;
  metric?: string | null;
  chartType?: string;
  filters?: ChartFilter[];
}): ChartConfig {
  const metric = def.metric ?? "count";
  const sumCol = metric.startsWith("sum:") ? metric.slice(4) : null;
  const avgCol = metric.startsWith("avg:") ? metric.slice(4) : null;
  return normalizeChartConfig({
    chartType: def.chartType === "pie" ? "donut" : def.chartType === "line" ? "line" : "hbar",
    xCol: def.groupBy ?? null,
    measure: sumCol ? "sum" : avgCol ? "average" : "count",
    yCol: sumCol ?? avgCol,
    sort: "y-desc",
    filters: def.filters ?? [],
  });
}

/** The legacy fields a chart config implies, kept in sync on save so
 * reports, the MCP runner, and older clients keep reading the chart. */
export function legacyFieldsFromChart(cfg: ChartConfig): {
  groupBy: string | null;
  metric: string;
  chartType: "bar" | "line" | "pie" | "table";
} {
  return {
    groupBy: cfg.xCol,
    metric: cfg.measure === "sum" && cfg.yCol ? "sum:" + cfg.yCol : cfg.measure === "average" && cfg.yCol ? "avg:" + cfg.yCol : "count",
    chartType: cfg.chartType === "donut" ? "pie" : cfg.chartType === "line" ? "line" : "bar",
  };
}

// ---------------------------------------------------------------------------
// Aggregation
// ---------------------------------------------------------------------------

export type ChartRow = {
  /** Display values by column id (relation markers already resolved). */
  values: Record<string, unknown>;
  /** Raw values by column id, for numeric measures. */
  raws: Record<string, unknown>;
};

export type ChartPoint = {
  /** X bucket key: the display label, or an ISO date for date buckets. */
  key: string;
  label: string;
  /** Series values aligned with ChartResult.series. */
  values: number[];
  /** Record counts per series, aligned the same way. */
  counts: number[];
  total: number;
  count: number;
};

export type ChartResult = {
  points: ChartPoint[];
  /** Group-by series labels; one entry ("") when ungrouped. */
  series: string[];
  /** Grand total of the measure across every point and series. For a
   * cumulative chart this is the final accumulated value, which is the
   * same number. */
  total: number;
  /** Records that matched the filters. */
  recordCount: number;
};

export function chartNumber(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v.replace(/[$,\s%]/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Bucket an ISO date (YYYY-MM-DD, optionally with a time) by day,
 * week (starting Monday), or month. Returns the bucket start as an
 * ISO date, or null when the value is not a date. */
export function dateBucketKey(value: unknown, bucket: DateBucket): string | null {
  const s = String(value ?? "").slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (bucket === "month") return m[1] + "-" + m[2] + "-01";
  if (bucket === "day") return s;
  const date = new Date(Date.UTC(y, mo - 1, d));
  const dow = (date.getUTCDay() + 6) % 7; // Monday is 0
  date.setUTCDate(date.getUTCDate() - dow);
  const q = (n: number) => (n < 10 ? "0" : "") + n;
  return date.getUTCFullYear() + "-" + q(date.getUTCMonth() + 1) + "-" + q(date.getUTCDate());
}

/** Human label for a date bucket key. */
export function dateBucketLabel(key: string, bucket: DateBucket): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return key;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (bucket === "month") {
    return date.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
  }
  const base = date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  return bucket === "week" ? "Week of " + base : base;
}

/** A filter row with no value yet is still being typed: it must not
 * filter anything. Only the explicit empty checks act on emptiness. */
export function isActiveChartFilter(f: ChartFilter): boolean {
  if (f.op === "is_empty" || f.op === "is_not_empty") return true;
  if (f.op === "lt_col" || f.op === "gt_col") return !!f.valueCol;
  return typeof f.value === "string" && f.value !== "";
}

function matchChartFilter(row: ChartRow, f: ChartFilter, today: string): boolean {
  if (!isActiveChartFilter(f)) return true;
  const v = String(row.values[f.colId] ?? "");
  const fv = f.value === "$today" ? today : f.value ?? "";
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
    case "gt":
    case "lt_col":
    case "gt_col": {
      const a = chartNumber(row.raws[f.colId]);
      const b = chartNumber(f.op === "lt_col" || f.op === "gt_col" ? row.raws[f.valueCol ?? ""] : f.value);
      if (a == null || b == null) return false;
      return f.op === "lt" || f.op === "lt_col" ? a < b : a > b;
    }
    default:
      return true;
  }
}

type Cell = { sum: number; n: number; count: number };

function cellValue(cell: Cell, measure: ChartMeasure): number {
  if (measure === "count") return cell.count;
  if (measure === "sum") return cell.sum;
  return cell.n ? cell.sum / cell.n : 0;
}

/**
 * Aggregate rows into chart points. `xIsDate` tells the engine the X
 * column holds dates, so values bucket by cfg.dateBucket and sort by
 * bucket key. A number chart with no X column aggregates everything
 * into one point.
 */
export function aggregateChart(
  rows: ChartRow[],
  cfg: ChartConfig,
  opts: { xIsDate?: boolean; today?: string } = {}
): ChartResult {
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const filtered = rows.filter((r) => cfg.filters.every((f) => matchChartFilter(r, f, today)));

  const seriesSet: string[] = [];
  const byKey = new Map<string, Map<string, Cell>>();
  const labelOf = new Map<string, string>();

  for (const row of filtered) {
    let key: string;
    let label: string;
    if (!cfg.xCol) {
      key = "";
      label = "";
    } else if (opts.xIsDate) {
      const bucket = dateBucketKey(row.values[cfg.xCol], cfg.dateBucket);
      key = bucket ?? "(No date)";
      label = bucket ? dateBucketLabel(bucket, cfg.dateBucket) : "(No date)";
    } else {
      const raw = row.values[cfg.xCol];
      const text = raw == null ? "" : String(raw).trim();
      key = text === "" ? "(No value)" : text;
      label = key;
    }
    const series = cfg.groupCol ? String(row.values[cfg.groupCol] ?? "").trim() || "(No value)" : "";
    if (!seriesSet.includes(series)) seriesSet.push(series);
    if (!byKey.has(key)) {
      byKey.set(key, new Map());
      labelOf.set(key, label);
    }
    const cells = byKey.get(key)!;
    const cell = cells.get(series) ?? { sum: 0, n: 0, count: 0 };
    cell.count += 1;
    if (cfg.measure !== "count" && cfg.yCol) {
      const n = chartNumber(row.raws[cfg.yCol]);
      if (n != null) {
        cell.sum += n;
        cell.n += 1;
      }
    }
    cells.set(series, cell);
  }

  seriesSet.sort((a, b) => a.localeCompare(b));
  let points: ChartPoint[] = [...byKey.entries()].map(([key, cells]) => {
    const values = seriesSet.map((s) => cellValue(cells.get(s) ?? { sum: 0, n: 0, count: 0 }, cfg.measure));
    const counts = seriesSet.map((s) => cells.get(s)?.count ?? 0);
    return {
      key,
      label: labelOf.get(key) ?? key,
      values,
      counts,
      total: values.reduce((t, v) => t + v, 0),
      count: counts.reduce((t, v) => t + v, 0),
    };
  });

  if (cfg.omitZero) points = points.filter((p) => p.total !== 0);

  const xCmp = (a: ChartPoint, b: ChartPoint) => a.key.localeCompare(b.key);
  if (cfg.sort === "x-asc") points.sort(xCmp);
  else if (cfg.sort === "x-desc") points.sort((a, b) => xCmp(b, a));
  else if (cfg.sort === "y-asc") points.sort((a, b) => a.total - b.total || xCmp(a, b));
  else points.sort((a, b) => b.total - a.total || xCmp(a, b));

  if (cfg.cumulative && cfg.chartType !== "donut" && cfg.chartType !== "number") {
    const running = seriesSet.map(() => 0);
    for (const p of points) {
      p.values = p.values.map((v, i) => (running[i] += v));
      p.total = p.values.reduce((t, v) => t + v, 0);
    }
  }

  const total = cfg.cumulative && points.length
    ? points[points.length - 1].total
    : points.reduce((t, p) => t + p.total, 0);
  return { points, series: seriesSet.length ? seriesSet : [""], total, recordCount: filtered.length };
}

/**
 * Whole-percent shares that always sum to 100 (largest remainder).
 * Rounding each share on its own gave category strips and donut
 * legends that summed to 101 or 99. Zero and negative values get 0.
 */
export function percentShares(values: number[]): number[] {
  const clean = values.map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
  const total = clean.reduce((t, v) => t + v, 0);
  if (!total) return clean.map(() => 0);
  const exact = clean.map((v) => (v / total) * 100);
  const shares = exact.map((v) => Math.floor(v));
  let left = 100 - shares.reduce((t, v) => t + v, 0);
  const order = exact
    .map((v, i) => ({ i, rem: v - Math.floor(v), v: clean[i] }))
    .sort((a, b) => b.rem - a.rem || b.v - a.v || a.i - b.i);
  for (const o of order) {
    if (left <= 0) break;
    if (clean[o.i] > 0) { shares[o.i] += 1; left -= 1; }
  }
  return shares;
}

/**
 * Axis ticks between min and max with no duplicates once formatted
 * as whole numbers. A small count range (0 to 2) used to tick at
 * 0, 0.5, 1, 1.5, 2 and print 0, 1, 1, 2, 2. Integer ranges tick
 * on integers; larger ranges use a 1/2/5 step.
 */
export function chartAxisTicks(min: number, max: number): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return [min || 0];
  const range = max - min;
  let step: number;
  if (range <= 8) step = Math.max(1, Math.ceil(range / 4));
  else {
    const raw = range / 4;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    step = [1, 2, 5, 10].map((m) => m * mag).find((c) => c >= raw) ?? 10 * mag;
  }
  const ticks: number[] = [];
  const start = Math.ceil(min / step) * step;
  for (let v = start; v <= max + step * 0.001 && ticks.length < 8; v += step) {
    ticks.push(Math.round(v * 1e6) / 1e6);
  }
  if (!ticks.length || ticks[0] > min) ticks.unshift(min);
  if (ticks[ticks.length - 1] < max && ticks.length < 8) ticks.push(max);
  return [...new Set(ticks)];
}

// ---------------------------------------------------------------------------
// Column access guard
// ---------------------------------------------------------------------------

/**
 * The first chart column the viewer cannot access, or null when the
 * chart is safe to show. A chart reads its X, Y, group-by, and filter
 * columns, so a hidden column in any of those roles blocks the whole
 * chart: showing partial data would still reveal the hidden values
 * through the totals.
 */
export function chartBlockedColumn(cfg: ChartConfig, hiddenColIds: Iterable<string>): string | null {
  const hidden = new Set(hiddenColIds);
  const used = [cfg.xCol, cfg.yCol, cfg.groupCol, ...cfg.filters.map((f) => f.colId)];
  for (const colId of used) {
    if (colId && hidden.has(colId)) return colId;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Dashboards: blocks and entity scoping
// ---------------------------------------------------------------------------

export type DashboardBlockSize = "small" | "medium" | "large" | "full";
export type DashboardBlock = { id: string; chartId: string; size: DashboardBlockSize };

export const BLOCK_SIZES: DashboardBlockSize[] = ["small", "medium", "large", "full"];

/** Coerce stored blocks JSON; falls back to one medium block per
 * legacy chart id when blocks were never saved. */
export function normalizeBlocks(raw: unknown, legacyChartIds: string[] = []): DashboardBlock[] {
  if (Array.isArray(raw)) {
    const blocks = raw
      .filter((b): b is Record<string, unknown> => !!b && typeof b === "object" && typeof b.chartId === "string")
      .map((b, i) => ({
        id: typeof b.id === "string" && b.id ? b.id : "blk" + i,
        chartId: String(b.chartId),
        size: (BLOCK_SIZES.includes(b.size as DashboardBlockSize) ? b.size : "medium") as DashboardBlockSize,
      }));
    if (blocks.length) return blocks;
  }
  return legacyChartIds.map((chartId, i) => ({ id: "blk" + i, chartId, size: "medium" as DashboardBlockSize }));
}

/**
 * Whether a dashboard shows in an entity. A dashboard created in an
 * entity belongs to that entity alone. Dashboards from before entity
 * scoping (entity null, including the seeded sample dashboards on an
 * existing install) show in every entity, the same rule bank feed
 * rows from before migration 0012 follow; their charts still read
 * only the active entity's records.
 */
export function dashboardVisibleInEntity(dashboard: { entity?: string | null }, activeEntity: string): boolean {
  return !dashboard.entity || dashboard.entity === activeEntity;
}
