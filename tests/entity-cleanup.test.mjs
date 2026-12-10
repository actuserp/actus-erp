// Entity cleanup tests (Dec 10, 2026).
//
// Two layers:
//   1. No-database tests (always run): the public seed ships exactly one
//      Demo entity, and source assertions pin the wiring in place (the
//      Constraints loading state, the switcher resolve, the wizard
//      checkbox, the rename Active fix).
//   2. Live Postgres tests (skipped with a clear note when no Postgres
//      is reachable): rename, add, demo removal with books, the orphan
//      sweep after a bare entity-row delete, and the guard that the
//      working entity is never removed even when it still reads Demo.
//      One seeded scratch database, tests in order: each builds on the
//      entities the previous one left behind.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

// --- No-database tests -----------------------------------------------------

test("public seed ships exactly one Demo entity on first load", () => {
  const seed = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "seed.json"), "utf8"));
  const ents = seed["users:entities"];
  assert.ok(ents, "users:entities exists in the public seed");
  assert.equal(ents.rows.length, 1, "exactly one first-load entity");
  const row = ents.rows[0];
  assert.equal(row[0], "ent1");
  assert.equal(row[1], "Entity 1");
  assert.equal(row[2], "Demo Company");
  assert.equal(row[8], "Demo");
});

test("constraints page shows a loading state on first load", () => {
  const src = fs.readFileSync(path.join(root, "src", "app", "constraints", "page.tsx"), "utf8");
  assert.ok(src.includes("Checking the business data"), "loading line renders while the verdict loads");
  assert.ok(src.includes("useState(true)"), "loading starts true so the first paint is not blank");
});

test("entity switcher resolves a deleted active entity", () => {
  const src = fs.readFileSync(path.join(root, "src", "app", "erp", "crm-app.js"), "utf8");
  assert.ok(src.includes("function resolveActiveEntity()"), "resolve helper exists");
  assert.ok(src.includes("resolveActiveEntity();"), "resolve is called");
});

test("wizard step 3 wires the remove-demo checkbox", () => {
  const src = fs.readFileSync(path.join(root, "src", "app", "onboarding", "Wizard.tsx"), "utf8");
  assert.ok(
    src.includes('post("apply-start", { choice: startChoice, removeDemos })'),
    "apply-start sends removeDemos"
  );
  assert.ok(src.includes("Remove the pre-loaded demo companies"), "checkbox names what is removed");
});

test("renameWorkingEntity marks the business Active", () => {
  const src = fs.readFileSync(path.join(root, "src", "lib", "company-onboarding.ts"), "utf8");
  assert.ok(src.includes('cells[8] = "Active"'), "rename sets the status Active");
});

// --- Live Postgres tests ---------------------------------------------------

import { applyMigrations, createScratchDb, findLivePostgres, scratchDbUrl } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
if (!live) {
  console.log(
    "entity-cleanup: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; live entity tests skipped."
  );
}

const dbName = live ? await createScratchDb(admin, "actus_entity_cleanup_test") : null;
let liveDb = null;
let closeDb = null;

if (live) {
  const scratchUrl = scratchDbUrl(adminUrl, dbName);
  process.env.DATABASE_URL = scratchUrl;
  await applyMigrations(scratchUrl, (msg) => console.log("entity-cleanup: " + msg));
  const dbMod = await import("../src/lib/db.ts");
  liveDb = dbMod.getDb();
  closeDb = dbMod.closeDb;
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(liveDb);
  await closeDb();
  liveDb = dbMod.getDb();
}

test.after(async () => {
  if (!live) return;
  if (closeDb) await closeDb();
  await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  await admin.end();
});

const liveTest = live ? test : test.skip;

async function entityRows(db) {
  const rows = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:entities' ORDER BY position ASC").all();
  return rows.map((r) => JSON.parse(r.cells));
}

async function coaCount(db, tag) {
  const cols = await db.prepare("SELECT cols FROM seed_dbs WHERE key = 'accounting:chart-of-accounts'").get();
  const labels = JSON.parse(cols.cols);
  const ei = labels.findIndex((c) => c[0] === "Entity");
  const rows = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = 'accounting:chart-of-accounts'").all();
  return rows.filter((r) => String(JSON.parse(r.cells)[ei + 1]) === tag).length;
}

async function accessFor(db, user) {
  const rows = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:entity-access'").all();
  const row = rows.map((r) => JSON.parse(r.cells)).find((c) => String(c[1]) === user);
  if (!row) return null;
  return {
    allowed: String(row[2] || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    def: String(row[3] || ""),
  };
}

liveTest("renameWorkingEntity marks the business Active", async () => {
  const { renameWorkingEntity, listEntities } = await import("../src/lib/company-onboarding.ts");
  const renamed = await renameWorkingEntity(liveDb, "Acme Corp");
  assert.equal(renamed.tag, "Entity 1");
  assert.equal(renamed.legalName, "Acme Corp");
  assert.equal(renamed.invoicePrefix, "AC-");
  const ents = await listEntities(liveDb);
  const e1 = ents.find((e) => e.tag === "Entity 1");
  assert.equal(e1.status, "Active", "the renamed business is no longer a demo");
});

liveTest("createEntity adds an entity with a chart copy and access", async () => {
  const { createEntity, listEntities } = await import("../src/lib/company-onboarding.ts");
  const actus = await createEntity(liveDb, "Demo Admin", "Actus ERP", "Active");
  assert.equal(actus.tag, "Entity 2");
  assert.equal(actus.status, "Active");
  assert.ok(actus.chartRows > 0, "a chart of accounts was copied");
  assert.equal(await coaCount(liveDb, "Entity 2"), actus.chartRows);
  const acc = await accessFor(liveDb, "Demo Admin");
  assert.ok(acc && acc.allowed.includes("Entity 2"), "the admin can access the new entity");
  const demo = await createEntity(liveDb, "Demo Admin", "Demo Company", "Demo");
  assert.equal(demo.tag, "Entity 3");
  assert.equal(demo.status, "Demo");
  const ents = await listEntities(liveDb);
  assert.equal(ents.length, 3);
});

liveTest("removeDemoEntities removes demo entities, their books, and repairs access", async () => {
  const { removeDemoEntities, listEntities } = await import("../src/lib/company-onboarding.ts");
  const { loadVerticalDemo } = await import("../src/lib/demo-loader.ts");
  const loaded = await loadVerticalDemo(liveDb, liveDb, "agency", { user: "Demo Admin" });
  assert.equal(loaded.entityTag, "Entity 4");
  assert.ok((await coaCount(liveDb, "Entity 4")) > 0, "the demo entity has a chart copy");
  const removed = await removeDemoEntities(liveDb, liveDb);
  assert.deepEqual(removed.entities.sort(), ["Entity 3", "Entity 4"]);
  assert.ok(removed.books > 0, "the demo chart copies were removed");
  const ents = await listEntities(liveDb);
  assert.deepEqual(
    ents.map((e) => e.tag),
    ["Entity 1", "Entity 2"]
  );
  assert.equal(await coaCount(liveDb, "Entity 4"), 0, "the demo chart copy is gone");
  assert.ok((await coaCount(liveDb, "Entity 1")) > 0, "the Entity 1 chart template survives");
  const acc = await accessFor(liveDb, "Demo Admin");
  assert.ok(acc && !acc.allowed.includes("Entity 3") && !acc.allowed.includes("Entity 4"), "access no longer names the demos");
});

liveTest("removeDemoEntities sweeps data left behind by a deleted entity row", async () => {
  const { removeDemoEntities, listEntities } = await import("../src/lib/company-onboarding.ts");
  const { loadVerticalDemo } = await import("../src/lib/demo-loader.ts");
  const loaded = await loadVerticalDemo(liveDb, liveDb, "restaurants", { user: "Demo Admin" });
  const tag = loaded.entityTag;
  assert.ok((await coaCount(liveDb, tag)) > 0, "the demo entity has a chart copy");
  // The browser's per-record Delete: the entity row goes, the data stays.
  await liveDb.prepare("DELETE FROM seed_rows WHERE db_key = 'users:entities' AND id = ?").run(loaded.entityId);
  const removed = await removeDemoEntities(liveDb, liveDb);
  assert.deepEqual(removed.entities, [], "no demo entities were left to remove");
  assert.deepEqual(removed.orphans, [tag], "the deleted entity's tag was swept as an orphan");
  assert.ok(removed.orphanRows > 0, "orphaned rows were removed");
  assert.equal(await coaCount(liveDb, tag), 0, "the orphaned chart copy is gone");
  const acc = await accessFor(liveDb, "Demo Admin");
  assert.ok(acc && !acc.allowed.includes(tag), "access no longer names the orphan");
  const ents = await listEntities(liveDb);
  assert.deepEqual(
    ents.map((e) => e.tag),
    ["Entity 1", "Entity 2"]
  );
});

liveTest("removeDemoEntities never removes the working entity, even when it still reads Demo", async () => {
  const { removeDemoEntities, listEntities } = await import("../src/lib/company-onboarding.ts");
  // Simulate the pre-fix rename bug: the business was renamed but kept
  // the Demo status.
  const row = await liveDb.prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:entities' AND id = 'ent1'").get();
  const cells = JSON.parse(row.cells);
  cells[8] = "Demo";
  await liveDb.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = 'users:entities' AND id = 'ent1'").run(JSON.stringify(cells));
  const removed = await removeDemoEntities(liveDb, liveDb);
  assert.deepEqual(removed.entities, [], "the working entity is never a removal target");
  const ents = await listEntities(liveDb);
  assert.equal(ents.length, 2, "both businesses survive");
  assert.equal(ents[0].legalName, "Acme Corp");
  assert.ok((await coaCount(liveDb, "Entity 1")) > 0, "the working entity's books survive");
});
