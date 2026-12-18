// Audit Batch 3 (Dec 15, 2026): F06 concurrent transactions, F08
// payroll entity qualification, F10 journal commit after period
// close, plus the Library and Move to Trash collect items.
//
// Live tests use a scratch Postgres seeded with the Demo install and
// a second-business payroll fixture. Pure tests cover the payroll
// status and marker rules and the sidebar wiring.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const payroll = await import("../src/lib/payroll-export.ts");

test("payroll exportable states and exact relation markers", () => {
  assert.equal(payroll.payrollStatusExportable("Approved"), true);
  assert.equal(payroll.payrollStatusExportable("Paid"), true);
  assert.equal(payroll.payrollStatusExportable("In review"), false);
  assert.equal(payroll.payrollStatusExportable("Scheduled"), false);
  assert.equal(payroll.relationMarkerId("@sb:hr:payroll:pay9", "hr:payroll"), "pay9");
  assert.equal(payroll.relationMarkerId("PR-2027-02", "hr:payroll"), null);
  assert.equal(payroll.relationMarkerId("@sb:hr:employees:e1", "hr:payroll"), null);
});

test("Library sidebar opens Widget Library and trash deletes by tab entity", () => {
  const app = read("src/app/erp/crm-app.js");
  assert.match(app, /item\("library", "layers", "Library", "Widget Library", false\)/);
  assert.match(app, /key === "library"[\s\S]{0,400}window\.location\.href = "\/widgets\?entity="/);
  assert.doesNotMatch(app, /key === "library"[\s\S]{0,400}sop-library-and-knowledge-base/);
  assert.match(app, /action: "delete", entity: tab\.entity \|\| state\.activeEntity, id: tab\.id/);
  assert.match(app, /res\.deleted\.id !== tab\.id/);
  const route = read("src/app/api/payroll/route.ts");
  // Both NACHA headers carry the resolved employer legal name.
  assert.equal((route.match(/padRight\(companyName,/g) || []).length, 2);
  assert.match(route, /session\.role !== "Admin" && session\.role !== "Finance"/);
});

import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
if (!live) console.log("audit-batch3: no live Postgres reachable; live tests skipped.");

let scratchDbName = null;
let dbMod = null;
let db = null;
let journal = null;
let period = null;
let tabs = null;

async function colsFor(key) {
  const row = await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(key);
  return JSON.parse(row.cols);
}

async function insertRow(key, id, values) {
  const cols = await colsFor(key);
  const cells = [id, ...cols.map(() => "")];
  for (const [label, value] of Object.entries(values)) {
    const idx = cols.findIndex((c) => c[0] === label);
    assert.ok(idx >= 0, key + " has column " + label);
    cells[idx + 1] = value;
  }
  const pos = await db.prepare("SELECT COALESCE(MAX(position), -1) + 1 AS p FROM seed_rows WHERE db_key = ?").get(key);
  await db
    .prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?) ON CONFLICT (db_key, id) DO UPDATE SET cells = EXCLUDED.cells")
    .run(key, id, JSON.stringify(cells), pos.p);
  return cells;
}

async function deleteRow(key, id) {
  await db.prepare("DELETE FROM seed_rows WHERE db_key = ? AND id = ?").run(key, id);
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

if (live) {
  const scratch = await setupMigratedScratchDb(admin, adminUrl, "actus_batch3", (m) => console.log("batch3: " + m));
  scratchDbName = scratch.dbName;
  process.env.DATABASE_URL = scratch.url;
  dbMod = await import("../src/lib/db.ts");
  db = dbMod.getDb();
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(db);
  journal = await import("../src/lib/journal-posting.ts");
  period = await import("../src/lib/period-close.ts");
  tabs = await import("../src/lib/workspace-tabs.ts");

  // Second business (Entity 2) with its own legal name, plus a
  // same-label pay run and same-name employee in Entity 1.
  await insertRow("users:entities", "ent2", {
    Entity: "Entity 2",
    "Legal name": "Beta Payroll LLC",
    "Base currency": "USD",
    Status: "Active",
  });
  await insertRow("hr:employees", "eB1", {
    Employee: "Sam Sample", Status: "Active", "Bank name": "Test Bank",
    "Routing number": "021000021", "Account number": "B-1001", "Account type": "Checking", Entity: "Entity 2",
  });
  await insertRow("hr:employees", "eB2", {
    Employee: "Bea Beta", Status: "Active", "Bank name": "Test Bank",
    "Routing number": "021000021", "Account number": "B-1002", "Account type": "Savings", Entity: "Entity 2",
  });
  await insertRow("hr:employees", "eA1", {
    Employee: "Sam Sample", Status: "Active", "Bank name": "Test Bank",
    "Routing number": "021000021", "Account number": "A-1001", "Account type": "Checking", Entity: "Entity 1",
  });
  await insertRow("hr:payroll", "payB", {
    "Pay run": "PR-DUP", Period: "Jan 1 to Jan 14", Gross: 3300, Status: "Approved",
    "Pay date": "2027-01-15", Deductions: 300, Net: 3000, Entity: "Entity 2",
  });
  await insertRow("hr:pay-stubs", "psB1", {
    "Pay stub": "PR-DUP - Sam Sample", "Pay run": "@sb:hr:payroll:payB",
    Employee: "@sb:hr:employees:eB1", Gross: 1400, Deductions: 165.44, Net: 1234.56,
    Status: "Approved", Entity: "Entity 2",
  });
  await insertRow("hr:pay-stubs", "psB2", {
    "Pay stub": "PR-DUP - Bea Beta", "Pay run": "@sb:hr:payroll:payB",
    Employee: "@sb:hr:employees:eB2", Gross: 1900, Deductions: 134.56, Net: 1765.44,
    Status: "Approved", Entity: "Entity 2",
  });
  await insertRow("hr:payroll", "payA", {
    "Pay run": "PR-DUP", Period: "Jan 1 to Jan 14", Gross: 999, Status: "Approved",
    "Pay date": "2027-01-15", Deductions: 0, Net: 999, Entity: "Entity 1",
  });
  await insertRow("hr:pay-stubs", "psA1", {
    "Pay stub": "PR-DUP - Sam Sample", "Pay run": "@sb:hr:payroll:payA",
    Employee: "@sb:hr:employees:eA1", Gross: 999, Deductions: 0, Net: 999,
    Status: "Approved", Entity: "Entity 1",
  });
  await payroll.savePayrollOriginator(db, {
    entity: "Entity 2",
    routingNumber: "021000021",
    companyId: "123456789",
    bankName: "Beta Bank",
    bankTestVerifiedAt: "2026-12-15T00:00:00Z",
    bankTestVerifiedBy: "Owner",
    providerName: "Beta Provider",
    providerReviewedAt: "2026-12-15T00:00:00Z",
    providerReviewedBy: "Owner",
  });
}

test.after(async () => {
  if (!live) return;
  if (dbMod) await dbMod.closeDb();
  if (scratchDbName) await admin.query(`DROP DATABASE IF EXISTS "${scratchDbName}"`);
  await admin.end();
});

const liveTest = live ? test : test.skip;
const session = { entities: ["Entity 1", "Entity 2", "Entity 9"] };

liveTest("F06 overlapping transactions: forced error in A leaves zero A rows, B keeps its own", async () => {
  await db.exec("DROP TABLE IF EXISTS batch3_tx");
  await db.exec("CREATE TABLE batch3_tx (id TEXT PRIMARY KEY)");
  const aIn = deferred();
  const bIn = deferred();
  const a = db.withTransaction(async (tx) => {
    await tx.prepare("INSERT INTO batch3_tx (id) VALUES (?)").run("a1");
    aIn.resolve();
    await bIn.promise;
    throw new Error("forced A failure");
  });
  const b = db.withTransaction(async (tx) => {
    await aIn.promise;
    await tx.prepare("INSERT INTO batch3_tx (id) VALUES (?)").run("b1");
    bIn.resolve();
  });
  const aRejected = assert.rejects(a, /forced A failure/);
  await b;
  await aRejected;
  let rows = await db.prepare("SELECT id FROM batch3_tx ORDER BY id").all();
  assert.deepEqual(rows.map((r) => r.id), ["b1"]);

  // Reverse completion order: the later unit fails, the earlier stays.
  const cIn = deferred();
  const dIn = deferred();
  const c = db.withTransaction(async (tx) => {
    await tx.prepare("INSERT INTO batch3_tx (id) VALUES (?)").run("c1");
    cIn.resolve();
    await dIn.promise;
  });
  const d = db.withTransaction(async (tx) => {
    await cIn.promise;
    await tx.prepare("INSERT INTO batch3_tx (id) VALUES (?)").run("d1");
    dIn.resolve();
    throw new Error("forced D failure");
  });
  const dRejected = assert.rejects(d, /forced D failure/);
  await c;
  await dRejected;
  rows = await db.prepare("SELECT id FROM batch3_tx ORDER BY id").all();
  assert.deepEqual(rows.map((r) => r.id), ["b1", "c1"]);

  // Nested units pass the same client through, including a root
  // handle call inside the callback, and roll back together.
  await assert.rejects(
    db.withTransaction(async (tx) => {
      await tx.prepare("INSERT INTO batch3_tx (id) VALUES (?)").run("n1");
      await tx.withTransaction(async (inner) => {
        await inner.prepare("INSERT INTO batch3_tx (id) VALUES (?)").run("n2");
      });
      await db.withTransaction(async (inner) => {
        await inner.prepare("INSERT INTO batch3_tx (id) VALUES (?)").run("n3");
      });
      throw new Error("nested rollback");
    }),
    /nested rollback/
  );
  rows = await db.prepare("SELECT id FROM batch3_tx ORDER BY id").all();
  assert.deepEqual(rows.map((r) => r.id), ["b1", "c1"]);

  const stats = dbMod.getDbPoolStats();
  assert.equal(stats.waiting, 0);
  assert.equal(stats.idle, stats.total, "every checked-out client was released");
  await db.exec("DROP TABLE batch3_tx");
});

liveTest("F08 approved Entity 2 run exports only Entity 2 recipients under the Entity 2 legal name", async () => {
  const out = await payroll.resolvePayrollExport(db, "payB", "nacha", session);
  assert.equal(out.entity, "Entity 2");
  assert.equal(out.companyName, "Beta Payroll LLC");
  assert.deepEqual(
    out.included.map((e) => [e.id, e.cents]),
    [["eB1", 123456], ["eB2", 176544]]
  );
  assert.equal(out.stubTotalCents, 300000);
  assert.equal(out.runNetCents, 300000);
  const csv = payroll.buildProviderCsv({
    runLabel: out.runLabel,
    payDate: out.payDateIso,
    providerName: out.originator.providerName,
    employerLegalName: out.companyName,
    entity: out.entity,
    rows: payroll.selectProviderRows(out.providerStubs),
  });
  assert.match(csv, /Beta Payroll LLC/);
  assert.match(csv, /eB1/);
  assert.match(csv, /1234\.56/);
  assert.doesNotMatch(csv, /eA1|999\.00|Demo Company/);
});

liveTest("F08 in-review, missing config, ambiguous, cross-business, and total mismatch refuse with 409", async () => {
  await insertRow("hr:payroll", "payReview", {
    "Pay run": "PR-REVIEW", Gross: 100, Status: "In review", "Pay date": "2027-01-15",
    Deductions: 0, Net: 100, Entity: "Entity 2",
  });
  await assert.rejects(payroll.resolvePayrollExport(db, "payReview", "provider", session), (e) => e.status === 409 && /In review/.test(e.message));

  await insertRow("hr:payroll", "payNoEmployer", {
    "Pay run": "PR-NOEMP", Gross: 100, Status: "Approved", "Pay date": "2027-01-15",
    Deductions: 0, Net: 100, Entity: "Entity 9",
  });
  await assert.rejects(payroll.resolvePayrollExport(db, "payNoEmployer", "provider", session), (e) => e.status === 409 && /No employer record/.test(e.message));

  // Missing originator configuration refuses the live file.
  await assert.rejects(payroll.resolvePayrollExport(db, "payA", "nacha", session), (e) => e.status === 409 && /export is off/.test(e.message));

  // Label-only stub in the same business is ambiguous.
  await insertRow("hr:pay-stubs", "psLabelOnly", {
    "Pay stub": "label only", "Pay run": "PR-DUP", Employee: "@sb:hr:employees:eB1",
    Gross: 1, Deductions: 0, Net: 1, Status: "Approved", Entity: "Entity 2",
  });
  await assert.rejects(payroll.resolvePayrollExport(db, "payB", "provider", session), (e) => e.status === 409 && /by label/.test(e.message));
  await deleteRow("hr:pay-stubs", "psLabelOnly");

  // Cross-business employee on an Entity 2 run.
  await insertRow("hr:payroll", "payCross", {
    "Pay run": "PR-CROSS", Gross: 100, Status: "Approved", "Pay date": "2027-01-15",
    Deductions: 0, Net: 100, Entity: "Entity 2",
  });
  await insertRow("hr:pay-stubs", "psCross", {
    "Pay stub": "cross", "Pay run": "@sb:hr:payroll:payCross", Employee: "@sb:hr:employees:eA1",
    Gross: 100, Deductions: 0, Net: 100, Status: "Approved", Entity: "Entity 2",
  });
  await assert.rejects(payroll.resolvePayrollExport(db, "payCross", "provider", session), (e) => e.status === 409 && /employee of Entity 1/.test(e.message));

  // Name-only employee reference.
  await insertRow("hr:pay-stubs", "psCross", {
    "Pay stub": "cross", "Pay run": "@sb:hr:payroll:payCross", Employee: "Sam Sample",
    Gross: 100, Deductions: 0, Net: 100, Status: "Approved", Entity: "Entity 2",
  });
  await assert.rejects(payroll.resolvePayrollExport(db, "payCross", "provider", session), (e) => e.status === 409 && /by name/.test(e.message));

  // Stub total does not equal run net total.
  await insertRow("hr:pay-stubs", "psCross", {
    "Pay stub": "cross", "Pay run": "@sb:hr:payroll:payCross", Employee: "@sb:hr:employees:eB1",
    Gross: 90, Deductions: 0, Net: 90, Status: "Approved", Entity: "Entity 2",
  });
  await assert.rejects(payroll.resolvePayrollExport(db, "payCross", "provider", session), (e) => e.status === 409 && /stubs total/.test(e.message));
});

liveTest("F10 close first: a posting waiting on the business lock is refused with zero rows", async () => {
  const locked = deferred();
  const release = deferred();
  const closer = db.withTransaction(async (tx) => {
    await period.lockPeriodBusiness(tx, "Entity 2");
    locked.resolve();
    await release.promise;
    return period.closePeriod(tx, {
      entity: "Entity 2", periodStart: "2027-03-01", periodEnd: "2027-03-31", actor: "Owner",
    });
  });
  await locked.promise;
  const posting = journal.postJournalEntry(db, {
    date: "2027-03-15",
    memo: "Batch3 close-first probe",
    entity: "Entity 2",
    lines: [
      { accountId: "ac1", debit: 10, credit: 0 },
      { accountId: "ac2", debit: 0, credit: 10 },
    ],
  });
  // Give the posting time to reach the lock, then let the close land.
  await new Promise((r) => setTimeout(r, 150));
  release.resolve();
  await closer;
  await assert.rejects(posting, /period is closed/);
  const rows = await db
    .prepare("SELECT id FROM seed_rows WHERE db_key = 'accounting:journal-entries' AND cells LIKE ?")
    .all("%Batch3 close-first probe%");
  assert.equal(rows.length, 0);
});

liveTest("F10 post first: entry commits before the close, close then lands", async () => {
  const locked = deferred();
  const release = deferred();
  const poster = db.withTransaction(async (tx) => {
    await period.lockPeriodBusiness(tx, "Entity 2");
    locked.resolve();
    await release.promise;
    return journal.postJournalEntry(tx, {
      inTransaction: true,
      date: "2027-04-15",
      memo: "Batch3 post-first probe",
      entity: "Entity 2",
      lines: [
        { accountId: "ac1", debit: 12, credit: 0 },
        { accountId: "ac2", debit: 0, credit: 12 },
      ],
    });
  });
  await locked.promise;
  const closer = period.closePeriod(db, {
    entity: "Entity 2", periodStart: "2027-04-01", periodEnd: "2027-04-30", actor: "Owner",
  });
  await new Promise((r) => setTimeout(r, 150));
  release.resolve();
  const posted = await poster;
  assert.ok(posted.entryId);
  const closed = await closer;
  assert.equal(closed.status, "closed");
  const rows = await db
    .prepare("SELECT id FROM seed_rows WHERE db_key = 'accounting:journal-entries' AND id = ?")
    .all(posted.entryId);
  assert.equal(rows.length, 1);
  // And a later posting into that now-closed period is refused.
  await assert.rejects(
    journal.postJournalEntry(db, {
      date: "2027-04-16",
      memo: "Batch3 after-close probe",
      entity: "Entity 2",
      lines: [
        { accountId: "ac1", debit: 1, credit: 0 },
        { accountId: "ac2", debit: 0, credit: 1 },
      ],
    }),
    /period is closed/
  );
});

liveTest("Move to Trash deletes a Demo Untitled tab and it stays gone", async () => {
  const tab = await tabs.createWorkspaceTab(db, {
    entity: "Entity 1",
    parentKey: "",
    kind: "page",
    label: "Untitled tab",
    icon: "table",
    target: "",
    config: { setup: true, blocks: [{ type: "text", text: "" }] },
    actor: "Owner",
  });
  const out = await tabs.deleteWorkspaceTab(db, "Entity 1", tab.id, "Owner");
  assert.equal(out.deleted.id, tab.id);
  const remaining = (await tabs.listWorkspaceTabs(db)).filter((t) => t.id === tab.id);
  assert.equal(remaining.length, 0);
  await assert.rejects(tabs.deleteWorkspaceTab(db, "Entity 1", tab.id, "Owner"), /does not exist/);
});

liveTest("Move to Trash deletes a legacy Untitled tab stored under the legal name", async () => {
  const tab = await tabs.createWorkspaceTab(db, {
    entity: "Demo Company",
    parentKey: "",
    kind: "page",
    label: "Untitled",
    icon: "table",
    target: "",
    config: { setup: true, blocks: [{ type: "text", text: "" }] },
    actor: "Owner",
  });
  // The sidebar sends the entity tag; the stored row carries the
  // legal name. Delete must still remove exactly this tab.
  const out = await tabs.deleteWorkspaceTab(db, "Entity 1", tab.id, "Owner");
  assert.equal(out.deleted.id, tab.id);
  assert.equal(out.deleted.label, "Untitled");
  const remaining = (await tabs.listWorkspaceTabs(db)).filter((t) => t.id === tab.id);
  assert.equal(remaining.length, 0);
});
