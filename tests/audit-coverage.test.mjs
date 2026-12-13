// Audit-logging completeness (Dec 10, 2026, item 7).
//
// Live checks (scratch Postgres when one is reachable, else skipped):
// every action the coverage pass added logging for produces an audit
// entry: backup download/restore, CSV export/import/rollback, audit
// export, social publishing (manual helper and the scheduler tick
// with a stub publish function), and Stripe payments (a fresh
// recording logs once; a duplicate delivery does not log again).
// The import test runs the real applyImportPreview path, not just
// the helper.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const { listAuditEntries } = await import("../src/lib/audit-view.ts");
const {
  logAuditExported,
  logBackupDownloaded,
  logBackupRestored,
  logCsvExported,
  logCsvImported,
  logImportRolledBack,
  logSocialPublished,
} = await import("../src/lib/audit.ts");

// --- Live Postgres setup ------------------------------------------------------

import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
if (!live) {
  console.log(
    "audit-coverage: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; live audit coverage tests skipped."
  );
}

let dbName = null;
let liveDb = null;
let closeDb = null;

if (live) {
  const scratch = await setupMigratedScratchDb(admin, adminUrl, "actus_audit_coverage", (m) =>
    console.log("audit-coverage: " + m)
  );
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

async function otherEntries() {
  const all = await listAuditEntries(liveDb, { action: "other" }, 5000, 0);
  return all.entries;
}

liveTest("backup download and restore are logged as audit events", async () => {
  const downId = await logBackupDownloaded(liveDb, "Brendan Steele", true, { databases: 179, seedRows: 1839 });
  const restId = await logBackupRestored(
    liveDb,
    "Brendan Steele",
    "2026-12-10T00:00:00.000Z",
    true,
    { databases: 179, seedRows: 1839, crmRecords: 151 }
  );
  assert.ok(downId);
  assert.ok(restId);
  const entries = await otherEntries();
  const down = entries.find((e) => e.id === downId);
  assert.match(down.change, /Downloaded a backup \(encrypted\)/);
  assert.match(down.change, /179 databases/);
  assert.equal(down.by, "Brendan Steele");
  const rest = entries.find((e) => e.id === restId);
  assert.match(rest.change, /Restored a backup from 2026-12-10 \(encrypted\)/);
  assert.match(rest.change, /151 CRM records/);
});

liveTest("CSV export, import, rollback and audit export are logged as audit events", async () => {
  const expId = await logCsvExported(liveDb, "Brendan Steele", "projects:tasks");
  const impId = await logCsvImported(liveDb, "Brendan Steele", "projects:tasks", 3);
  const rollId = await logImportRolledBack(liveDb, "Brendan Steele", "projects:tasks", "CSV import into projects:tasks", 2);
  const auditId = await logAuditExported(liveDb, "Brendan Steele");
  assert.ok(expId && impId && rollId && auditId);
  const entries = await otherEntries();
  const byId = new Map(entries.map((e) => [e.id, e]));
  assert.match(byId.get(expId).change, /Exported Tasks to CSV/);
  assert.match(byId.get(impId).change, /Imported 3 rows into Tasks from CSV/);
  assert.match(byId.get(rollId).change, /Rolled back import/);
  assert.match(byId.get(rollId).change, /2 rows restored/);
  assert.match(byId.get(auditId).change, /Exported the audit log to CSV/);
});

liveTest("a social publish is logged as an audit event", async () => {
  const id = await logSocialPublished(liveDb, "Brendan Steele", "sm1", ["linkedin", "facebook"]);
  assert.ok(id);
  const entries = await otherEntries();
  const found = entries.find((e) => e.id === id);
  assert.match(found.change, /Published a social post to LinkedIn, Facebook/);
  assert.equal(found.record, "Fold-down bed demo at the Harborline workshop", "marker resolves to the record title, not a raw id");
});

liveTest("applyImportPreview logs the import in the audit trail", async () => {
  const { applyImportPreview, buildImportPreview, loadImportContext } = await import("../src/lib/csv-import.ts");
  const dbKey = "projects:tasks";
  const ctx = await loadImportContext(liveDb, dbKey);
  assert.ok(ctx, "loadImportContext should find projects:tasks");
  const titleCol = ctx.columns[0];
  const csv = `${titleCol.label}\nAudit coverage import row\n`;
  const preview = buildImportPreview(csv, dbKey, ctx.columns, ctx.existingFirstCells, { [titleCol.label]: titleCol.id });
  assert.equal(preview.valid, true);
  const { imported } = await applyImportPreview(liveDb, dbKey, preview, "Brendan Steele");
  assert.equal(imported, 1);
  const entries = await otherEntries();
  const found = entries.find((e) => /Imported 1 row into Tasks from CSV/.test(e.change));
  assert.ok(found, "expected an audit entry for the import");
  assert.equal(found.by, "Brendan Steele");
});

liveTest("recordStripePayment logs a fresh payment once, and a duplicate not at all", async () => {
  const { recordStripePayment } = await import("../src/lib/stripe-payments.ts");
  // Seeded invoice in1: $13,696 total, $4,500 paid (pay1 $2,500 +
  // pay2 $2,000), $9,196 owed, Partially paid.
  const first = await recordStripePayment(
    {
      invoiceId: "in1",
      amountCents: 10000,
      stripePaymentId: "pi_test_audit_coverage_1",
      date: "2026-12-10",
      actor: "Stripe",
    },
    liveDb
  );
  assert.equal(first.ok, true);
  assert.equal(first.alreadyRecorded, false);
  const entries = await otherEntries();
  const logged = entries.filter((e) => /Recorded a Stripe payment of \$100\.00 on invoice in1/.test(e.change));
  assert.equal(logged.length, 1, "exactly one audit entry for the fresh payment");
  assert.equal(logged[0].by, "Stripe");
  assert.equal(logged[0].before, "$4500.00 paid");
  assert.equal(logged[0].after, "$4600.00 paid");
  // The same Stripe payment delivered again is a duplicate: no second entry.
  const second = await recordStripePayment(
    {
      invoiceId: "in1",
      amountCents: 10000,
      stripePaymentId: "pi_test_audit_coverage_1",
      date: "2026-12-10",
      actor: "Stripe",
    },
    liveDb
  );
  assert.equal(second.ok, true);
  assert.equal(second.alreadyRecorded, true);
  const after = await otherEntries();
  assert.equal(after.filter((e) => /Recorded a Stripe payment of \$100\.00 on invoice in1/.test(e.change)).length, 1);
});

liveTest("a scheduled social publish is logged in the audit trail", async () => {
  const { checkDueSocialPosts } = await import("../src/lib/social-scheduler.ts");
  // A fake connected LinkedIn account, so the tick does not skip for
  // "no accounts connected".
  await liveDb
    .prepare(
      "INSERT OR IGNORE INTO social_connections (id, network, label, author_type, author_urn, page_id, encrypted_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .run(
      "sc-linkedin-audit-test",
      "linkedin",
      "Test person",
      "person",
      "urn:li:person:test",
      null,
      "test-encrypted-token",
      null,
      "2026-12-10T00:00:00.000Z"
    );
  const cols = JSON.parse(
    (await liveDb.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get("marketing:social-media")).cols
  );
  const cells = ["sm-audit-test"];
  const values = {
    Post: "Audit coverage post",
    "LinkedIn text": "Hello LinkedIn",
    "Facebook text": "",
    Image: "",
    Platform: "LinkedIn",
    Scheduled: "2026-12-10",
    Status: "Scheduled",
    "Published link": "",
    Error: "",
    Entity: "Entity 1",
  };
  for (const [label] of cols) cells.push(values[label] ?? "");
  await liveDb
    .prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)")
    .run("marketing:social-media", "sm-audit-test", JSON.stringify(cells), 100);
  const stubPublish = async (input) => ({
    ok: true,
    links: { linkedin: "https://www.linkedin.com/posts/" + input.rowId },
  });
  const summary = await checkDueSocialPosts({ today: "2026-12-10", publishFn: stubPublish, backoffMs: [0, 0], db: liveDb });
  assert.equal(summary.skippedNoAccounts, false);
  // The seeded trail ships other due Scheduled posts too, so the tick
  // publishes more than just this row; the row under test must be
  // among them.
  assert.ok(summary.published >= 1);
  const row = await liveDb
    .prepare("SELECT cells FROM seed_rows WHERE db_key = 'marketing:social-media' AND id = ?")
    .get("sm-audit-test");
  assert.equal(JSON.parse(row.cells)[7], "Published");
  const entries = await otherEntries();
  const found = entries.find((e) => /Published a social post to LinkedIn/.test(e.change) && e.by === "Scheduler");
  assert.ok(found, "expected a Scheduler audit entry for the published post");
  assert.equal(found.record, "Audit coverage post", "marker resolves to the record title, not a raw id");
});
