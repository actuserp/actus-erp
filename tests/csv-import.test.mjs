// Import/export safety (Dec 10, 2026, pre-public four, item 4).
//
// Pure checks (no database): buildImportPreview classifies rows as
// create / duplicate / invalid with line-numbered validation errors,
// and cellValueError enforces the column types. Live checks (scratch
// Postgres when one is reachable, else skipped): the import applies
// only the create rows, records its history with a snapshot, and the
// rollback restores the database exactly. The BPIC import check runs
// only when seed-data-private/ is present.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const { applyImportPreview, buildImportPreview, cellValueError, loadImportContext } = await import("../src/lib/csv-import.ts");
const { getImportHistory, listImportHistory, markImportRolledBack, restoreSnapshot, snapshotDatabase } = await import(
  "../src/lib/import-history.ts"
);
const { privateSeedDir } = await import("../src/lib/health.ts");

// --- Pure: preview ------------------------------------------------------------

const COLUMNS = [
  { id: "c0", label: "Task", type: "text", custom: false },
  { id: "c1", label: "Status", type: "status", custom: false, options: ["To do", "In progress", "Done"] },
  { id: "c2", label: "Due", type: "date", custom: false },
  { id: "c3", label: "Priority", type: "select", custom: false, options: ["Low", "High"] },
];
const MAPPING = { Task: "c0", Status: "c1", Due: "c2", Priority: "c3" };

test("buildImportPreview classifies create, duplicate, invalid and blank rows", () => {
  const csv = [
    "Task,Status,Due,Priority",
    "New task,To do,2026-12-10,High",
    "Existing task,Done,2026-12-09,Low",
    "Bad date,To do,not-a-date,Low",
    "Bad status,Wrong,2026-12-10,Low",
    "new task,To do,2026-12-11,High",
    ",To do,2026-12-10,Low",
  ].join("\n");
  const preview = buildImportPreview(csv, "projects:tasks", COLUMNS, ["Existing task"], MAPPING);
  assert.equal(preview.createCount, 2);
  assert.equal(preview.duplicateCount, 2);
  assert.equal(preview.invalidCount, 2);
  // parseCsv drops blank lines before the preview ever sees them, so
  // the skipped-blank count is 0 here; the preview still counts a
  // blank row as skipped if one reaches it.
  assert.equal(preview.skippedBlank, 0);
  assert.equal(preview.valid, true);
  assert.equal(preview.keyColumn, "Task");
  const byLine = Object.fromEntries(preview.rows.map((r) => [r.line, r]));
  assert.equal(byLine[2].action, "create");
  assert.equal(byLine[3].action, "duplicate");
  assert.equal(byLine[4].action, "invalid");
  assert.equal(byLine[4].errors[0].field, "Due");
  assert.match(byLine[4].errors[0].message, /date/);
  assert.equal(byLine[5].action, "invalid");
  assert.equal(byLine[5].errors[0].field, "Status");
  assert.match(byLine[5].errors[0].message, /one of/);
  assert.equal(byLine[6].action, "duplicate", "dedupe is case-insensitive, including within the file");
  assert.equal(byLine[7].action, "create", "a row with no first-column value cannot be matched, so it is created");
});

test("buildImportPreview is invalid when nothing would be created", () => {
  const csv = ["Task,Status,Due,Priority", "Existing task,Done,2026-12-09,Low"].join("\n");
  const preview = buildImportPreview(csv, "projects:tasks", COLUMNS, ["Existing task"], MAPPING);
  assert.equal(preview.createCount, 0);
  assert.equal(preview.duplicateCount, 1);
  assert.equal(preview.valid, false);
});

test("cellValueError enforces number, date, checkbox and option types", () => {
  assert.equal(cellValueError("number", "12"), null);
  assert.equal(cellValueError("number", "$1,200.50"), null);
  assert.ok(cellValueError("number", "abc"));
  assert.equal(cellValueError("date", "2026-12-10"), null);
  assert.ok(cellValueError("date", "2026-02-30"), "February 30 is not a real date");
  assert.ok(cellValueError("date", "12/10/2026"));
  assert.equal(cellValueError("checkbox", "true"), null);
  assert.ok(cellValueError("checkbox", "yes"));
  assert.equal(cellValueError("status", "To do", ["To do", "Done"]), null);
  assert.ok(cellValueError("status", "Wrong", ["To do", "Done"]));
  assert.equal(cellValueError("status", "Anything", undefined), null, "no stored options means any value is allowed");
  assert.equal(cellValueError("text", ""), null, "clearing a cell is always allowed");
});

// --- Live Postgres setup ------------------------------------------------------

import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
if (!live) {
  console.log(
    "csv-import: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; live import tests skipped."
  );
}

let dbName = null;
let liveDb = null;
let closeDb = null;

if (live) {
  const scratch = await setupMigratedScratchDb(admin, adminUrl, "actus_csv_test", (m) => console.log("csv-import: " + m));
  dbName = scratch.dbName;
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
  if (dbName) await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  await admin.end();
});

const liveTest = live ? test : test.skip;

async function countRows(db, dbKey) {
  const row = (await db.prepare("SELECT COUNT(*) AS c FROM seed_rows WHERE db_key = ?").get(dbKey));
  return row.c;
}

liveTest("import applies only the create rows and records its history with a snapshot", async () => {
  const dbKey = "projects:tasks";
  // The seeded row count is read live, not hard-coded: the public seed
  // holds 12 projects:tasks rows and the shipped verticals add 10 more,
  // so a fresh seeded scratch database has 22. Asserting the delta
  // keeps the test true when the seed changes.
  const before = await countRows(liveDb, dbKey);
  const ctx = await loadImportContext(liveDb, dbKey);
  assert.ok(ctx, "loadImportContext should find projects:tasks");
  const mapping = {};
  for (const c of ctx.columns) mapping[c.label] = c.id;
  const csv = [
    "Task,Status,Due,Priority,Assigned to,Entity",
    "Smoke import task A,To do,2026-12-10,High,Ron Burgundy,Entity 1",
    "Smoke import task B,To do,2026-12-11,Low,Ron Burgundy,Entity 1",
    "Follow up on the annual maintenance contract,Done,2026-12-07,High,Ron Burgundy,Entity 1",
    "Smoke bad date,To do,not-a-date,High,Ron Burgundy,Entity 1",
  ].join("\n");
  const preview = buildImportPreview(csv, dbKey, ctx.columns, ctx.existingFirstCells, mapping);
  assert.equal(preview.createCount, 2);
  assert.equal(preview.duplicateCount, 1);
  assert.equal(preview.invalidCount, 1);
  const { imported, historyId } = await applyImportPreview(liveDb, dbKey, preview, "Test Runner");
  assert.equal(imported, 2);
  assert.equal(await countRows(liveDb, dbKey), before + 2);
  const history = await getImportHistory(liveDb, historyId);
  assert.ok(history, "history row should exist");
  assert.equal(history.entry.status, "completed");
  assert.equal(history.entry.rowsCreated, 2);
  assert.equal(history.entry.duplicates, 1);
  assert.equal(history.entry.rowsInvalid, 1);
  assert.ok(history.snapshot, "the import must carry a rollback snapshot");
  assert.equal(history.snapshot.rows.length, before, "the snapshot holds the pre-import rows");
  // The snapshot is the undo: restoring it removes exactly the two new rows.
  await restoreSnapshot(liveDb, history.snapshot);
  await markImportRolledBack(liveDb, historyId);
  assert.equal(await countRows(liveDb, dbKey), before);
  const after = await getImportHistory(liveDb, historyId);
  assert.equal(after.entry.status, "rolled-back");
  const list = await listImportHistory(liveDb, dbKey);
  assert.equal(list[0].id, historyId);
});

liveTest("snapshotDatabase captures rows, custom values and metadata", async () => {
  const before = await countRows(liveDb, "projects:tasks");
  const snap = await snapshotDatabase(liveDb, "projects:tasks");
  assert.equal(snap.dbKey, "projects:tasks");
  assert.equal(snap.rows.length, before);
  assert.ok(snap.rows.every((r) => typeof r.id === "string" && Array.isArray(r.cells)));
  assert.equal(snap.meta.length, before);
});

liveTest("import into a BPIC database works with the private bundle present", async () => {
  if (!privateSeedDir()) {
    console.log("csv-import: seed-data-private/ absent, BPIC import check skipped.");
    return;
  }
  const dbKey = "bpic:outreach-tasks";
  assert.equal(await countRows(liveDb, dbKey), 60);
  const ctx = await loadImportContext(liveDb, dbKey);
  assert.ok(ctx, "loadImportContext should find bpic:outreach-tasks");
  const mapping = {};
  for (const c of ctx.columns) mapping[c.label] = c.id;
  const csv = [
    "Task,Status,Action,Company,Due date,Notes,Cover letter",
    "Smoke BPIC outreach,To do,Send connection request,Smoke Company,2026-12-10,,",
  ].join("\n");
  const preview = buildImportPreview(csv, dbKey, ctx.columns, ctx.existingFirstCells, mapping);
  assert.equal(preview.createCount, 1);
  const { imported, historyId } = await applyImportPreview(liveDb, dbKey, preview, "Test Runner");
  assert.equal(imported, 1);
  assert.equal(await countRows(liveDb, dbKey), 61);
  const history = await getImportHistory(liveDb, historyId);
  assert.ok(history.snapshot);
  await restoreSnapshot(liveDb, history.snapshot);
  await markImportRolledBack(liveDb, historyId);
  assert.equal(await countRows(liveDb, dbKey), 60);
});
