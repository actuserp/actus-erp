// Dec 13, 2026 sweep, slice C regression tests.
// Plaid entity scoping, integration status, audit actor and counts,
// dashboard and report staleness, chart view, and the small items.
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
const { aggregateChart, chartAxisTicks, isActiveChartFilter, normalizeChartConfig, percentShares } = charting;
const { cellValueError } = await import("../src/lib/csv-import.ts");
const { actorName } = await import("../src/lib/audit.ts");

const client = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
const css = fs.readFileSync(path.join(root, "src/app/erp/crm.css"), "utf8");

test("empty chart filter value does not filter, is_empty still does", () => {
  const rows = [
    { values: { stage: "Won" }, raws: { stage: "Won" } },
    { values: { stage: "" }, raws: { stage: "" } },
    { values: { stage: "Open" }, raws: { stage: "Open" } },
  ];
  const base = { chartType: "vbar", xCol: "stage", measure: "count", sort: "x-asc" };
  const empty = aggregateChart(rows, normalizeChartConfig({ ...base, filters: [{ colId: "stage", op: "is", value: "" }] }));
  assert.equal(empty.recordCount, 3);
  const isEmpty = aggregateChart(rows, normalizeChartConfig({ ...base, filters: [{ colId: "stage", op: "is_empty", value: "" }] }));
  assert.equal(isEmpty.recordCount, 1);
  assert.equal(isActiveChartFilter({ colId: "stage", op: "contains", value: "" }), false);
  assert.equal(isActiveChartFilter({ colId: "stage", op: "is_not_empty", value: "" }), true);
});

test("percent shares sum to 100", () => {
  for (const values of [[1, 1, 1], [33, 33, 34], [2, 3, 7, 11], [50, 50], [1]]) {
    const shares = percentShares(values);
    assert.equal(shares.reduce((t, v) => t + v, 0), 100, values.join(","));
  }
  assert.deepEqual(percentShares([0, 0]), [0, 0]);
});

test("axis ticks are unique on small ranges", () => {
  assert.deepEqual(chartAxisTicks(0, 2), [0, 1, 2]);
  const ticks = chartAxisTicks(0, 3);
  assert.equal(new Set(ticks).size, ticks.length);
  const money = chartAxisTicks(0, 266200);
  assert.equal(new Set(money).size, money.length);
  assert.ok(money.every((v, i) => i === 0 || v > money[i - 1]));
  assert.deepEqual(chartAxisTicks(5, 5), [5]);
});

test("email and url validation", () => {
  assert.equal(cellValueError("email", "a@b.com"), null);
  assert.ok(cellValueError("email", "not-an-email"));
  assert.ok(cellValueError("email", "a b@c.com"));
  assert.equal(cellValueError("url", "https://example.com/x"), null);
  assert.equal(cellValueError("url", "example.com"), null);
  assert.ok(cellValueError("url", "not a url"));
  assert.ok(cellValueError("url", "javascript:alert(1)"));
});

test("audit actor credits the signed-in name when no profile row matches", () => {
  assert.equal(actorName(null, "Brendan Steele"), "Brendan Steele");
  assert.equal(actorName({ name: "Kristen Steele" }, "Brendan Steele"), "Kristen Steele");
  assert.ok(actorName(null, ""));
});

test("plaid calls carry the active entity and the panel is entity scoped", () => {
  assert.match(client, /plaidStatus: function \(\) \{ return previewFetch\("\/api\/plaid\/status\?entity="/);
  assert.match(client, /plaidSync: function \(\) \{ return apiCall\("\/api\/plaid\/sync", \{ entity: state\.activeEntity \}\)/);
  assert.match(client, /var plMine = !PLAID\.entity \|\| PLAID\.entity === state\.activeEntity/);
  const state = fs.readFileSync(path.join(root, "src/lib/state.ts"), "utf8");
  assert.match(state, /plaid\.entity = plConn\.entity/);
});

test("integration status derives by app name in both directions", () => {
  assert.match(client, /function integrationStatusFor\(appName\)/);
  assert.match(client, /app === "outlook"/);
  assert.match(client, /calendarSyncConnected\("Google"\) \? "Connected" : "Not connected"/);
  assert.doesNotMatch(client, /row\[0\] === "ca4"/);
  assert.match(client, /function webhookStatusFor\(row\)/);
  // A failed Stripe check is unknown and is never cached as false.
  assert.doesNotMatch(client, /q2cStripeStatus = \{ configured: false/);
});

test("dashboard count and records read the layouts", () => {
  assert.match(client, /dbKey === "reporting:dashboards"\) \{ count = visibleDashboards\(\)\.length; entityCount = count; sharedCount = 0; \}/);
  assert.match(client, /var dashRows = layouts\.map/);
});

test("pipeline by stage is grouped and open only, legacy table chart renders bars", () => {
  assert.match(client, /function pipelineOpenFilters\(def, name\)/);
  assert.match(client, /run\.groups\.map/);
  assert.match(client, /open deals only/);
  const chartHtml = client.slice(client.indexOf("function chartHtml(search)"), client.indexOf("/* Chart settings panel"));
  assert.doesNotMatch(chartHtml, /<table/);
  const seed = JSON.parse(fs.readFileSync(path.join(root, "seed-data/saved-searches.json"), "utf8"));
  const rp2 = seed.reports.find((r) => r.id === "rp2");
  assert.deepEqual(rp2.filters.map((f) => f.value), ["Won", "Lost"]);
  const ch4 = seed.charts.find((c) => c.id === "ch4");
  assert.notEqual(ch4.chartType, "table");
});

test("chart settings keep empty filter rows and the header follows the database", () => {
  assert.match(client, /Empty filter rows stay while editing/);
  assert.match(client, /\$\("modalSub"\)\.textContent = "The chart reads live records from "/);
  assert.match(client, /cfg\.omitZero && v === 0/);
  // Chart save never writes the table sort.
  const bind = client.slice(client.indexOf("function bindChartView"), client.indexOf("function chartCardHtml"));
  assert.doesNotMatch(bind, /SEED_SORT|state\.sort/);
});

test("audit rows are view only and the trail is scoped to the active business newest first", () => {
  assert.match(client, /var audit = key === "users:audit-trail"/);
  assert.match(client, /dbKey === "users:audit-trail"\) \{[\s\S]*?auditEnt\[1\] === state\.activeEntity/);
  const view = fs.readFileSync(path.join(root, "src/lib/audit-view.ts"), "utf8");
  assert.doesNotMatch(view, /LIMIT 5000/);
  assert.match(view, /resolveRecordLabel/);
});

test("column defaults are not written onto existing rows", () => {
  const route = fs.readFileSync(path.join(root, "src/app/api/columns/route.ts"), "utf8");
  assert.doesNotMatch(route, /crmDefaultFor|seedDefaultFor/);
  assert.doesNotMatch(client, /sd\.rows\.forEach\(function \(row\) \{ setSeedCustomValue\(dbKey, sid/);
  // Column order waits for the column save, so no false could-not-save.
  assert.match(client, /api\.addColumn\(dbKey, \{ id: id.*\.then\(function \(res\)/s);
});

test("sidebar badge does not leak on analytics pages and controls wrap", () => {
  assert.match(client, /"crm:pipeline-analytics": true/);
  assert.match(client, /"marketing:marketing-analytics": true/);
  assert.match(css, /\.dash-card-head \{[^}]*flex-wrap: wrap/);
  assert.match(css, /\.bar-track \{[^}]*min-width: 80px/);
});
