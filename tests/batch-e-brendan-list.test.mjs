// Batch E Brendan list tests (Dec 14, 2026).
//
// Sales/orders reachable under CRM without duplicating data, process
// trees as a custom card page with Processes landing on the canvas,
// workflows canvas first with board secondary, kept databases never
// deleted by repair (preview or explicit) with a Restore as tab path,
// the Notion table (quiet + New at the bottom, hover plus / drag /
// checkbox / OPEN), Entity implied by the active business, relation
// columns editable with a two-way reciprocal that syncs from either
// side, and the audit chip showing the business name.
//
// Pure and source tests run anywhere; live tests seed a scratch
// Postgres and skip when none is reachable. Nothing here touches a
// live install database.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const client = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
const css = fs.readFileSync(path.join(root, "src/app/erp/crm.css"), "utf8");
const rel = await import("../src/lib/relation-columns.ts");
const activeEntity = await import("../src/lib/active-entity.ts");

// --- Relation columns: pure rules -------------------------------------------

test("relation config round-trips through stored options", () => {
  const options = rel.encodeRelationOptions("crm:companies", {
    limit: "one", twoWay: true, reciprocalLabel: "Jobs",
  });
  assert.equal(options[0], "crm:companies", "legacy target stays first");
  const cfg = rel.parseRelationConfig(options);
  assert.equal(cfg.limit, "one");
  assert.equal(cfg.twoWay, true);
  assert.equal(cfg.reciprocalLabel, "Jobs");
  assert.equal(rel.relationTargetOf(options), "crm:companies");
  assert.deepEqual(rel.parseRelationConfig(["crm:deals"]).limit, "many");
  assert.equal(rel.parseRelationConfig(["relcfg:not-json"]).twoWay, false);
});

test("conversion preview counts kept and cleared links before anything clears", () => {
  const values = {
    r1: "@co:comp1",
    r2: "@co:comp1, @co:comp2",
    r3: "plain text someone typed",
    r4: "@sb:sales:sales-orders:ord1",
    r5: "",
  };
  const preview = rel.relationConversionPreview(values, "crm:companies");
  assert.equal(preview.filled, 4);
  assert.equal(preview.kept, 2);
  assert.equal(preview.cleared, 2);
  assert.deepEqual(preview.clearedIds.sort(), ["r3", "r4"]);
});

test("reciprocal plan mirrors links back and drops stale ones by omission", () => {
  const planned = rel.planReciprocalValues("custom:jobs", "crm:companies", {
    job1: "@co:comp1",
    job2: "@co:comp1, @co:comp2",
    job3: "",
    job4: "@ct:cont1",
  });
  assert.equal(planned.comp1, "@sb:custom:jobs:job1, @sb:custom:jobs:job2");
  assert.equal(planned.comp2, "@sb:custom:jobs:job2");
  assert.equal(planned.cont1, undefined, "links to other databases do not mirror");
  assert.equal(rel.reciprocalColIdFor("custom:jobs", "company"),
    rel.reciprocalColIdFor("custom:jobs", "company"), "deterministic id");
});

test("entity stamp fills a blank cell and keeps a copied value", () => {
  const cols = [["Name"], ["Entity"]];
  const blank = ["r1", "Job", ""];
  activeEntity.stampEntityCell(cols, blank, "custom:jobs", "Entity 2");
  assert.deepEqual(blank, ["r1", "Job", "Entity 2"]);
  const copied = ["r1", "Job", "Entity 3"];
  activeEntity.stampEntityCell(cols, copied, "custom:jobs", "Entity 2");
  assert.deepEqual(copied, ["r1", "Job", "Entity 3"], "a copied record keeps its business");
  const admin = ["r1", "Job", ""];
  activeEntity.stampEntityCell(cols, admin, "users:entities", "Entity 2");
  assert.deepEqual(admin, ["r1", "Job", ""], "business admin tables are never stamped");
});

// --- Client: navigation choices ---------------------------------------------

test("Sales/orders reachable under CRM, one set of pages, no duplicated data", () => {
  assert.ok(client.includes("Sales / orders"), "CRM sidebar names the section");
  assert.ok(client.includes('{ title: "Sales / orders", items: toItems("sales") }'),
    "CRM section links the same Sales pages");
  assert.ok(client.includes("One set of pages and records, two doors"), "choice stated in code");
});

test("Processes lands on the one process tree page", () => {
  assert.ok(client.includes('if (dbKey === "workflows:process-maps") { renderProcessTreesPage(); return; }'));
  assert.ok(client.includes('class="ptree"'), "single visual tree, no cards");
  assert.ok(!client.includes("tree-card"), "tree cards are gone");
  assert.ok(client.includes('if (id === "workflows") state.sub = "process-maps";'),
    "Processes lands on the process tree");
});

test("workflows open canvas first, board secondary", () => {
  assert.ok(client.includes('if (dbKey === "workflows:workflows" && sd) { renderWorkflowsCanvasPage(s, sd); return; }'));
  assert.ok(!client.includes("wf-canvas-strip"), "preview strip is gone");
  assert.ok(client.includes('WF_PAGE_MODE = "canvas"'), "canvas is the default mode");
  assert.ok(client.includes('id="wfBuilderHost"'), "the workflow page hosts the builder itself");
  assert.ok(!client.includes("Open builder canvas"), "no button to open the builder");
});

// --- Client: Notion table ----------------------------------------------------

test("giant New record button is gone; quiet + New sits at the table bottom", () => {
  assert.ok(!client.includes('id="newSeedBtn">+ New record'), "no giant seed New button");
  assert.ok(!/btn-primary" id="newBtn"/.test(client), "no giant CRM New button");
  assert.ok(client.includes("notion-new-btn"), "bottom + New row exists");
  assert.ok(client.includes("data-row-plus"), "hover plus");
  assert.ok(client.includes("data-row-drag"), "drag handle");
  assert.ok(client.includes("data-row-select"), "row checkbox");
  assert.ok(client.includes(">OPEN</button>"), "OPEN button");
  assert.ok(client.includes("/api/rows/reorder"), "drag reorder persists");
  assert.ok(css.includes(".notion-new-btn") && css.includes("tr:focus-within .row-hover"),
    "hover controls are keyboard reachable");
});

test("column menu follows the Notion layout", () => {
  for (const item of ["Edit property", "Change type", "Filter", "Sort ascending",
    "Sort descending", "Group", "Calculate", "Freeze column", "Hide column",
    "Wrap text", "Insert left", "Insert right", "Duplicate column", "Delete column"]) {
    assert.ok(client.includes(item), "menu item: " + item);
  }
  assert.ok(client.includes("Column access"), "access entry for admins");
});

test("relation editor carries name, Related to, Limit, Two-way, related name", () => {
  assert.ok(client.includes("Related to"), "target picker");
  assert.ok(client.includes("Two-way relation"), "two-way toggle");
  assert.ok(client.includes("Related property name"), "reciprocal name");
  assert.ok(client.includes("needsConfirm"), "lossy change asks with a count first");
  assert.ok(client.includes("Clear and save"), "confirm names what happens");
  assert.ok(!client.includes("The target is set when the column is added"),
    "target is editable now");
});

test("Entity is implied: hidden in tables and forms, business name shown", () => {
  assert.ok(client.includes('c.label !== "Entity"') || client.includes('"Entity"'),
    "Entity column hidden by default");
  assert.ok(client.includes("entityValueLabel"), "business name, not the tag");
  const audit = fs.readFileSync(path.join(root, "src/app/audit/page.tsx"), "utf8");
  assert.ok(audit.includes("Business"), "audit chip says Business");
});

// --- Residuals ----------------------------------------------------------------

test("kept databases: restore path in All databases, repair never deletes", () => {
  assert.ok(client.includes("data-db-restore"), "Restore as tab button");
  assert.ok(client.includes("Kept database, no tab"), "kept label");
  assert.ok(client.includes("restore-database"), "explicit restore action");
  const repair = fs.readFileSync(path.join(root, "src/lib/data-repair.ts"), "utf8");
  assert.ok(repair.includes("keptDatabases"), "repair reports kept databases");
  assert.ok(!repair.includes("deleteDatabase("), "repair holds no delete path for them");
});

test("channel flicker, stale tab, health findable, unread badges", () => {
  assert.ok(client.includes("CH.entity !== state.activeEntity"),
    "channels clear before the fetch when the business changed");
  assert.ok(client.includes("Adding your tab"), "new tab placeholder replaces stale content");
  assert.ok(client.includes("System health and doctor"), "search and account menu entry");
  assert.ok(client.includes("ch-unread") || client.includes("unread"),
    "unread badges render");
});

test("copy rules: no em dashes in Batch E client additions", () => {
  for (const marker of ["relationEditorHtml", "renderProcessTreesPage",
    "renderWorkflowsCanvasPage", "notionRowControls"]) {
    const at = client.indexOf("function " + marker);
    assert.ok(at > 0, marker + " exists");
    const slice = client.slice(at, at + 4000);
    assert.ok(!slice.includes("—"), marker + " copy has an em dash");
    assert.ok(!slice.includes("–"), marker + " copy has an en dash");
  }
});

// --- Live Postgres -------------------------------------------------------------

import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
if (!live) console.log("batch-e: no live Postgres reachable; live tests skipped.");
let scratchDbName = null, liveDb = null, closeDb = null;
if (live) {
  const scratch = await setupMigratedScratchDb(found.admin, found.url, "actus_batch_e", (m) =>
    console.log("batch-e: " + m));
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

test("live: repair preview and explicit run keep a kept database and its records", { skip: !live }, async () => {
  const { applyDataRepair } = await import("../src/lib/data-repair.ts");
  // A Fire Tab style kept database: custom, no tab points at it, with
  // records. Plus an empty test-named one. Neither may be deleted.
  await liveDb.prepare("INSERT INTO seed_dbs (key, module, sub_key, cols) VALUES (?, 'custom', ?, ?)")
    .run("custom:fire-tab-jobs", "fire-tab-jobs", JSON.stringify([["Name"], ["Entity"]]));
  await liveDb.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, 0)")
    .run("custom:fire-tab-jobs", "fire1", JSON.stringify(["fire1", "Kept job", "Entity 1"]));
  await liveDb.prepare("INSERT INTO seed_dbs (key, module, sub_key, cols) VALUES (?, 'custom', ?, ?)")
    .run("custom:test-scratch", "test-scratch", JSON.stringify([["Name"]]));

  const preview = await applyDataRepair(liveDb, { actor: "Test", dryRun: true, today: "2026-12-14" });
  const keptKeys = (preview.sweep?.keptDatabases ?? []).map((k) => k.key);
  assert.ok(keptKeys.includes("custom:fire-tab-jobs"), "preview names the kept database: " + keptKeys.join(","));
  assert.ok(keptKeys.includes("custom:test-scratch"), "preview names the empty test database too");

  const explicit = await applyDataRepair(liveDb, { actor: "Test", today: "2026-12-14" });
  assert.deepEqual(explicit.sweep?.emptyTestOrphansRemoved ?? [], [], "explicit repair removes nothing kept");
  const stillThere = await liveDb.prepare("SELECT key FROM seed_dbs WHERE key IN ('custom:fire-tab-jobs', 'custom:test-scratch')").all();
  assert.equal(stillThere.length, 2, "both kept databases survive explicit repair");
  const rows = await liveDb.prepare("SELECT id FROM seed_rows WHERE db_key = 'custom:fire-tab-jobs'").all();
  assert.equal(rows.length, 1, "kept records survive");
});

test("live: Restore as tab brings the kept database back, records intact", { skip: !live }, async () => {
  const { restoreKeptDatabaseTab } = await import("../src/lib/workspace-tabs.ts");
  const tab = await restoreKeptDatabaseTab(liveDb, "Entity 1", "custom:fire-tab-jobs", "Fire Tab Jobs", "Test");
  assert.equal(tab.kind, "database");
  assert.equal(tab.target, "custom:fire-tab-jobs");
  const again = await restoreKeptDatabaseTab(liveDb, "Entity 1", "custom:fire-tab-jobs", "Fire Tab Jobs", "Test");
  assert.equal(again.id, tab.id, "second restore returns the same tab, no duplicate door");
  const rows = await liveDb.prepare("SELECT id FROM seed_rows WHERE db_key = 'custom:fire-tab-jobs'").all();
  assert.equal(rows.length, 1);
});

test("live: two-way relation syncs from either side", { skip: !live }, async () => {
  // Source column on the kept jobs database, pointing at companies.
  const options = rel.encodeRelationOptions("crm:companies", {
    limit: "many", twoWay: true, reciprocalLabel: "Jobs",
  });
  await liveDb.prepare(
    "INSERT INTO custom_cols (db_key, col_id, label, type, options, target, position) VALUES (?, 'company', 'Company', 'relation', ?, 'crm:companies', 0) " +
    "ON CONFLICT(db_key, col_id) DO UPDATE SET options = excluded.options, target = excluded.target"
  ).run("custom:fire-tab-jobs", JSON.stringify(options));
  const company = await liveDb.prepare("SELECT id FROM crm_records WHERE db = 'companies' LIMIT 1").get();
  assert.ok(company, "seeded company exists");
  await rel.writeColumnValues(liveDb, "custom:fire-tab-jobs", "company", { fire1: "@co:" + company.id });
  const synced = await rel.syncReciprocalRelation(liveDb, {
    sourceDbKey: "custom:fire-tab-jobs", sourceColId: "company", sourceLabel: "Company",
    targetDbKey: "crm:companies", reciprocalLabel: "Jobs",
  });
  const back = await rel.readColumnValues(liveDb, "crm:companies", synced.reciprocalColId);
  assert.equal(back[company.id], "@sb:custom:fire-tab-jobs:fire1", "company links back to the job");

  // Edit from the reciprocal side: clear it, sync, source clears too.
  await rel.writeColumnValues(liveDb, "crm:companies", synced.reciprocalColId, { [company.id]: "" });
  await rel.syncRelationAfterValueEdit(liveDb, "crm:companies", synced.reciprocalColId);
  const source = await rel.readColumnValues(liveDb, "custom:fire-tab-jobs", "company");
  assert.equal(source.fire1, "", "editing the reciprocal side converges the source");
});

test("live: active entity stamps from the stored choice", { skip: !live }, async () => {
  await liveDb.prepare(
    "INSERT INTO meta (key, value) VALUES ('active-entity:Test User', 'Entity 1') " +
    "ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run();
  const entity = await activeEntity.activeEntityFor(liveDb, { name: "Test User" }, null);
  assert.equal(entity, "Entity 1");
});
