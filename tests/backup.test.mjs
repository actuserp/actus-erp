// Backups, basic (Dec 10, 2026, pre-public four, item 2).
//
// Pure checks (no database): validateBackup refuses files that are
// not Actus backups, and restoreWarnings names the entity a
// mismatched backup would remove. Live checks (scratch Postgres when
// one is reachable, else skipped): exportBackup dumps the seeded
// install's counts, and a restore round-trips the data exactly,
// including the private bundle's extra data when it is present.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const {
  BACKUP_TABLES,
  BACKUP_VERSION,
  ENCRYPTED_BACKUP_KIND,
  backupCounts,
  currentCounts,
  decryptBackup,
  encryptBackup,
  exportBackup,
  isEncryptedBackup,
  restoreBackup,
  restoreWarnings,
  validateBackup,
  validateBackupPassphrase,
} = await import("../src/lib/backup.ts");
const { expectedSeedCounts, privateSeedDir } = await import("../src/lib/health.ts");

// --- Pure: validation ---------------------------------------------------------

test("validateBackup accepts a well-formed backup", () => {
  const tables = {};
  for (const name of Object.keys(BACKUP_TABLES)) tables[name] = [];
  const ok = validateBackup({ version: BACKUP_VERSION, kind: "actus-backup", exportedAt: "2026-12-10T00:00:00.000Z", tables });
  assert.equal(ok.ok, true);
});

test("validateBackup refuses files that are not Actus backups", () => {
  const tables = {};
  for (const name of Object.keys(BACKUP_TABLES)) tables[name] = [];
  const base = { version: BACKUP_VERSION, kind: "actus-backup", exportedAt: "2026-12-10T00:00:00.000Z", tables };
  const bad = [
    null,
    "not json",
    { ...base, kind: "other-backup" },
    { ...base, version: 99 },
    { ...base, tables: { ...tables, seed_dbs: undefined } },
    { ...base, tables: { ...tables, seed_rows: [{ db_key: "x" }] } },
    { ...base, tables: { ...tables, seed_rows: [{ db_key: "x", id: "y", cells: [], position: "not-a-number" }] } },
    { ...base, tables: { ...tables, seed_rows: [{ db_key: "x", id: "y", cells: [], position: 0, surprise: 1 }] } },
    { ...base, tables: { ...tables, made_up_table: [] } },
  ];
  for (const b of bad) {
    const checked = validateBackup(b);
    assert.equal(checked.ok, false, "expected rejection for " + JSON.stringify(b)?.slice(0, 80));
    assert.ok(checked.errors.length > 0);
  }
});

test("restoreWarnings names the entity a mismatched backup would remove", () => {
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
  // A Demo-only backup restored onto a private install.
  const demoOnly = { ...current, databases: 179, seedRows: 1839, crmRecords: 151, entities: ["Entity 1"] };
  const warnings = restoreWarnings(current, demoOnly);
  assert.ok(warnings.some((w) => w.includes("Entity 2")), warnings.join(" | "));
  assert.ok(warnings.some((w) => w.includes("179") && w.includes("196")), warnings.join(" | "));
  // A matching backup warns about nothing.
  assert.deepEqual(restoreWarnings(current, current), []);
  // A backup with MORE data warns the other way.
  const bigger = { ...current, databases: 200, entities: ["Entity 1", "Entity 2", "Entity 9"] };
  assert.ok(restoreWarnings(current, bigger).some((w) => w.includes("Entity 9")));
});

test("backupCounts reads the counts out of a backup", () => {
  const tables = {};
  for (const name of Object.keys(BACKUP_TABLES)) tables[name] = [];
  tables.seed_dbs = [
    { key: "users:entities", module: "users", sub_key: "entities", cols: [] },
    { key: "projects:tasks", module: "projects", sub_key: "tasks", cols: [] },
  ];
  tables.seed_rows = [
    { db_key: "users:entities", id: "ent1", cells: ["ent1", "Entity 1"], position: 0 },
    { db_key: "users:entities", id: "ent2", cells: ["ent2", "Entity 2"], position: 1 },
    { db_key: "users:audit-trail", id: "au1", cells: ["au1", "Created", "@dl:d1", "Ron Burgundy", "2026-12-03"], position: 0 },
  ];
  tables.crm_records = [{ db: "deals", id: "d1", data: { id: "d1" }, position: 0 }];
  const counts = backupCounts({ version: 1, kind: "actus-backup", exportedAt: "2026-12-10T00:00:00.000Z", tables });
  assert.equal(counts.databases, 2);
  assert.equal(counts.seedRows, 3);
  assert.equal(counts.crmRecords, 1);
  assert.equal(counts.auditEntries, 1);
  assert.deepEqual(counts.entities, ["Entity 1", "Entity 2"]);
});

// --- Pure: encryption (Dec 10, 2026, item 4) ------------------------------------

function emptyBackup() {
  const tables = {};
  for (const name of Object.keys(BACKUP_TABLES)) tables[name] = [];
  return { version: BACKUP_VERSION, kind: "actus-backup", exportedAt: "2026-12-10T00:00:00.000Z", tables };
}

test("encryptBackup round-trips through decryptBackup with the right passphrase", () => {
  const backup = emptyBackup();
  const envelope = encryptBackup(backup, "correct horse battery", "test-version");
  assert.equal(envelope.kind, ENCRYPTED_BACKUP_KIND);
  assert.equal(envelope.version, 1);
  assert.equal(envelope.exportedAt, backup.exportedAt);
  assert.equal(envelope.actusVersion, "test-version");
  assert.match(envelope.checksum, /^[0-9a-f]{64}$/);
  assert.ok(isEncryptedBackup(envelope));
  assert.equal(isEncryptedBackup(backup), false);
  const decrypted = decryptBackup(envelope, "correct horse battery");
  assert.equal(decrypted.ok, true);
  assert.deepEqual(decrypted.data, backup);
  assert.equal(validateBackup(decrypted.data).ok, true);
});

test("decryptBackup refuses a wrong passphrase, tampered data and a tampered checksum", () => {
  const envelope = encryptBackup(emptyBackup(), "correct horse battery", "test-version");
  const wrong = decryptBackup(envelope, "wrong passphrase");
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /Wrong passphrase/);
  // Tamper with the ciphertext: flip one base64 character.
  const tamperedData = { ...envelope, data: (envelope.data[0] === "A" ? "B" : "A") + envelope.data.slice(1) };
  const tampered = decryptBackup(tamperedData, "correct horse battery");
  assert.equal(tampered.ok, false);
  // Tamper with the checksum: the plaintext decrypts but no longer matches.
  const tamperedChecksum = { ...envelope, checksum: "0".repeat(64) };
  const badChecksum = decryptBackup(tamperedChecksum, "correct horse battery");
  assert.equal(badChecksum.ok, false);
  assert.match(badChecksum.error, /checksum does not match/);
  // A plain backup is not an encrypted backup.
  const plain = decryptBackup(emptyBackup(), "correct horse battery");
  assert.equal(plain.ok, false);
  assert.match(plain.error, /not an encrypted/);
  // An envelope with an unknown version is refused.
  const future = decryptBackup({ ...envelope, version: 99 }, "correct horse battery");
  assert.equal(future.ok, false);
  assert.match(future.error, /Unsupported encrypted backup version/);
});

test("validateBackupPassphrase requires at least 8 characters", () => {
  assert.match(validateBackupPassphrase("short") ?? "", /at least 8/);
  assert.match(validateBackupPassphrase("") ?? "", /at least 8/);
  assert.equal(validateBackupPassphrase("12345678"), null);
  assert.equal(validateBackupPassphrase("a much longer passphrase"), null);
});

// --- Live Postgres setup ------------------------------------------------------

import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
if (!live) {
  console.log(
    "backup: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; live backup tests skipped."
  );
}

let sourceDbName = null;
let targetDbName = null;
let dbMod = null;
let liveDb = null;
let closeDb = null;
let sourceUrl = null;
let targetUrl = null;

if (live) {
  const source = await setupMigratedScratchDb(admin, adminUrl, "actus_backup_src", (m) => console.log("backup: " + m));
  sourceDbName = source.dbName;
  sourceUrl = source.url;
  const target = await setupMigratedScratchDb(admin, adminUrl, "actus_backup_dst", (m) => console.log("backup: " + m));
  targetDbName = target.dbName;
  targetUrl = target.url;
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
  for (const name of [sourceDbName, targetDbName]) {
    if (name) await admin.query(`DROP DATABASE IF EXISTS "${name}"`);
  }
  await admin.end();
});

const liveTest = live ? test : test.skip;

// The seeded install's counts in this environment: the Demo-only
// counts (179 / 1,839 / 151) on a public checkout, the combined
// private counts (196 / 2,695 / 153) when seed-data-private/ is
// present, because seedDatabase merges it.
liveTest("exportBackup dumps the seeded install's counts", async () => {
  const backup = await exportBackup(liveDb);
  const counts = backupCounts(backup);
  const expected = expectedSeedCounts();
  assert.equal(counts.databases, expected.databases);
  assert.equal(counts.seedRows, expected.seedRows);
  assert.equal(counts.crmRecords, expected.crm);
  assert.equal(counts.auditEntries, 8);
  // The export carries every backed-up table, and no other table.
  assert.deepEqual(Object.keys(backup.tables).sort(), Object.keys(BACKUP_TABLES).sort());
  // The backup validates cleanly (it is its own round-trip input).
  assert.equal(validateBackup(backup).ok, true);
  // The seeded audit trail is in the export.
  const trail = backup.tables.seed_rows.filter((r) => r.db_key === "users:audit-trail");
  assert.equal(trail.length, 8);
});

liveTest("exportBackup includes the private bundle's BPIC databases when present", async () => {
  if (!privateSeedDir()) {
    console.log("backup: seed-data-private/ absent, BPIC export check skipped.");
    return;
  }
  const backup = await exportBackup(liveDb);
  const bpicKeys = backup.tables.seed_dbs.map((r) => r.key).filter((k) => k.startsWith("bpic:"));
  assert.equal(bpicKeys.length, 11);
  const bpicRows = backup.tables.seed_rows.filter((r) => r.db_key.startsWith("bpic:"));
  assert.equal(bpicRows.length, 399);
  const entities = backupCounts(backup).entities;
  assert.ok(entities.includes("Entity 2"), entities.join(", "));
});

liveTest("restoreBackup round-trips the data exactly into a fresh database", async () => {
  const backup = await exportBackup(liveDb);
  // Change one row in the backup, so the restore is proven to carry
  // the backup's values and not the target's.
  const taskRow = backup.tables.seed_rows.find((r) => r.db_key === "projects:tasks");
  assert.ok(taskRow, "seeded tasks must exist");
  const cells = [...(taskRow.cells)];
  cells[1] = "Backup round-trip task";
  taskRow.cells = cells;
  // Switch to the target database (migrated, unseeded) and restore.
  await closeDb();
  process.env.DATABASE_URL = targetUrl;
  const targetDb = dbMod.getDb();
  await restoreBackup(targetDb, backup);
  const after = await currentCounts(targetDb);
  const counts = backupCounts(backup);
  assert.equal(after.databases, counts.databases);
  assert.equal(after.seedRows, counts.seedRows);
  assert.equal(after.crmRecords, counts.crmRecords);
  assert.equal(after.auditEntries, counts.auditEntries);
  const restoredTask = (await targetDb
    .prepare("SELECT cells FROM seed_rows WHERE db_key = 'projects:tasks' AND id = ?")
    .get(taskRow.id));
  assert.equal((JSON.parse(restoredTask.cells))[1], "Backup round-trip task");
  // Switch back to the source database for the remaining tests.
  await closeDb();
  process.env.DATABASE_URL = sourceUrl;
  liveDb = dbMod.getDb();
});

liveTest("restoreBackup into the same database is a no-op for the counts", async () => {
  const before = await currentCounts(liveDb);
  const backup = await exportBackup(liveDb);
  await restoreBackup(liveDb, backup);
  const after = await currentCounts(liveDb);
  assert.deepEqual(after, before);
});

liveTest("an encrypted backup round-trips through decrypt and restore", async () => {
  const backup = await exportBackup(liveDb);
  const envelope = encryptBackup(backup, "correct horse battery", "test-version");
  assert.ok(isEncryptedBackup(envelope));
  const decrypted = decryptBackup(envelope, "correct horse battery");
  assert.equal(decrypted.ok, true);
  // Restore the decrypted backup into the target database, then switch
  // back to the source database in a finally so a failure here cannot
  // leak the target connection into the remaining tests.
  await closeDb();
  process.env.DATABASE_URL = targetUrl;
  const targetDb = dbMod.getDb();
  try {
    await restoreBackup(targetDb, decrypted.data);
    const after = await currentCounts(targetDb);
    const counts = backupCounts(backup);
    assert.equal(after.databases, counts.databases);
    assert.equal(after.seedRows, counts.seedRows);
    assert.equal(after.crmRecords, counts.crmRecords);
    assert.equal(after.auditEntries, counts.auditEntries);
  } finally {
    await closeDb();
  process.env.DATABASE_URL = sourceUrl;
    liveDb = dbMod.getDb();
  }
  // The wrong passphrase refuses the same envelope.
  const wrong = decryptBackup(envelope, "not the passphrase");
  assert.equal(wrong.ok, false);
});
