// Reporting dashboards tests (Dec 12, 2026).
//
// Covers the Notion-style chart build: the aggregation engine (count,
// sum, average, group by, date buckets, cumulative, omit zero,
// filters, sorting), chart config persistence shapes, dashboard
// blocks and entity scoping, the column access guard, and the seeded
// sample dashboard. Live Postgres tests run the migration, dashboard
// persistence, and the server access guard against a scratch database
// and skip with a note when no Postgres is reachable.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const charting = await import("../src/lib/charting.ts");
const {
  aggregateChart,
  chartBlockedColumn,
  chartConfigFromLegacy,
  dashboardVisibleInEntity,
  dateBucketKey,
  legacyFieldsFromChart,
  normalizeBlocks,
  normalizeChartConfig,
} = charting;

const rows = [
  { values: { stage: "Won", owner: "Ada", value: 100, close: "2026-12-01" }, raws: { stage: "Won", owner: "Ada", value: 100, close: "2026-12-01" } },
  { values: { stage: "Won", owner: "Ben", value: 300, close: "2026-12-03" }, raws: { stage: "Won", owner: "Ben", value: 300, close: "2026-12-03" } },
  { values: { stage: "Open", owner: "Ada", value: 50, close: "2026-12-08" }, raws: { stage: "Open", owner: "Ada", value: 50, close: "2026-12-08" } },
  { values: { stage: "Open", owner: "Ada", value: "", close: "2027-01-15" }, raws: { stage: "Open", owner: "Ada", value: "", close: "2027-01-15" } },
  { values: { stage: "", owner: "Ben", value: 0, close: "" }, raws: { stage: "", owner: "Ben", value: 0, close: "" } },
];
const cfg = (partial) => normalizeChartConfig({ chartType: "vbar", xCol: "stage", measure: "count", ...partial });

test("count, sum, and average measures", () => {
  const count = aggregateChart(rows, cfg({ sort: "x-asc" }));
  assert.deepEqual(count.points.map((p) => [p.label, p.total]), [["(No value)", 1], ["Open", 2], ["Won", 2]]);
  assert.equal(count.recordCount, 5);
  const sum = aggregateChart(rows, cfg({ measure: "sum", yCol: "value", sort: "y-desc" }));
  assert.deepEqual(sum.points.map((p) => [p.label, p.total]), [["Won", 400], ["Open", 50], ["(No value)", 0]]);
  assert.equal(sum.total, 450);
  const avg = aggregateChart(rows, cfg({ measure: "average", yCol: "value", sort: "x-asc" }));
  // Blank values do not count toward the average denominator.
  assert.deepEqual(avg.points.map((p) => [p.label, p.total]), [["(No value)", 0], ["Open", 50], ["Won", 200]]);
});

test("group by splits each X value into series", () => {
  const grouped = aggregateChart(rows, cfg({ measure: "sum", yCol: "value", groupCol: "owner", sort: "x-asc" }));
  assert.deepEqual(grouped.series, ["Ada", "Ben"]);
  const won = grouped.points.find((p) => p.label === "Won");
  assert.deepEqual(won.values, [100, 300]);
  assert.deepEqual(won.counts, [1, 1]);
  assert.equal(won.total, 400);
});

test("date buckets by day, week, and month", () => {
  assert.equal(dateBucketKey("2026-12-03", "day"), "2026-12-03");
  assert.equal(dateBucketKey("2026-12-03", "week"), "2026-11-30"); // Thursday to its Monday
  assert.equal(dateBucketKey("2026-12-03", "month"), "2026-12-01");
  assert.equal(dateBucketKey("not a date", "day"), null);
  const byMonth = aggregateChart(rows, cfg({ xCol: "close", dateBucket: "month", sort: "x-asc" }), { xIsDate: true });
  assert.deepEqual(byMonth.points.map((p) => [p.key, p.total]), [["(No date)", 1], ["2026-12-01", 3], ["2027-01-01", 1]]);
  assert.equal(byMonth.points[1].label, "Dec 2026");
  const byWeek = aggregateChart(rows, cfg({ xCol: "close", dateBucket: "week", sort: "x-asc" }), { xIsDate: true });
  assert.ok(byWeek.points.some((p) => p.key === "2026-11-30" && p.total === 2));
});

test("filters, omit zero, cumulative, and sorting", () => {
  const filtered = aggregateChart(rows, cfg({ filters: [{ colId: "owner", op: "is", value: "Ada" }], sort: "x-asc" }));
  assert.equal(filtered.recordCount, 3);
  const omitted = aggregateChart(rows, cfg({ measure: "sum", yCol: "value", omitZero: true }));
  assert.ok(!omitted.points.some((p) => p.label === "(No value)"));
  const cumulative = aggregateChart(rows, cfg({ xCol: "close", dateBucket: "month", sort: "x-asc", cumulative: true }), { xIsDate: true });
  const dec = cumulative.points.find((p) => p.key === "2026-12-01");
  const jan = cumulative.points.find((p) => p.key === "2027-01-01");
  assert.equal(jan.total - dec.total, 1);
  assert.equal(cumulative.total, jan.total);
  const yAsc = aggregateChart(rows, cfg({ measure: "sum", yCol: "value", sort: "y-asc" }));
  assert.deepEqual(yAsc.points.map((p) => p.total), [0, 50, 400]);
  const xDesc = aggregateChart(rows, cfg({ sort: "x-desc" }));
  assert.deepEqual(xDesc.points.map((p) => p.label), ["Won", "Open", "(No value)"]);
});

test("number chart with no X column aggregates everything", () => {
  const num = aggregateChart(rows, normalizeChartConfig({ chartType: "number", xCol: null, measure: "sum", yCol: "value" }));
  assert.equal(num.points.length, 1);
  assert.equal(num.total, 450);
});

test("config normalization and legacy conversion round trip", () => {
  const bad = normalizeChartConfig({ chartType: "radar", measure: "median", sort: "sideways", color: "pink", filters: [{ nope: 1 }] });
  assert.equal(bad.chartType, "vbar");
  assert.equal(bad.measure, "count");
  assert.equal(bad.sort, "x-asc");
  assert.equal(bad.color, "green");
  assert.deepEqual(bad.filters, []);
  const legacy = chartConfigFromLegacy({ groupBy: "stage", metric: "sum:value", chartType: "pie", filters: [] });
  assert.equal(legacy.chartType, "donut");
  assert.equal(legacy.measure, "sum");
  assert.equal(legacy.yCol, "value");
  assert.deepEqual(legacyFieldsFromChart(legacy), { groupBy: "stage", metric: "sum:value", chartType: "pie" });
  const avg = chartConfigFromLegacy({ groupBy: "stage", metric: "avg:value", chartType: "bar" });
  assert.equal(avg.chartType, "hbar");
  assert.equal(avg.measure, "average");
});

test("column access guard blocks X, Y, group, and filter columns", () => {
  const c = cfg({ measure: "sum", yCol: "value", groupCol: "owner", filters: [{ colId: "close", op: "after", value: "2026-01-01" }] });
  assert.equal(chartBlockedColumn(c, []), null);
  assert.equal(chartBlockedColumn(c, ["stage"]), "stage");
  assert.equal(chartBlockedColumn(c, ["value"]), "value");
  assert.equal(chartBlockedColumn(c, ["owner"]), "owner");
  assert.equal(chartBlockedColumn(c, ["close"]), "close");
  assert.equal(chartBlockedColumn(c, ["other"]), null);
});

test("dashboard blocks and entity scoping", () => {
  assert.deepEqual(normalizeBlocks(null, ["ch1", "ch2"]), [
    { id: "blk0", chartId: "ch1", size: "medium" },
    { id: "blk1", chartId: "ch2", size: "medium" },
  ]);
  assert.deepEqual(normalizeBlocks([{ id: "b1", chartId: "ch9", size: "huge" }]), [
    { id: "b1", chartId: "ch9", size: "medium" },
  ]);
  assert.equal(dashboardVisibleInEntity({ entity: "Entity 8" }, "Entity 8"), true);
  assert.equal(dashboardVisibleInEntity({ entity: "Entity 8" }, "Entity 2"), false);
  assert.equal(dashboardVisibleInEntity({ entity: null }, "Entity 2"), true);
});

test("seeded sample dashboard carries valid chart configs and blocks", () => {
  const saved = JSON.parse(fs.readFileSync(path.join(root, "seed-data/saved-searches.json"), "utf8"));
  const chartIds = new Set(saved.charts.map((c) => c.id));
  for (const c of saved.charts) {
    const normalized = normalizeChartConfig(c.chart);
    assert.equal(normalized.chartType, c.chart.chartType, c.id + " chart type survives normalization");
    assert.ok(normalized.xCol, c.id + " has an X column");
  }
  assert.ok(saved.dashboards.length >= 1, "a sample dashboard is seeded");
  for (const d of saved.dashboards) {
    assert.equal(d.entity, "Entity 1", d.id + " belongs to the demo entity on a fresh install");
    assert.ok(Array.isArray(d.blocks) && d.blocks.length, d.id + " has blocks");
    for (const b of d.blocks) assert.ok(chartIds.has(b.chartId), b.chartId + " exists");
    assert.deepEqual(d.blocks.map((b) => b.chartId), d.chartIds);
  }
  const types = new Set(saved.charts.map((c) => c.chart.chartType));
  assert.ok(types.has("vbar") && types.has("donut") && types.has("hbar"), "seeded charts show more than one type");
});

test("client engine mirrors the server aggregation", () => {
  const src = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
  const start = src.indexOf("var CHART_TYPE_LABELS");
  const end = src.indexOf("function chartMeasureLabel", start);
  assert.ok(start !== -1 && end !== -1, "client chart engine present");
  const factory = new Function(
    "CHART_COLORS", "matchSavedFilterClient", "numOf", "TODAY",
    src.slice(start, end) + "\nreturn { normalizeChartCfg, aggregateChartClient, chartDateBucketKey };"
  );
  const numOf = (v) => (typeof v === "number" ? v : v === "" || v == null ? null : Number(String(v).replace(/[$,]/g, "")) || null);
  const match = (item, f) => String(item.vals[f.colId] ?? "").toLowerCase() === String(f.value ?? "").toLowerCase();
  const client = factory(["#111", "#222"], match, numOf, "2026-12-12");
  const items = rows.map((r) => ({ vals: r.values, raws: r.raws }));
  const c = client.normalizeChartCfg({ chartType: "vbar", xCol: "stage", measure: "sum", yCol: "value", groupCol: "owner", sort: "x-asc" });
  const agg = client.aggregateChartClient(items, c, false);
  const server = aggregateChart(rows, cfg({ measure: "sum", yCol: "value", groupCol: "owner", sort: "x-asc" }));
  assert.deepEqual(
    agg.points.map((p) => [p.label, p.values, p.total]),
    server.points.map((p) => [p.label, p.values, p.total])
  );
  assert.equal(client.chartDateBucketKey("2026-12-03", "week"), "2026-11-30");
  // The five chart types and the settings panel are wired in the client.
  for (const marker of ['"chart", "Chart"', "chartSettingsFlow", "renderDashboardsPage", "visibleDashboards", "You do not have access to this chart"]) {
    assert.ok(src.includes(marker), "client carries " + marker);
  }
  assert.ok(!src.includes("cbSave"), "the old chart builder form is gone");
});

// ---------------------------------------------------------------------------
// Live Postgres: migration, persistence, server guard
// ---------------------------------------------------------------------------
const { applyMigrations, createScratchDb, findLivePostgres, scratchDbUrl } = await import("./test-db.mjs");
const found = await findLivePostgres();
const live = found !== null;
if (!live) console.log("reporting-dashboards: no live Postgres reachable; live tests skipped.");
const dbName = live ? await createScratchDb(found.admin, "actus_reporting_test") : null;
let db = null;
let closeDb = null;
if (live) {
  process.env.DATABASE_URL = scratchDbUrl(found.url, dbName);
  await applyMigrations(process.env.DATABASE_URL, (msg) => console.log("reporting-dashboards: " + msg));
  const dbMod = await import("../src/lib/db.ts");
  db = dbMod.getDb();
  closeDb = dbMod.closeDb;
}
test.after(async () => {
  if (!live) return;
  if (closeDb) await closeDb();
  await found.admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  await found.admin.end();
});
const liveTest = live ? test : test.skip;

liveTest("dashboard CRUD, blocks, and entity persist through loadDashboards", async () => {
  const { loadDashboards } = await import("../src/lib/saved-search.ts");
  await db.prepare(
    "INSERT INTO dashboard_layouts (id, name, owner, chart_ids, position, entity, blocks) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run("dbtest1", "Weekly numbers", "Ada Example", JSON.stringify(["ch1"]), 0, "Entity 8",
    JSON.stringify([{ id: "blk1", chartId: "ch1", size: "large" }]));
  await db.prepare(
    "INSERT INTO dashboard_layouts (id, name, owner, chart_ids, position) VALUES (?, ?, ?, ?, ?)"
  ).run("dbtest2", "Legacy shared", "Ada Example", JSON.stringify(["ch2", "ch3"]), 1);
  let layouts = await loadDashboards(db);
  const mine = layouts.find((l) => l.id === "dbtest1");
  assert.equal(mine.entity, "Entity 8");
  assert.deepEqual(mine.blocks, [{ id: "blk1", chartId: "ch1", size: "large" }]);
  assert.deepEqual(mine.chartIds, ["ch1"]);
  const legacy = layouts.find((l) => l.id === "dbtest2");
  assert.equal(legacy.entity, null);
  assert.deepEqual(legacy.blocks.map((b) => b.size), ["medium", "medium"]);
  // Rename and resize round trip.
  await db.prepare("UPDATE dashboard_layouts SET name = ?, blocks = ? WHERE id = ?").run(
    "Renamed", JSON.stringify([{ id: "blk1", chartId: "ch1", size: "full" }]), "dbtest1");
  layouts = await loadDashboards(db);
  assert.equal(layouts.find((l) => l.id === "dbtest1").name, "Renamed");
  assert.equal(layouts.find((l) => l.id === "dbtest1").blocks[0].size, "full");
  await db.prepare("DELETE FROM dashboard_layouts WHERE id = ?").run("dbtest1");
  layouts = await loadDashboards(db);
  assert.ok(!layouts.some((l) => l.id === "dbtest1"));
});

liveTest("chart view config persists in view settings", async () => {
  const chart = normalizeChartConfig({ chartType: "line", xCol: "c1", measure: "average", yCol: "c2", dateBucket: "week", cumulative: true });
  await db.prepare(
    "INSERT INTO views (db_key, view_id, name, type, settings, position) VALUES (?, ?, ?, ?, ?, ?)"
  ).run("projects:jobs", "v-chart-test", "Jobs chart", "chart", JSON.stringify({ chart }), 99);
  const row = await db.prepare("SELECT type, settings FROM views WHERE db_key = ? AND view_id = ?").get("projects:jobs", "v-chart-test");
  assert.equal(row.type, "chart");
  assert.deepEqual(normalizeChartConfig(JSON.parse(row.settings).chart), chart);
});

liveTest("server run refuses a chart reading a hidden column", async () => {
  const { runSavedSearch } = await import("../src/lib/saved-search.ts");
  await db.prepare("INSERT INTO seed_dbs (key, module, sub_key, cols) VALUES (?, ?, ?, ?)").run(
    "projects:jobs", "projects", "jobs", JSON.stringify([["Job"], ["Status", "status"], ["Amount", "money"]]));
  await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
    "projects:jobs", "j1", JSON.stringify(["j1", "Fictional job", "Open", 500]), 0);
  const def = {
    dbKey: "projects:jobs", filters: [], groupBy: "c1", metric: "sum:c2", chartType: "bar",
    chart: normalizeChartConfig({ chartType: "vbar", xCol: "c1", measure: "sum", yCol: "c2" }),
  };
  const open = await runSavedSearch(db, def, "2026-12-12", []);
  assert.equal(open.accessDenied, undefined);
  assert.deepEqual(open.groups, [{ label: "Open", value: 500, count: 1 }]);
  const denied = await runSavedSearch(db, def, "2026-12-12", ["c2"]);
  assert.equal(denied.accessDenied, true);
  assert.deepEqual(denied.groups, []);
  assert.equal(denied.total, 0);
});
