// Supply, demand, operations process categories (Dec 12, 2026).
//
// Covers the department default mapping, counts and share for the
// tree summary strip, constrained-side listing and pain ranking on
// the constraints finder, the uncategorized prompt state, charting
// by category, and the seeded demo categories. Live Postgres tests
// prove the ensure and backfill on an existing-install shape:
// idempotent, never overwriting a user-set category, entity scoped.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const cats = await import("../src/lib/process-categories.ts");
const { analyzeConstraintInput, EMPTY_INPUT } = await import("../src/lib/constraints.ts");
const { aggregateChart, normalizeChartConfig } = await import("../src/lib/charting.ts");

test("department mapping: marketing and sales to Demand", () => {
  assert.equal(cats.defaultCategoryFor({ department: "Marketing" }), "Demand");
  assert.equal(cats.defaultCategoryFor({ department: "Sales" }), "Demand");
  assert.equal(cats.defaultCategoryFor({ department: "marketing/advertising" }), "Demand");
});

test("department mapping: fulfilment, production, delivery to Supply", () => {
  assert.equal(cats.defaultCategoryFor({ department: "Fulfilment" }), "Supply");
  assert.equal(cats.defaultCategoryFor({ department: "Production" }), "Supply");
  assert.equal(cats.defaultCategoryFor({ department: "Service delivery" }), "Supply");
});

test("department mapping: admin, finance, HR to Operations", () => {
  assert.equal(cats.defaultCategoryFor({ department: "Admin" }), "Operations");
  assert.equal(cats.defaultCategoryFor({ department: "Finance" }), "Operations");
  assert.equal(cats.defaultCategoryFor({ department: "HR" }), "Operations");
});

test("department wins over title, title is the fallback, unknown is Operations", () => {
  assert.equal(cats.defaultCategoryFor({ department: "Sales", title: "Month-end close" }), "Demand");
  assert.equal(cats.defaultCategoryFor({ title: "New lead follow up" }), "Demand");
  assert.equal(cats.defaultCategoryFor({ title: "Job completion checklist" }), "Supply");
  assert.equal(cats.defaultCategoryFor({ title: "Weekly stock count" }), "Supply");
  assert.equal(cats.defaultCategoryFor({ title: "New hire onboarding" }), "Operations");
  assert.equal(cats.defaultCategoryFor({ title: "Something entirely new" }), "Operations");
  assert.equal(cats.defaultCategoryFor({}), "Operations");
});

const PROCESSES = [
  { id: "wf1", title: "New lead follow up", kind: "workflow", category: "Demand", pain: 42, painLabel: "42 runs", href: "/erp#/workflows/workflows/wf1" },
  { id: "wf8", title: "Quote follow-up nudge", kind: "workflow", category: "Demand", pain: 18, painLabel: "18 runs", href: "/erp#/workflows/workflows/wf8" },
  { id: "pm2", title: "Job delivery", kind: "process tree", category: "Supply", pain: 14, painLabel: "14 steps", href: "/erp#/workflows/process-maps/pm2" },
  { id: "wf3", title: "Job completion checklist", kind: "workflow", category: "Supply", pain: 31, painLabel: "31 runs", href: "/erp#/workflows/workflows/wf3" },
  { id: "wf7", title: "Month-end close", kind: "workflow", category: "Operations", pain: 12, painLabel: "12 runs", href: "/erp#/workflows/workflows/wf7" },
  { id: "wf9", title: "Untagged thing", kind: "workflow", category: "", pain: 3, painLabel: "3 runs", href: "/erp#/workflows/workflows/wf9" },
];

test("counts and share for the summary strip", () => {
  const counts = cats.countCategories(PROCESSES);
  assert.deepEqual(counts, { Demand: 2, Supply: 2, Operations: 1, uncategorized: 1, total: 6 });
  assert.deepEqual(cats.categoryShare(counts), { Demand: 40, Supply: 40, Operations: 20 });
  assert.deepEqual(cats.categoryShare(cats.countCategories([])), { Demand: 0, Supply: 0, Operations: 0 });
});

test("processes on a side rank by pain, most painful first", () => {
  assert.deepEqual(cats.processesOnSide(PROCESSES, "Supply").map((p) => p.id), ["wf3", "pm2"]);
  assert.deepEqual(cats.processesOnSide(PROCESSES, "Demand").map((p) => p.id), ["wf1", "wf8"]);
});

function supplyInput(processes) {
  return {
    ...EMPTY_INPUT,
    deals: [
      { stage: "Proposal", value: 10000, next: "2026-12-12" },
      { stage: "Qualified", value: 5000, next: "2026-12-11" },
      { stage: "Contacted", value: 8000, next: "2026-12-09" },
      { stage: "New lead", value: 4000, next: "2026-12-15" },
    ],
    quotes: [
      { status: "Accepted", total: 10000 },
      { status: "Accepted", total: 5000 },
      { status: "Accepted", total: 8000 },
    ],
    orders: [
      { status: "In production", due: "2026-12-12", total: 10000 },
      { status: "Awaiting parts", due: "2026-12-20", total: 5000 },
      { status: "Delivered", due: "2026-12-05", total: 8000 },
    ],
    invoices: [{ status: "Sent", due: "2026-12-03", owed: 5000 }],
    tickets: [{ status: "Open", priority: "High", due: "2026-12-07" }],
    tasks: [{ status: "In progress", due: "2026-12-08" }],
    processes,
  };
}

test("constraints lists supply processes ranked by pain, operations separately", () => {
  const analysis = analyzeConstraintInput(supplyInput(PROCESSES), "2026-12-12");
  assert.equal(analysis.verdict, "supply");
  assert.deepEqual(analysis.constrainedProcesses.map((p) => p.id), ["wf3", "pm2"]);
  assert.deepEqual(analysis.operationsProcesses.map((p) => p.id), ["wf7"]);
  assert.equal(analysis.categoryCounts.uncategorized, 1);
});

test("uncategorized state: no categories means an empty list and zero counts for the prompt", () => {
  const bare = PROCESSES.map((p) => ({ ...p, category: "" }));
  const analysis = analyzeConstraintInput(supplyInput(bare), "2026-12-12");
  assert.deepEqual(analysis.constrainedProcesses, []);
  assert.deepEqual(analysis.operationsProcesses, []);
  assert.equal(analysis.categoryCounts.Demand + analysis.categoryCounts.Supply + analysis.categoryCounts.Operations, 0);
  const page = fs.readFileSync(path.join(root, "src/app/constraints/page.tsx"), "utf8");
  assert.ok(page.includes("No processes are categorized yet"), "page prompts to categorize");
});

test("category is chartable: count by category through the chart engine", () => {
  const rows = PROCESSES.map((p) => ({ values: { category: p.category }, raws: { category: p.category } }));
  const cfg = normalizeChartConfig({ chartType: "donut", xCol: "category", measure: "count", sort: "x-asc" });
  const out = aggregateChart(rows, cfg);
  const byLabel = Object.fromEntries(out.points.map((p) => [p.label, p.total]));
  assert.equal(byLabel.Demand, 2);
  assert.equal(byLabel.Supply, 2);
  assert.equal(byLabel.Operations, 1);
});

test("seeded demo categories in seed data match the library and touch only workflow databases", () => {
  const cc = JSON.parse(fs.readFileSync(path.join(root, "seed-data/custom-columns.json"), "utf8"));
  for (const dbKey of cats.CATEGORY_DB_KEYS) {
    const col = cc.columns[dbKey].find((c) => c.id === "category");
    assert.ok(col, dbKey + " has a category column");
    assert.equal(col.type, "select");
    assert.deepEqual(col.options.map((o) => o.label), ["Demand", "Supply", "Operations"]);
    assert.deepEqual(cc.values[dbKey].category, cats.SEEDED_PROCESS_CATEGORIES[dbKey]);
  }
  assert.deepEqual(Object.keys(cats.SEEDED_PROCESS_CATEGORIES).sort(), [...cats.CATEGORY_DB_KEYS].sort());
});

test("client carries the legend, strip, and selectors with the same colors", () => {
  const client = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
  for (const name of ["Demand", "Supply", "Operations"]) assert.ok(client.includes('name: "' + name + '"'), name);
  for (const color of ["#0072b2", "#d55e00", "#009e73"]) assert.ok(client.includes(color), color);
  assert.ok(client.includes("categoryStripHtml(dbKey, rows)"), "summary strip on the list pages");
  assert.ok(client.includes('categorySelectHtml("mapCategorySelect"'), "category selector on the tree canvas");
  assert.ok(client.includes('categorySelectHtml("wfCategory"'), "category selector in the workflow builder");
  assert.ok(!/value engines/i.test(client), "no value engines wording in the client");
});

// ---------------------------------------------------------------------------
// Live Postgres: ensure, backfill, edit persistence, entity scoping
// ---------------------------------------------------------------------------
const { applyMigrations, createScratchDb, findLivePostgres, scratchDbUrl } = await import("./test-db.mjs");
const found = await findLivePostgres();
const live = found !== null;
if (!live) console.log("process-categories: no live Postgres reachable; live tests skipped.");
const dbName = live ? await createScratchDb(found.admin, "actus_categories_test") : null;
let db = null;
let closeDb = null;
if (live) {
  process.env.DATABASE_URL = scratchDbUrl(found.url, dbName);
  await applyMigrations(process.env.DATABASE_URL, () => {});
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

liveTest("ensure adds the column and backfills demo categories once, never overwriting", async () => {
  // Existing-install shape: workflow databases and seeded rows exist,
  // no category column yet, and one row already carries a user value
  // in a column the user made themselves under the same id.
  await db.prepare("INSERT INTO seed_dbs (key, module, sub_key, cols) VALUES (?, ?, ?, ?)").run(
    "workflows:workflows", "workflows", "workflows",
    JSON.stringify([["Workflow"], ["Trigger"], ["Runs", "number"], ["Status", "status"], ["Due date", "date"], ["Role"], ["Entity"]]));
  await db.prepare("INSERT INTO seed_dbs (key, module, sub_key, cols) VALUES (?, ?, ?, ?)").run(
    "workflows:process-maps", "workflows", "process-maps",
    JSON.stringify([["Process tree"], ["Steps", "number"], ["Owner"], ["Updated date", "date"], ["Entity"]]));
  const wfRows = [
    ["wf1", "New lead follow up", "New lead", 42, "Active", "2026-12-15", "Sales rep", "Entity 8"],
    ["wf3", "Job completion checklist", "Job done", 31, "Active", "2026-12-15", "Crew lead", "Entity 8"],
    ["wf7", "Month-end close", "Month end", 12, "Active", "2026-12-31", "Bookkeeper", "Entity 8"],
    ["wf-other", "Other entity workflow", "Manual", 5, "Active", "2026-12-15", "Admin", "Entity 2"],
  ];
  for (let i = 0; i < wfRows.length; i++) {
    await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
      "workflows:workflows", wfRows[i][0], JSON.stringify(wfRows[i]), i);
  }
  await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
    "workflows:process-maps", "pm2", JSON.stringify(["pm2", "Job delivery", 14, "Crew lead", "2026-12-10", "Entity 8"]), 0);

  const first = await cats.ensureProcessCategoryColumns(db);
  assert.equal(first.columnsAdded, 2);
  assert.equal(first.valuesBackfilled, 4);

  const second = await cats.ensureProcessCategoryColumns(db);
  assert.deepEqual(second, { columnsAdded: 0, valuesBackfilled: 0 });

  // A user edit persists and a later ensure leaves it alone.
  await db.prepare("UPDATE custom_values SET value = ? WHERE db_key = ? AND col_id = 'category' AND row_id = 'wf1'")
    .run(JSON.stringify("Supply"), "workflows:workflows");
  const third = await cats.ensureProcessCategoryColumns(db);
  assert.deepEqual(third, { columnsAdded: 0, valuesBackfilled: 0 });
  const wf1 = await db.prepare("SELECT value FROM custom_values WHERE db_key = ? AND col_id = 'category' AND row_id = 'wf1'")
    .get("workflows:workflows");
  assert.equal(JSON.parse(wf1.value), "Supply");
});

liveTest("loadCategorizedProcesses is entity scoped and carries pain", async () => {
  const demo = await cats.loadCategorizedProcesses(db, "Entity 8");
  assert.deepEqual(demo.map((p) => p.id).sort(), ["pm2", "wf1", "wf3", "wf7"]);
  const pm2 = demo.find((p) => p.id === "pm2");
  assert.equal(pm2.category, "Supply");
  assert.equal(pm2.pain, 14);
  assert.equal(pm2.painLabel, "14 steps");
  const other = await cats.loadCategorizedProcesses(db, "Entity 2");
  assert.deepEqual(other.map((p) => p.id), ["wf-other"]);
  assert.equal(other[0].category, "");
});
