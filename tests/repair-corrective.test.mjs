// Corrective repair fixture (Dec 12, 2026, second repair).
//
// The first repair failed because it was tested against a fresh seed
// shape. Brendan's live install had a different shape: entities
// 2,5,6,7,8 with Entity 1 deleted, the seeded demo operational rows
// and CRM records deleted by an earlier entity cleanup, older table
// columns without an Entity column, the books preserved and then
// duplicated by the first repair (chart 72 in Demo, bank accounts
// 8 / $104,957), relation cells naming missing records, pipeline and
// role counts zeroed, pay stubs tagged Entity 1, and 56 pooled bank
// feed rows. This fixture rebuilds that shape from the seed and
// proves the corrective repair restores every anchor and count, is
// idempotent, and that a dry run plan matches the applied plan.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const seed = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "seed.json"), "utf8"));
const crmSeed = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "crm.json"), "utf8"));
const customColumns = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "custom-columns.json"), "utf8"));
const verticals = ["agency", "restaurants"].map((slug) =>
  JSON.parse(fs.readFileSync(path.join(root, "seed-data", "verticals", slug + ".json"), "utf8"))
);

const { planSweepRepair, pipelineStats } = await import("../src/lib/data-repair.ts");
const accounting = await import("../src/lib/accounting.ts");

// Tables that carried an Entity column in the older seed (build
// 860c9c2). Every other table's live columns lack Entity, and its
// rows carry no entity cell.
const OLD_ENTITY_TABLES = new Set([
  "sales:quotes-and-proposals", "sales:renewals-and-retainers",
  "accounting:chart-of-accounts", "accounting:journal-entries",
  "accounting:bank-accounts", "accounting:expenses-and-receipts",
  "purchasing:purchase-orders", "purchasing:suppliers-and-vendors",
  "purchasing:products-and-stock", "projects:projects", "projects:jobs",
  "hr:employees", "hr:shift-scheduling", "workflows:process-maps",
  "workflows:workflows", "workflows:sop-library-and-knowledge-base",
  "databases:document-templates", "marketing:content-calendar",
  "marketing:email-campaigns", "marketing:social-media",
  "marketing:ad-management", "projects:tasks", "users:entities",
  "users:sidebar-customization", "website:sites", "website:bookings",
]);
const PRESERVE = new Set([
  "accounting:chart-of-accounts", "accounting:journal-entries",
  "accounting:bank-accounts", "users:entities",
]);

function liveShape() {
  const tables = new Map();
  for (const [key, entry] of Object.entries(seed)) {
    const entityIdx = entry.cols.findIndex((c) => c[0] === "Entity");
    let cols = entry.cols.map((c) => [...c]);
    let rows = entry.rows.map((r) => r.slice());
    // Entity cleanup: Entity 1 rows in Entity-column tables were
    // deleted, except the preserved books.
    if (entityIdx >= 0 && OLD_ENTITY_TABLES.has(key) && !PRESERVE.has(key)) {
      rows = rows.filter((r) => String(r[entityIdx + 1]) !== "Entity 1");
    }
    // Older columns: no Entity column, no entity cell.
    if (entityIdx >= 0 && !OLD_ENTITY_TABLES.has(key)) {
      cols = cols.filter((c) => c[0] !== "Entity");
      rows = rows.map((r) => r.filter((_, i) => i !== entityIdx + 1));
    }
    tables.set(key, { cols, rows: new Map(rows.map((r) => [r[0], r])) });
  }
  // Vertical demo rows were deleted with Entity 1 too: they are simply
  // absent, which is how the seed-only tables above already read.

  // Entities 2,5,6,7,8. Entity 1 deleted, Demo is Entity 8.
  const entities = tables.get("users:entities");
  entities.rows.clear();
  for (const [id, tag, name, status] of [
    ["ent2", "Entity 2", "Business Process Improvement Consultant", "Active"],
    ["ent5", "Entity 5", "Murphy Bed Plans", "Active"],
    ["ent6", "Entity 6", "Actus ERP", "Active"],
    ["ent7", "Entity 7", "Brendan Steele Paddle Company", "Active"],
    ["ent8", "Entity 8", "Demo Company", "Demo"],
  ]) entities.rows.set(id, [id, tag, name, "", "USD", "December 31", "X-", "", status]);

  // Books re-homed to Demo (Dec 11), then duplicated by the first
  // repair: Demo chart copy plus the preserved Entity 1 set retagged
  // Entity 8. Journal entries tagged Entity 8, lines naming the
  // suffixed chart copy.
  const chart = tables.get("accounting:chart-of-accounts");
  const baseChart = [...chart.rows.values()].map((r) => r.slice());
  for (const r of baseChart) {
    const copy = r.slice();
    copy[0] = r[0] + "-ent8";
    copy[5] = "Entity 8";
    chart.rows.set(copy[0], copy);
    const orig = chart.rows.get(r[0]);
    orig[5] = "Entity 8";
  }
  const entries = tables.get("accounting:journal-entries");
  for (const r of entries.rows.values()) r[4] = "Entity 8";
  const lines = tables.get("accounting:journal-lines");
  for (const r of lines.rows.values()) r[3] = r[3] + "-ent8";

  // Bank accounts: the old 8-row set, retagged Entity 8 by the first
  // repair, old balances, every row Active.
  const banks = tables.get("accounting:bank-accounts");
  const oldBanks = [
    ["ba1", "Business checking — Main operating account", 28450],
    ["ba2", "Business savings — Reserve account", 15200],
    ["ba4", "Petty cash — Office petty cash", 240],
    ["ba3", "Payroll account", 12500],
    ["ba6", "Tax reserve account", 8750],
    ["ba7", "Merchant services account", 6320],
    ["ba8", "Operating reserve", 18900],
    ["ba9", "Equipment fund", 14597],
  ];
  banks.rows.clear();
  for (const [id, name, balance] of oldBanks) {
    banks.rows.set(id, [id, name, "Bank", balance, "Active", "Entity 8"]);
  }

  // Pay stubs inserted by the first repair, tagged Entity 1.
  const stubs = tables.get("hr:pay-stubs");
  const stubEntityIdx = stubs.cols.findIndex((c) => c[0] === "Entity");
  assert.equal(stubEntityIdx, -1, "fixture: live pay-stubs columns have no Entity");
  for (const r of stubs.rows.values()) r.push("Entity 1");

  // Pipeline snapshot overwritten with zeros; role counts zeroed the
  // other way (old claims restored here to prove recompute inputs).
  const pipe = tables.get("crm:pipeline-analytics");
  pipe.rows.set("pa1", ["pa1", "December 2026", "0", 0, "0%"]);

  // Entity access: Champ Kind Entity 2 only, Veronica 2 and 5.
  const access = tables.get("users:entity-access");
  access.rows.clear();
  const all = "Entity 2, Entity 5, Entity 6, Entity 7, Entity 8";
  access.rows.set("ea1", ["ea1", "Brendan Steele", all, "Entity 2"]);
  access.rows.set("ea2", ["ea2", "Veronica Corningstone", "Entity 2, Entity 5", "Entity 2"]);
  access.rows.set("ea3", ["ea3", "Brian Fantana", all, "Entity 8"]);
  access.rows.set("ea4", ["ea4", "Brick Tamland", all, "Entity 8"]);
  access.rows.set("ea5", ["ea5", "Champ Kind", "Entity 2", "Entity 2"]);
  access.rows.set("ea6", ["ea6", "Ed Harken", all, "Entity 8"]);

  // Loyalty: older column order puts Member since before Points, so
  // points display under Member since (2328, 1822, and so on live).
  const loyalty = tables.get("crm:loyalty-and-rewards");
  loyalty.cols = [["Customer"], ["Tier", "chip"], ["Member since", "date"], ["Points"]];

  // CRM: only 2 private Entity 2 records survive.
  const crm = new Map([
    ["deals", new Map([["d-priv1", { id: "d-priv1", name: "Private deal", stage: "Qualified", value: 5000, entity: "Entity 2" }]])],
    ["contacts", new Map()],
    ["companies", new Map([["co-priv1", { id: "co-priv1", name: "Private company", entity: "Entity 2" }]])],
  ]);
  return { tables, crm };
}

function bundle() {
  return {
    seed,
    crm: crmSeed,
    verticals,
    customColumns,
    existingCustomValues: new Set(),
    existingCustomCols: new Set(
      Object.entries(customColumns.columns).flatMap(([dbKey, cols]) => cols.map((c) => dbKey + "|" + c.id))
    ),
  };
}

function applyPlan(tables, crm, plan) {
  for (const c of plan.colUpdates) tables.get(c.dbKey).cols = c.cols;
  for (const d of plan.deletes) tables.get(d.dbKey).rows.delete(d.id);
  for (const u of plan.updates) tables.get(u.dbKey).rows.set(u.id, u.cells);
  for (const i of plan.inserts) tables.get(i.dbKey).rows.set(i.id, i.cells);
  for (const u of plan.crmUpdates) crm.get(u.db).set(u.id, u.data);
  for (const i of plan.crmInserts) {
    if (!crm.has(i.db)) crm.set(i.db, new Map());
    crm.get(i.db).set(i.id, i.data);
  }
}

function demoRows(tables, dbKey) {
  const table = tables.get(dbKey);
  const idx = table.cols.findIndex((c) => c[0] === "Entity");
  assert.ok(idx >= 0, dbKey + " has no Entity column after repair");
  return [...table.rows.values()].filter((r) => String(r[idx + 1]) === "Entity 8");
}

test("corrective repair: live-shape fixture restores anchors and counts", () => {
  const { tables, crm } = liveShape();
  // Preconditions: the broken live shape.
  assert.equal(demoRows(tables, "accounting:chart-of-accounts").length, 72);
  assert.equal([...crm.values()].reduce((n, m) => n + m.size, 0), 2);

  const plan = planSweepRepair(tables, crm, bundle());
  assert.ok(plan.restoredRows > 200, "restored rows " + plan.restoredRows);
  assert.equal(plan.restoredCrm, 151, "123 public CRM records plus 28 vertical records");
  assert.ok(plan.relationsBackfilled > 0, "relations backfilled must not be 0");
  assert.equal(plan.chartDuplicatesRemoved, 36);
  assert.equal(plan.bankAccountsRemoved, 5);

  applyPlan(tables, crm, plan);

  // Accounting anchors in Demo.
  const chart = demoRows(tables, "accounting:chart-of-accounts");
  assert.equal(chart.length, 36, "one chart set in Demo");
  const entries = [...tables.get("accounting:journal-entries").rows.values()];
  const lines = [...tables.get("accounting:journal-lines").rows.values()];
  const entriesById = new Map(entries.map((e) => [e[0], e]));
  const tb = accounting.trialBalance(chart, lines, entriesById, "Entity 8");
  assert.equal(Math.round(tb.debits * 100) / 100, 241138.5, "trial balance debits");
  assert.equal(Math.round(tb.credits * 100) / 100, 241138.5, "trial balance credits");
  const pl = accounting.profitAndLoss(chart, lines, entriesById, "2026-12", "Entity 8");
  assert.equal(pl.incomeTotal, 75606, "Dec 2026 income");
  assert.equal(pl.expenseTotal, 2407, "Dec 2026 expenses");
  assert.equal(pl.net, 73199, "Dec 2026 net");
  const bs = accounting.balanceSheet(chart, lines, entriesById, "2026-12", "Entity 8");
  assert.equal(bs.assetTotal, 133489, "balance sheet assets");
  assert.equal(bs.liabilityTotal, 11120, "balance sheet liabilities");
  assert.equal(bs.equityTotal, 122369, "balance sheet equity");
  assert.equal(bs.balanced, true, "balance sheet balanced");

  // Bank accounts: 3 records totaling $72,256.
  const banks = demoRows(tables, "accounting:bank-accounts");
  assert.equal(banks.length, 3, "bank accounts: " + JSON.stringify(banks));
  assert.equal(banks.reduce((s, r) => s + Number(r[3]), 0), 72256);
  assert.deepEqual(banks.map((r) => Number(r[3])).sort((a, b) => b - a), [56816, 15200, 240]);

  // Demo operational data visible.
  for (const dbKey of [
    "projects:projects", "projects:jobs", "projects:tasks", "hr:employees",
    "sales:quotes-and-proposals", "sales:renewals-and-retainers",
    "purchasing:purchase-orders", "purchasing:suppliers-and-vendors",
    "purchasing:products-and-stock", "marketing:content-calendar",
    "marketing:email-campaigns", "marketing:social-media",
    "accounting:expenses-and-receipts",
  ]) {
    assert.ok(demoRows(tables, dbKey).length > 0, dbKey + " has Demo rows");
  }
  const demoCrm = (db) => [...crm.get(db).values()].filter((r) => r.entity === "Entity 8");
  assert.equal(demoCrm("deals").length, 29, "21 public deals plus 8 vertical deals");
  assert.ok(demoCrm("contacts").length >= 76);
  assert.ok(demoCrm("companies").length >= 26);
  // Private records untouched.
  assert.equal(crm.get("deals").get("d-priv1").entity, "Entity 2");
  assert.equal(crm.get("companies").get("co-priv1").entity, "Entity 2");

  // Pipeline recomputed from restored Demo deals.
  const stats = pipelineStats(demoCrm("deals"));
  assert.equal(stats.open, 26);
  assert.equal(stats.value, 266200);
  assert.equal(stats.winRate, "67%");

  // Relation targets exist again.
  assert.equal(crm.get("companies").get("co1").name, "Initech");
  assert.ok(crm.get("contacts").has("c1"));
  assert.ok(tables.get("purchasing:suppliers-and-vendors").rows.has("sv1"));
  assert.ok(tables.get("hr:employees").rows.has("e1"));

  // Pay stubs tagged Entity 8.
  const stubs = tables.get("hr:pay-stubs");
  const stubIdx = stubs.cols.findIndex((c) => c[0] === "Entity");
  assert.ok(stubIdx >= 0);
  for (const r of stubs.rows.values()) assert.equal(r[stubIdx + 1], "Entity 8", "stub " + r[0]);

  // Quote lines and invoice lines reconcile, tax lines included.
  const lineTotal = (dbKey) => {
    const values = customColumns.values[dbKey].linetotal;
    return demoRows(tables, dbKey).reduce((s, r) => s + Number(values[r[0]] || 0), 0);
  };
  assert.equal(demoRows(tables, "sales:quote-lines").length, 30, "22 base lines plus 8 vertical lines for Q-2001 to Q-3002");
  assert.equal(lineTotal("sales:quote-lines"), 78036);
  assert.equal(lineTotal("accounting:invoice-lines"), 75606, "invoice lines match invoices");
  assert.equal(lineTotal("sales:order-lines"), 75606, "order lines match orders");
  const quotes = demoRows(tables, "sales:quotes-and-proposals");
  assert.ok(quotes.length >= 8);

  // Loyalty member-since years plausible.
  const loyalty = tables.get("crm:loyalty-and-rewards");
  const sinceIdx = loyalty.cols.findIndex((c) => c[0] === "Member since");
  for (const r of demoRows(tables, "crm:loyalty-and-rewards")) {
    const year = Number(String(r[sinceIdx + 1]).slice(0, 4));
    assert.ok(year >= 2000 && year <= 2026, "member since " + r[sinceIdx + 1]);
  }

  // Repair must not grant access to additional businesses.
  const access = tables.get("users:entity-access");
  for (const name of ["Champ Kind", "Veronica Corningstone"]) {
    const row = [...access.rows.values()].find((r) => r[1] === name);
    assert.equal(row[2], name === "Champ Kind" ? "Entity 2" : "Entity 2, Entity 5");
  }

  // Accounting rows no longer leak: Demo accounting tables carry the
  // Entity column and Demo rows are tagged Entity 8 only.
  for (const dbKey of ["accounting:invoices-and-payments", "accounting:tax", "accounting:multi-currency", "accounting:vendor-bills"]) {
    const table = tables.get(dbKey);
    const idx = table.cols.findIndex((c) => c[0] === "Entity");
    assert.ok(idx >= 0, dbKey + " Entity column");
    for (const r of table.rows.values()) {
      assert.equal(String(r[idx + 1]), "Entity 8", dbKey + " row " + r[0] + " scoped to Demo");
    }
  }

  // Idempotent: a second plan changes nothing.
  const again = planSweepRepair(tables, crm, bundle());
  assert.equal(again.updates.length, 0, JSON.stringify(again.updates.slice(0, 3)));
  assert.equal(again.inserts.length, 0);
  assert.equal(again.deletes.length, 0);
  assert.equal(again.crmInserts.length, 0);
  assert.equal(again.crmUpdates.length, 0);
  assert.equal(again.colUpdates.length, 0);
});

test("corrective repair: dry run plan predicts the real plan", () => {
  const a = liveShape();
  const b = liveShape();
  const dry = planSweepRepair(a.tables, a.crm, bundle());
  const real = planSweepRepair(b.tables, b.crm, bundle());
  const shape = (p) => ({
    updates: p.updates.length,
    inserts: p.inserts.length,
    deletes: p.deletes.length,
    colUpdates: p.colUpdates.length,
    crmInserts: p.crmInserts.length,
    crmUpdates: p.crmUpdates.length,
    restoredRows: p.restoredRows,
    restoredCrm: p.restoredCrm,
    relationsBackfilled: p.relationsBackfilled,
    chartDuplicatesRemoved: p.chartDuplicatesRemoved,
    bankAccountsRemoved: p.bankAccountsRemoved,
  });
  assert.deepEqual(shape(dry), shape(real));
  // Input untouched by planning (dry run writes nothing).
  assert.equal(demoRows(a.tables, "accounting:chart-of-accounts").length, 72);
});

test("corrective repair: fresh public seed is a no-op", () => {
  const tables = new Map();
  for (const [key, entry] of Object.entries(seed)) {
    tables.set(key, { cols: entry.cols, rows: new Map(entry.rows.map((r) => [r[0], r.slice()])) });
  }
  // Vertical rows as the seeder loads them, tagged Entity 1.
  for (const vertical of verticals) {
    for (const [dbKey, rows] of Object.entries(vertical.seedRows)) {
      if (dbKey === "users:sidebar-customization") continue;
      const table = tables.get(dbKey);
      const entityIdx = table.cols.findIndex((c) => c[0] === "Entity");
      for (const row of rows) {
        const cells = row.slice();
        if (cells.length === table.cols.length && entityIdx >= 0) cells.splice(entityIdx + 1, 0, "Entity 1");
        table.rows.set(cells[0], cells);
      }
    }
  }
  const crm = new Map();
  for (const db of ["deals", "contacts", "companies"]) {
    crm.set(db, new Map(crmSeed[db].records.map((r) => [r.id, { ...r }])));
    for (const vertical of verticals) {
      for (const rec of vertical.crm[db] || []) crm.get(db).set(rec.id, { ...rec });
    }
  }
  const plan = planSweepRepair(tables, crm, bundle());
  assert.equal(plan.updates.length, 0, JSON.stringify(plan.updates.slice(0, 3)));
  assert.equal(plan.inserts.length, 0);
  assert.equal(plan.deletes.length, 0);
  assert.equal(plan.crmInserts.length, 0);
  assert.equal(plan.crmUpdates.length, 0);
  assert.equal(plan.colUpdates.length, 0);
});

// --- Live Postgres: the whole repair on the live shape ---------------------

import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
if (!live) {
  console.log("repair-corrective: no live Postgres reachable; live corrective tests skipped.");
}
let liveDb = null;
let closeDb = null;
let scratchDbName = null;
if (live) {
  const scratch = await setupMigratedScratchDb(found.admin, found.url, "actus_repair_corrective", (m) =>
    console.log("repair-corrective: " + m)
  );
  scratchDbName = scratch.dbName;
  process.env.DATABASE_URL = scratch.url;
  const dbMod = await import("../src/lib/db.ts");
  liveDb = dbMod.getDb();
  closeDb = dbMod.closeDb;
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(liveDb);
}
test.after(async () => {
  if (!live) return;
  if (closeDb) await closeDb();
  if (scratchDbName) await found.admin.query(`DROP DATABASE IF EXISTS "${scratchDbName}"`);
  await found.admin.end();
});
const liveTest = live ? test : test.skip;

liveTest("live: corrective repair on the live shape, dry run first, then idempotent", async () => {
  const { applyDataRepair } = await import("../src/lib/data-repair.ts");
  const { checkSeed } = await import("../src/lib/health.ts");
  const q = async (sql, ...args) => liveDb.prepare(sql).all(...args);
  const one = async (sql, ...args) => liveDb.prepare(sql).get(...args);
  const run = async (sql, ...args) => liveDb.prepare(sql).run(...args);
  const rowsOf = async (dbKey) =>
    (await q("SELECT id, cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC", dbKey)).map((r) => ({
      id: r.id,
      cells: JSON.parse(r.cells),
    }));
  const setCells = async (dbKey, id, cells) =>
    run("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?", JSON.stringify(cells), dbKey, id);

  // Fresh seed: repair is a no-op before we break anything.
  const healthy = await applyDataRepair(liveDb, { actor: "Test", today: "2026-12-12" });
  assert.equal(healthy.changed, false, "fresh seed no-op: " + healthy.summary);

  // Break it into Brendan's live shape.
  const dbs = await q("SELECT key, cols FROM seed_dbs");
  for (const d of dbs) {
    const cols = JSON.parse(d.cols);
    const entityIdx = cols.findIndex((c) => c[0] === "Entity");
    if (entityIdx < 0) continue;
    const rows = await rowsOf(d.key);
    if (OLD_ENTITY_TABLES.has(d.key) && !PRESERVE.has(d.key)) {
      for (const r of rows) {
        if (String(r.cells[entityIdx + 1]) === "Entity 1") {
          await run("DELETE FROM seed_rows WHERE db_key = ? AND id = ?", d.key, r.id);
        }
      }
    } else if (!OLD_ENTITY_TABLES.has(d.key)) {
      const nextCols = cols.filter((c) => c[0] !== "Entity");
      await run("UPDATE seed_dbs SET cols = ? WHERE key = ?", JSON.stringify(nextCols), d.key);
      for (const r of rows) {
        await setCells(d.key, r.id, r.cells.filter((_, i) => i !== entityIdx + 1));
      }
    }
  }
  // Entities 2,5,6,7,8.
  await run("DELETE FROM seed_rows WHERE db_key = 'users:entities'");
  let pos = 0;
  for (const [id, tag, name, status] of [
    ["ent2", "Entity 2", "Business Process Improvement Consultant", "Active"],
    ["ent5", "Entity 5", "Murphy Bed Plans", "Active"],
    ["ent6", "Entity 6", "Actus ERP", "Active"],
    ["ent7", "Entity 7", "Brendan Steele Paddle Company", "Active"],
    ["ent8", "Entity 8", "Demo Company", "Demo"],
  ]) {
    await run(
      "INSERT INTO seed_rows (db_key, id, cells, position) VALUES ('users:entities', ?, ?, ?)",
      id,
      JSON.stringify([id, tag, name, "", "USD", "December 31", "X-", "", status]),
      pos++
    );
  }
  // Chart duplicated in Demo, entries Entity 8, lines on the copy.
  const chartRows = await rowsOf("accounting:chart-of-accounts");
  let chartPos = 1000;
  for (const r of chartRows) {
    const copy = r.cells.slice();
    copy[0] = r.id + "-ent8";
    copy[5] = "Entity 8";
    await run(
      "INSERT INTO seed_rows (db_key, id, cells, position) VALUES ('accounting:chart-of-accounts', ?, ?, ?)",
      copy[0],
      JSON.stringify(copy),
      chartPos++
    );
    const orig = r.cells.slice();
    orig[5] = "Entity 8";
    await setCells("accounting:chart-of-accounts", r.id, orig);
  }
  for (const r of await rowsOf("accounting:journal-entries")) {
    const cells = r.cells.slice();
    cells[4] = "Entity 8";
    await setCells("accounting:journal-entries", r.id, cells);
  }
  for (const r of await rowsOf("accounting:journal-lines")) {
    const cells = r.cells.slice();
    cells[3] = cells[3] + "-ent8";
    await setCells("accounting:journal-lines", r.id, cells);
  }
  // Bank accounts: old 8-row set totaling $104,957.
  await run("DELETE FROM seed_rows WHERE db_key = 'accounting:bank-accounts'");
  const oldBanks = [
    ["ba1", "Business checking — Main operating account", 28450],
    ["ba2", "Business savings — Reserve account", 15200],
    ["ba4", "Petty cash — Office petty cash", 240],
    ["ba3", "Payroll account", 12500],
    ["ba6", "Tax reserve account", 8750],
    ["ba7", "Merchant services account", 6320],
    ["ba8", "Operating reserve", 18900],
    ["ba9", "Equipment fund", 14597],
  ];
  for (let i = 0; i < oldBanks.length; i++) {
    const [id, name, balance] = oldBanks[i];
    await run(
      "INSERT INTO seed_rows (db_key, id, cells, position) VALUES ('accounting:bank-accounts', ?, ?, ?)",
      id,
      JSON.stringify([id, name, "Bank", balance, "Active", "Entity 8"]),
      i
    );
  }
  // CRM emptied except 2 private records.
  await run("DELETE FROM crm_records");
  await run(
    "INSERT INTO crm_records (db, id, data, position) VALUES ('deals', 'd-priv1', ?, 0)",
    JSON.stringify({ id: "d-priv1", name: "Private deal", stage: "Qualified", value: 5000, entity: "Entity 2" })
  );
  await run(
    "INSERT INTO crm_records (db, id, data, position) VALUES ('companies', 'co-priv1', ?, 0)",
    JSON.stringify({ id: "co-priv1", name: "Private company", entity: "Entity 2" })
  );
  // Pipeline zeros, pay stubs Entity 1, entity access partial.
  await setCells("crm:pipeline-analytics", "pa1", ["pa1", "December 2026", "0", 0, "0%"]);
  for (const r of await rowsOf("hr:pay-stubs")) {
    await setCells("hr:pay-stubs", r.id, [...r.cells, "Entity 1"]);
  }
  await run("DELETE FROM seed_rows WHERE db_key = 'users:entity-access'");
  const all = "Entity 2, Entity 5, Entity 6, Entity 7, Entity 8";
  const accessRows = [
    ["ea1", "Brendan Steele", all, "Entity 2"],
    ["ea2", "Veronica Corningstone", "Entity 2, Entity 5", "Entity 2"],
    ["ea3", "Brian Fantana", all, "Entity 8"],
    ["ea4", "Brick Tamland", all, "Entity 8"],
    ["ea5", "Champ Kind", "Entity 2", "Entity 2"],
    ["ea6", "Ed Harken", all, "Entity 8"],
  ];
  for (let i = 0; i < accessRows.length; i++) {
    await run(
      "INSERT INTO seed_rows (db_key, id, cells, position) VALUES ('users:entity-access', ?, ?, ?)",
      accessRows[i][0],
      JSON.stringify(accessRows[i]),
      i
    );
  }
  // 56 pooled bank feed rows, one Plaid connection in Entity 2.
  await run("DELETE FROM bank_feed_txns");
  for (let i = 0; i < 56; i++) {
    await run(
      "INSERT INTO bank_feed_txns (id, bank_account, date, payee, description, amount, status, created_at, source) VALUES (?, 'Checking', '2026-12-01', 'Payee', 'Sandbox', 10, 'Inbox', '2026-12-10', 'plaid')",
      "feed-" + i
    );
  }
  await run(
    "INSERT INTO plaid_connections (id, entity, item_id, encrypted_access_token) VALUES ('pl-entity-2', 'Entity 2', 'item-1', 'encrypted')"
  );

  // Dry run predicts and writes nothing.
  const crmBefore = (await one("SELECT COUNT(*) AS c FROM crm_records")).c;
  const dry = await applyDataRepair(liveDb, { actor: "Test", dryRun: true, today: "2026-12-12" });
  assert.equal(dry.changed, true);
  assert.equal(dry.sweep.restoredCrm, 151, "dry restored CRM: " + dry.summary);
  assert.equal(dry.bankFeed.tagged, 56);
  assert.equal(dry.bankFeed.entity, "Entity 2");
  assert.equal((await one("SELECT COUNT(*) AS c FROM crm_records")).c, crmBefore, "dry run wrote CRM rows");

  const report = await applyDataRepair(liveDb, { actor: "Test", today: "2026-12-12" });
  assert.equal(report.changed, true);
  assert.equal(report.sweep.restoredCrm, dry.sweep.restoredCrm, "dry run predicted CRM restore");
  assert.equal(report.sweep.restoredRows, dry.sweep.restoredRows, "dry run predicted row restore");
  assert.ok(report.sweep.relationsBackfilled > 0);
  assert.equal(report.pipeline.open, 26, "pipeline: " + JSON.stringify(report.pipeline));
  assert.equal(report.pipeline.value, 266200);
  assert.equal(report.pipeline.winRate, "67%");
  assert.equal(report.bankFeed.tagged, 56);

  // Anchors and counts after repair.
  const chart = (await rowsOf("accounting:chart-of-accounts")).map((r) => r.cells).filter((r) => r[5] === "Entity 8");
  assert.equal(chart.length, 36, "demo chart rows");
  const entries = (await rowsOf("accounting:journal-entries")).map((r) => r.cells);
  const lines = (await rowsOf("accounting:journal-lines")).map((r) => r.cells);
  const entriesById = new Map(entries.map((e) => [e[0], e]));
  const tb = accounting.trialBalance(chart, lines, entriesById, "Entity 8");
  assert.equal(Math.round(tb.debits * 100) / 100, 241138.5);
  assert.equal(Math.round(tb.credits * 100) / 100, 241138.5);
  const pl = accounting.profitAndLoss(chart, lines, entriesById, "2026-12", "Entity 8");
  assert.equal(pl.incomeTotal, 75606);
  assert.equal(pl.expenseTotal, 2407);
  assert.equal(pl.net, 73199);
  const bs = accounting.balanceSheet(chart, lines, entriesById, "2026-12", "Entity 8");
  assert.equal(bs.assetTotal, 133489);
  assert.equal(bs.liabilityTotal, 11120);
  assert.equal(bs.equityTotal, 122369);
  assert.equal(bs.balanced, true);
  const banks = await rowsOf("accounting:bank-accounts");
  assert.equal(banks.length, 3, "bank accounts: " + JSON.stringify(banks));
  assert.equal(banks.reduce((s, r) => s + Number(r.cells[3]), 0), 72256);
  assert.equal((await one("SELECT COUNT(*) AS c FROM crm_records")).c, 153);
  assert.equal((await one("SELECT COUNT(*) AS c FROM bank_feed_txns WHERE entity = 'Entity 2'")).c, 56);
  const pipe = await rowsOf("crm:pipeline-analytics");
  const december = pipe.find((r) => r.cells[1] === "December 2026");
  assert.equal(december.cells[2], "26");
  assert.equal(december.cells[3], 266200);
  assert.equal(december.cells[4], "67%");
  assert.equal(december.cells[5], "Entity 8");
  const seedCheck = await checkSeed(liveDb, undefined, path.join(root, "tests", "no-such-private-seed-dir"));
  // Live shape carries extra seeded rows beyond the public seed, so the
  // Dec 19 health rule warns (not a pass) with no action needed.
  assert.equal(seedCheck.status, "warn", seedCheck.detail);
  assert.match(seedCheck.detail, /extra seeded row/);

  // Idempotent.
  const again = await applyDataRepair(liveDb, { actor: "Test", today: "2026-12-12" });
  assert.equal(again.changed, false, "second repair must be a no-op: " + again.summary);
});
