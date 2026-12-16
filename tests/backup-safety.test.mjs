// Backup/restore safety tests (Dec 10, 2026, item 8).
//
// Failure cases for the backup code shipped Dec 10 (src/lib/backup.ts,
// POST /api/backup/restore). Pure checks (no database) cover the
// validation rejections; live checks (scratch Postgres when one is
// reachable, else skipped) prove a failed restore leaves the database
// untouched, a duplicate restore is idempotent, and a restore works
// after every migration has been applied — and fails safely when the
// database is missing one.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const { BACKUP_TABLES, BACKUP_VERSION, backupCounts, currentCounts, exportBackup, restoreBackup, restoreWarnings, validateBackup } =
  await import("../src/lib/backup.ts");
const { expectedSeedCounts, privateSeedDir } = await import("../src/lib/health.ts");

function emptyBackup() {
  const tables = {};
  for (const name of Object.keys(BACKUP_TABLES)) tables[name] = [];
  return { version: BACKUP_VERSION, kind: "actus-backup", exportedAt: "2026-12-10T00:00:00.000Z", tables };
}

function rejected(data, why) {
  const checked = validateBackup(data);
  assert.equal(checked.ok, false, "expected rejection: " + why);
  assert.ok(checked.errors.length > 0, "expected an error message: " + why);
  return checked.errors;
}

// --- Pure: corrupt files ------------------------------------------------------

test("corrupt JSON never reaches validation as a backup", () => {
  // A truncated backup file fails to parse at all; the restore route
  // never sees an object, so it can never mistake one for a backup.
  assert.throws(() => JSON.parse('{"version": 1, "kind": "actus-backup", "tables": {'), SyntaxError);
  assert.throws(() => JSON.parse(""), SyntaxError);
  // Parsed garbage is not an object a backup could be.
  assert.equal(validateBackup(JSON.parse('"not json"')).ok, false);
  assert.equal(validateBackup(JSON.parse("[1, 2, 3]")).ok, false);
  assert.equal(validateBackup(null).ok, false);
});

test("wrong Actus version is refused", () => {
  for (const version of [0, 3, 99]) {
    const errors = rejected({ ...emptyBackup(), version }, "version " + version);
    assert.ok(errors.some((e) => e.includes("version")), errors.join(" | "));
  }
  // The current version still validates, and a legacy v1 file
  // (predating widgets) validates with its omission explicit.
  assert.equal(validateBackup(emptyBackup()).ok, true);
  const legacy = { ...emptyBackup(), version: 1 };
  delete legacy.tables.widget_packages;
  delete legacy.tables.widget_installs;
  delete legacy.tables.widget_data;
  const checkedLegacy = validateBackup(legacy);
  assert.equal(checkedLegacy.ok, true);
  assert.equal(checkedLegacy.data.legacyPreWidget, true);
});

test("a backup missing a table is refused, naming the table", () => {
  // An old-schema backup: one exported before migration 0004 added
  // import_history. It must be refused, not restored with that table
  // silently wiped.
  for (const missing of ["seed_dbs", "seed_rows", "import_history", "crm_records"]) {
    const tables = { ...emptyBackup().tables };
    delete tables[missing];
    const errors = rejected({ ...emptyBackup(), tables }, "missing " + missing);
    assert.ok(errors.some((e) => e.includes(missing)), errors.join(" | "));
  }
});

test("a backup with an extra table, or tables that are not a list, is refused", () => {
  const extra = emptyBackup();
  extra.tables.made_up_table = [];
  rejected(extra, "extra table");
  const notList = emptyBackup();
  notList.tables.seed_rows = { db_key: "x" };
  rejected(notList, "seed_rows not a list");
  const noTables = emptyBackup();
  delete noTables.tables;
  rejected(noTables, "no tables at all");
});

test("entity mismatch warnings name the entity in both directions", () => {
  const current = {
    databases: 196,
    seedRows: 2695,
    crmRecords: 153,
    auditEntries: 8,
    entities: ["Entity 1", "Entity 2"],
    views: 10,
    importHistory: 0,
    totalRows: 3000,
  };
  // A Demo-only backup restored onto a private install removes Entity 2.
  const demoOnly = { ...current, databases: 179, seedRows: 1839, crmRecords: 151, entities: ["Entity 1"] };
  const warnings = restoreWarnings(current, demoOnly);
  assert.ok(warnings.some((w) => w.includes("Entity 2")), warnings.join(" | "));
  // A backup with an entity the install does not have warns the other way.
  const bigger = { ...current, entities: ["Entity 1", "Entity 2", "Entity 9"] };
  assert.ok(restoreWarnings(current, bigger).some((w) => w.includes("Entity 9")));
  // Identical counts and entities warn about nothing.
  assert.deepEqual(restoreWarnings(current, current), []);
});

// --- Live Postgres setup ------------------------------------------------------

import { findLivePostgres, setupMigratedScratchDb, createScratchDb, scratchDbUrl } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
if (!live) {
  console.log(
    "backup-safety: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; live backup-safety tests skipped."
  );
}

let sourceDbName = null;
let targetDbName = null;
let legacyDbName = null;
let dbMod = null;
let liveDb = null;
let closeDb = null;
let sourceUrl = null;
let targetUrl = null;
let legacyUrl = null;

// A scratch database with only migrations 0001-0003 applied: the state
// of an install that has not run migration 0004 (import_history) yet.
// A backup exported from a fully migrated install must fail against
// it, safely, because the import_history table does not exist there.
async function setupLegacyDb() {
  const dbName = await createScratchDb(admin, "actus_backup_legacy");
  const url = scratchDbUrl(adminUrl, dbName);
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const dir = path.join(root, "supabase", "migrations");
    for (const f of ["0001_initial_schema.sql", "0002_login_attempts.sql", "0003_storage.sql"]) {
      const sql = fs.readFileSync(path.join(dir, f), "utf8");
      try {
        await client.query(sql);
      } catch (err) {
        // 0003 needs the storage schema (Supabase); on plain Postgres it
        // fails the same way applyMigrations skips it.
        if (f.startsWith("0003_") && /storage/i.test(err.message)) continue;
        throw err;
      }
    }
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (filename TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())"
    );
    for (const f of ["0001_initial_schema.sql", "0002_login_attempts.sql"]) {
      await client.query("INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING", [f]);
    }
    // Sentinel row in the first table restoreBackup deletes, so a
    // failed restore that rolls back is proven by its survival.
    await client.query(
      "INSERT INTO seed_dbs (key, module, sub_key, cols) VALUES ('sentinel:db', 'sentinel', 'db', '[]'::jsonb)"
    );
  } finally {
    await client.end();
  }
  return { dbName, url };
}

if (live) {
  const source = await setupMigratedScratchDb(admin, adminUrl, "actus_safety_src", (m) => console.log("backup-safety: " + m));
  sourceDbName = source.dbName;
  sourceUrl = source.url;
  const target = await setupMigratedScratchDb(admin, adminUrl, "actus_safety_dst", (m) => console.log("backup-safety: " + m));
  targetDbName = target.dbName;
  targetUrl = target.url;
  const legacy = await setupLegacyDb();
  legacyDbName = legacy.dbName;
  legacyUrl = legacy.url;
  process.env.DATABASE_URL = sourceUrl;
  dbMod = await import("../src/lib/db.ts");
  liveDb = dbMod.getDb();
  closeDb = dbMod.closeDb;
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(liveDb);
}

test.after(async () => {
  if (!live) return;
  if (closeDb) await closeDb();
  for (const name of [sourceDbName, targetDbName, legacyDbName]) {
    if (name) await admin.query(`DROP DATABASE IF EXISTS "${name}"`);
  }
  await admin.end();
});

const liveTest = live ? test : test.skip;

async function switchTo(url) {
  await closeDb();
  process.env.DATABASE_URL = url;
  return dbMod.getDb();
}

// The seeded install's counts in this environment: the Demo-only
// counts (179 / 1,839 / 151) on a public checkout, the combined
// private counts (196 / 2,695 / 153) when seed-data-private/ is
// present, because seedDatabase merges it.
liveTest("duplicate restore is idempotent at the data level", async () => {
  const backup = await exportBackup(liveDb);
  const targetDb = await switchTo(targetUrl);
  await restoreBackup(targetDb, backup);
  const first = await exportBackup(targetDb);
  // Restore the same backup a second time: nothing changes.
  await restoreBackup(targetDb, backup);
  const second = await exportBackup(targetDb);
  assert.deepEqual(second.tables, first.tables);
  // And the restored data matches the backup exactly.
  assert.deepEqual(first.tables, backup.tables);
  await switchTo(sourceUrl);
  liveDb = dbMod.getDb();
});

liveTest("an interrupted restore rolls the database back unchanged", async () => {
  const backup = await exportBackup(liveDb);
  // Two record_meta rows with the same (db_key, row_id) primary key.
  // Validation does not check uniqueness, so the file validates; the
  // second INSERT fails inside the restore transaction.
  const meta = backup.tables.record_meta;
  assert.ok(meta.length > 0, "seeded record_meta must exist");
  const broken = structuredClone(backup);
  broken.tables.record_meta = [...meta, { ...meta[0] }];
  assert.equal(validateBackup(broken).ok, true, "the broken file must still validate (the failure is at the database)");
  const before = await currentCounts(liveDb);
  const sentinel = await liveDb.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get("projects:tasks", backup.tables.seed_rows.find((r) => r.db_key === "projects:tasks").id);
  await assert.rejects(() => restoreBackup(liveDb, broken), /duplicate key|already exists/i);
  const after = await currentCounts(liveDb);
  assert.deepEqual(after, before);
  const sentinelAfter = await liveDb.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get("projects:tasks", backup.tables.seed_rows.find((r) => r.db_key === "projects:tasks").id);
  assert.deepEqual(sentinelAfter, sentinel);
});

liveTest("restoreBackup refuses a backup with a missing table before deleting anything", async () => {
  const backup = await exportBackup(liveDb);
  const stripped = structuredClone(backup);
  delete stripped.tables.seed_rows;
  const before = await currentCounts(liveDb);
  await assert.rejects(() => restoreBackup(liveDb, stripped), /invalid backup/i);
  const after = await currentCounts(liveDb);
  assert.deepEqual(after, before);
});

liveTest("restore into a database missing migration 0004 fails safely", async () => {
  const backup = await exportBackup(liveDb);
  const legacyDb = await switchTo(legacyUrl);
  try {
    const sentinelBefore = await legacyDb.prepare("SELECT key FROM seed_dbs WHERE key = ?").get("sentinel:db");
    assert.ok(sentinelBefore, "sentinel row must exist in the legacy database");
    // The backup expects import_history; the legacy database has no such
    // table, so the restore fails. The transaction rolls back, so the
    // sentinel row (in the first table the restore deletes) survives.
    await assert.rejects(() => restoreBackup(legacyDb, backup));
    const sentinelAfter = await legacyDb.prepare("SELECT key FROM seed_dbs WHERE key = ?").get("sentinel:db");
    assert.deepEqual(sentinelAfter, sentinelBefore);
    // currentCounts tolerates the missing import_history table (it reads
    // as empty), so the legacy database can still be counted and backed
    // up; only the restore refuses it.
    const legacyCounts = await currentCounts(legacyDb);
    assert.equal(legacyCounts.databases, 1, "only the sentinel database must remain");
    assert.equal(legacyCounts.importHistory, 0, "a missing import_history table counts as empty");
    // The legacy database also predates migration 0008, so its
    // esign_envelopes table has no quote_id column. Export must still
    // work there (the column reads as null) so the install can back
    // up first, migrate, then restore.
    const legacyBackup = await exportBackup(legacyDb);
    assert.ok(Array.isArray(legacyBackup.tables.esign_envelopes), "legacy export includes the envelopes table");
    assert.ok(
      legacyBackup.tables.esign_envelopes.every((r) => r.quote_id === null),
      "a pre-0008 database exports quote_id as null"
    );
  } finally {
    // Always switch back, even when an assertion above fails: the next
    // tests share this connection, and a leaked legacy database made
    // them fail with a missing-table error instead of their own result.
    await switchTo(sourceUrl);
    liveDb = dbMod.getDb();
  }
});

liveTest("restore works after every migration is applied", async () => {
  const backup = await exportBackup(liveDb);
  const targetDb = await switchTo(targetUrl);
  await restoreBackup(targetDb, backup);
  const after = await currentCounts(targetDb);
  const counts = backupCounts(backup);
  assert.equal(after.databases, counts.databases);
  assert.equal(after.seedRows, counts.seedRows);
  assert.equal(after.crmRecords, counts.crmRecords);
  const expected = expectedSeedCounts();
  assert.equal(after.databases, expected.databases);
  assert.equal(after.seedRows, expected.seedRows);
  assert.equal(after.crmRecords, expected.crm);
  await switchTo(sourceUrl);
  liveDb = dbMod.getDb();
});

liveTest("an entity-mismatched restore does exactly what it warned", async () => {
  const backup = await exportBackup(liveDb);
  const current = await currentCounts(liveDb);
  const incoming = backupCounts(backup);
  let mismatched;
  let warnedEntity;
  if (privateSeedDir()) {
    // This install has Entity 2 (BPIC). Strip it out of a copy of the
    // backup: the warnings must name Entity 2, and restoring the copy
    // into an empty database must leave no trace of it.
    warnedEntity = "Entity 2";
    mismatched = structuredClone(backup);
    mismatched.tables.seed_dbs = mismatched.tables.seed_dbs.filter((r) => !String(r.key).startsWith("bpic:"));
    mismatched.tables.seed_rows = mismatched.tables.seed_rows.filter(
      (r) => !String(r.db_key).startsWith("bpic:") && !(r.db_key === "users:entities" && Array.isArray(r.cells) && r.cells[1] === "Entity 2")
    );
  } else {
    // Demo-only install: add a fake entity instead. The warnings must
    // name it, and restoring the copy must add it.
    warnedEntity = "Entity 9";
    mismatched = structuredClone(backup);
    mismatched.tables.seed_rows.push({ db_key: "users:entities", id: "ent9", cells: ["ent9", "Entity 9"], position: 99 });
  }
  const mismatchedCounts = backupCounts(mismatched);
  const warnings = restoreWarnings(current, mismatchedCounts);
  assert.ok(warnings.some((w) => w.includes(warnedEntity)), warnings.join(" | "));
  const targetDb = await switchTo(targetUrl);
  await restoreBackup(targetDb, mismatched);
  const after = await currentCounts(targetDb);
  assert.deepEqual(after.entities, mismatchedCounts.entities);
  assert.equal(backupCounts(mismatched).databases, after.databases);
  if (privateSeedDir()) {
    const bpicKeys = (await targetDb.prepare("SELECT key FROM seed_dbs WHERE key LIKE 'bpic:%'").all()).length;
    assert.equal(bpicKeys, 0, "no BPIC databases must survive a Demo-only restore");
  }
  assert.equal(validateBackup(mismatched).ok, true, "the mismatched file is still a valid backup");
  await switchTo(sourceUrl);
  liveDb = dbMod.getDb();
});
