// Batch A P0 production readiness (Dec 14, 2026): scorecard IDs
// 17, 35, 52, 53, 80, 82, 84, 85, 88.
//
// Pure tests always run. Live tests use a scratch Postgres (never a
// live database) seeded with the Demo install plus a second business
// fixture, and cover: company isolation on reads and writes, map
// revision/stale/failed-write behavior, MCP default-off plus token
// binding and revocation, AI chat fake-provider payloads for two
// roles in two companies, concurrent journal posting, period close
// with reversal and reopen audit, payroll export gating, and the
// backup recovery rehearsal into a blank target.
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

const company = await import("../src/lib/company-access.ts");
const payroll = await import("../src/lib/payroll-export.ts");
const rehearsal = await import("../src/lib/recovery-rehearsal.ts");

// --- Pure: company access ----------------------------------------------------

test("company filter keeps only the assigned business, blank reads as the first", () => {
  const cols = [["Name"], ["Entity"]];
  const rows = [
    ["a", "Alpha", "Entity 1"],
    ["b", "Beta", "Entity 2"],
    ["c", "Legacy blank", ""],
  ];
  assert.deepEqual(
    company.filterSeedRows("x:y", cols, rows, ["Entity 2"]).map((r) => r[0]),
    ["b"]
  );
  assert.deepEqual(
    company.filterSeedRows("x:y", cols, rows, ["Entity 1"]).map((r) => r[0]),
    ["a", "c"]
  );
  assert.throws(() => company.assertEntityAccess(["Entity 1"], "Entity 2"), /do not have access/);
});

// --- Pure: signed-out page carries no payload --------------------------------

test("signed-out ERP page returns before any state or map load", () => {
  const page = read("src/app/erp/page.tsx");
  const signedOut = page.indexOf("signedOut: true");
  assert.ok(signedOut > 0, "signed-out branch exists");
  assert.ok(page.indexOf("await loadState") > signedOut, "state loads only after the signed-out return");
  assert.ok(page.indexOf("await loadMaps") > signedOut, "maps load only after the signed-out return");
  const stateRoute = read("src/app/api/state/route.ts");
  assert.match(stateRoute, /Not signed in/);
});

// --- Pure: payroll gate --------------------------------------------------------

test("live payroll export is blocked until originator config and bank test exist", () => {
  assert.match(payroll.liveExportBlocker(null), /export is off/);
  const base = {
    entity: "Entity 1",
    routingNumber: "021000021",
    companyId: "123456789",
    bankName: "Test Bank",
    bankTestVerifiedAt: "",
    bankTestVerifiedBy: "",
    providerName: "Provider",
    providerReviewedAt: "",
    providerReviewedBy: "",
  };
  assert.match(payroll.liveExportBlocker(base), /bank test/);
  assert.equal(payroll.liveExportBlocker({ ...base, bankTestVerifiedAt: "2026-12-14T00:00:00Z" }), null);
  assert.match(payroll.liveExportBlocker({ ...base, routingNumber: "123" }), /routing/);
  assert.equal(payroll.routingCheckDigitValid("021000021"), true);
  assert.equal(payroll.routingCheckDigitValid("021000022"), false);
});

test("provider export carries names and net pay, never bank numbers", () => {
  const csv = payroll.buildProviderCsv({
    runLabel: "Dec run",
    payDate: "2026-12-31",
    providerName: "Provider",
    rows: [{ name: "Sam Sample", netCents: 123456, accountType: "Checking" }],
  });
  assert.match(csv, /Sam Sample/);
  assert.match(csv, /1234\.56/);
  assert.ok(!/\d{9}/.test(csv), "no routing-length number in the provider file");
});

// --- Pure: rehearsal helpers ---------------------------------------------------

test("rehearsal helpers find attachments, identities, and journal totals", () => {
  const data = {
    version: 1,
    kind: "actus-backup",
    exportedAt: "2026-12-14T00:00:00Z",
    tables: {
      seed_dbs: [{ key: "users:users", module: "users", sub_key: "users", cols: [["Name"], ["Email"]] }],
      seed_rows: [
        { db_key: "users:users", id: "u1", cells: ["u1", "Owner", "owner@example.com"], position: 0 },
        { db_key: "accounting:journal-lines", id: "jl1", cells: ["jl1", "x", "je1", "a1", 100, 0, ""], position: 0 },
        { db_key: "accounting:journal-lines", id: "jl2", cells: ["jl2", "y", "je1", "a2", 0, 100, "see /api/uploads/receipt-1.pdf"], position: 1 },
      ],
    },
  };
  assert.deepEqual(rehearsal.attachmentLinksInBackup(data), ["receipt-1.pdf"]);
  assert.deepEqual(rehearsal.identitiesInBackup(data), ["owner@example.com"]);
  assert.deepEqual(rehearsal.journalTotalsInBackup(data), { debit: 100, credit: 100 });
});

// --- Live setup ------------------------------------------------------------------

import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
if (!live) console.log("batch-a-p0: no live Postgres reachable; live tests skipped.");

let scratchDbName = null;
let targetDbName = null;
let dbMod = null;
let db = null;
let closeDb = null;
let mods = {};

if (live) {
  const scratch = await setupMigratedScratchDb(admin, adminUrl, "actus_batch_a", (m) => console.log("batch-a: " + m));
  scratchDbName = scratch.dbName;
  const target = await setupMigratedScratchDb(admin, adminUrl, "actus_batch_a_target", (m) => console.log("batch-a: " + m));
  targetDbName = target.dbName;
  process.env.DATABASE_URL = scratch.url;
  dbMod = await import("../src/lib/db.ts");
  db = dbMod.getDb();
  closeDb = dbMod.closeDb;
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(db);
  mods = {
    state: await import("../src/lib/state.ts"),
    maps: await import("../src/lib/maps.ts"),
    journal: await import("../src/lib/journal-posting.ts"),
    period: await import("../src/lib/period-close.ts"),
    guards: await import("../src/lib/write-guards.ts"),
    ai: await import("../src/lib/ai.ts"),
    website: await import("../src/lib/website.ts"),
    mcpTools: await import("../src/lib/mcp-tools.ts"),
    backup: await import("../src/lib/backup.ts"),
    columnAccess: await import("../src/lib/column-access.ts"),
    targetUrl: target.url,
    sourceUrl: scratch.url,
  };
  // Second-business fixture: an Entity 2 row plus marker records.
  const ent = await db.prepare("SELECT cols FROM seed_dbs WHERE key = 'users:entities'").get();
  const entCols = JSON.parse(ent.cols);
  const entRows = await db.prepare("SELECT cells, position FROM seed_rows WHERE db_key = 'users:entities' ORDER BY position").all();
  const first = JSON.parse(entRows[0].cells);
  const second = first.map((v, i) => (i === 0 ? "ent2" : i === 1 ? "Entity 2" : v));
  const legalIdx = entCols.findIndex((c) => c[0] === "Legal name");
  if (legalIdx >= 0) second[legalIdx + 1] = "Second Business LLC";
  await db
    .prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES ('users:entities', 'ent2', ?, ?)")
    .run(JSON.stringify(second), entRows.length);
  // Marker rows in a table that has an Entity column.
  const dbs = await db.prepare("SELECT key, cols FROM seed_dbs").all();
  const marker = dbs
    .map((d) => ({ key: d.key, cols: JSON.parse(d.cols) }))
    .find((d) => d.cols.some((c) => c[0] === "Entity") && d.key.startsWith("sales:"));
  mods.markerKey = marker.key;
  mods.markerCols = marker.cols;
  const entityIdx = marker.cols.findIndex((c) => c[0] === "Entity");
  const secretIdx = marker.cols.findIndex((c, i) => i > 0 && c[0] !== "Entity");
  mods.secretColId = "c" + secretIdx;
  const mkRow = (id, label, entity, secret) => {
    const cells = [id, ...marker.cols.map(() => "")];
    cells[1] = label;
    cells[entityIdx + 1] = entity;
    cells[secretIdx + 1] = secret;
    return cells;
  };
  const pos = await db.prepare("SELECT COALESCE(MAX(position),0)+1 AS p FROM seed_rows WHERE db_key = ?").get(marker.key);
  await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
    marker.key, "batch-a-alpha", JSON.stringify(mkRow("batch-a-alpha", "AlphaMarker", "Entity 1", "alpha-secret-value")), pos.p
  );
  await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
    marker.key, "batch-a-beta", JSON.stringify(mkRow("batch-a-beta", "BetaMarker", "Entity 2", "beta-secret-value")), pos.p + 1
  );
  // Restrict the secret column to Admins so a Member payload hides it.
  await mods.columnAccess.setColumnAccess(db, marker.key, mods.secretColId, {
    viewRoles: ["Admin"], viewUsers: [], editRoles: ["Admin"], editUsers: [],
  });
  // Maps for both businesses.
  await mods.maps.saveMap(db, { id: "batch-a-map-a", title: "Alpha tree", entity: "Entity 1", current: { nodes: [{ id: "n1", label: "Alpha step" }] } }, ["Entity 1", "Entity 2"]);
  await mods.maps.saveMap(db, { id: "batch-a-map-b", title: "Beta tree", entity: "Entity 2", current: { nodes: [{ id: "n1", label: "Beta step" }] } }, ["Entity 1", "Entity 2"]);
}

test.after(async () => {
  if (!live) return;
  if (closeDb) await closeDb();
  for (const name of [scratchDbName, targetDbName]) {
    if (name) await admin.query(`DROP DATABASE IF EXISTS "${name}"`);
  }
  await admin.end();
});

const liveTest = live ? test : test.skip;

// --- Live: company isolation -----------------------------------------------------

liveTest("boot payload for one business carries no other-business rows or maps", async () => {
  const payload = await mods.state.loadState(db, { name: "Alpha User", role: "Member", entities: ["Entity 1"], defaultEntity: "Entity 1" });
  const text = JSON.stringify(payload);
  assert.ok(text.includes("AlphaMarker"));
  assert.ok(!text.includes("BetaMarker"), "other business row leaked into boot payload");
  assert.ok(!text.includes("Second Business LLC"), "other business name leaked");
  const maps = await mods.state.loadMaps(db, ["Entity 1"]);
  assert.ok(maps["batch-a-map-a"]);
  assert.ok(!maps["batch-a-map-b"], "other business map leaked");
});

liveTest("writes to another business are refused by the guards", async () => {
  const cols = mods.markerCols;
  const beta = ["batch-a-beta", ...cols.map(() => "")];
  beta[cols.findIndex((c) => c[0] === "Entity") + 1] = "Entity 2";
  await assert.rejects(
    () => mods.guards.guardSeedRowWrite(db, mods.markerKey, cols, beta, beta, ["Entity 1"], "Alpha User"),
    /do not have access/
  );
  await assert.rejects(
    () => mods.maps.saveMap(db, { id: "batch-a-map-b", title: "Hijack", entity: "Entity 1", current: { nodes: [] } }, ["Entity 1"]),
    /do not have access/
  );
});

// --- Live: maps --------------------------------------------------------------------

liveTest("map save awaits commit, reload reproduces, stale edit is rejected", async () => {
  const saved = await mods.maps.saveMap(
    db,
    { id: "batch-a-map-a", title: "Alpha tree", entity: "Entity 1", current: { nodes: [{ id: "n2", label: "New step" }] }, revision: 1 },
    ["Entity 1"]
  );
  assert.equal(saved.revision, 2);
  const reloaded = (await mods.state.loadMaps(db, ["Entity 1"]))["batch-a-map-a"];
  assert.equal(reloaded.revision, 2);
  assert.match(JSON.stringify(reloaded.current), /New step/);
  await assert.rejects(
    () => mods.maps.saveMap(db, { id: "batch-a-map-a", title: "Alpha tree", entity: "Entity 1", current: { nodes: [] }, revision: 1 }, ["Entity 1"]),
    /changed since you opened it/
  );
  const after = (await mods.state.loadMaps(db, ["Entity 1"]))["batch-a-map-a"];
  assert.match(JSON.stringify(after.current), /New step/, "stale write must not overwrite");
});

// --- Live: MCP -----------------------------------------------------------------------

liveTest("MCP is off by default, token-bound, read-scoped, and revocation sticks", async () => {
  assert.equal(await mods.ai.isMcpEnabled(db, "Entity 1"), false, "no settings row means MCP off");
  await mods.ai.saveSettings(db, "Entity 1", { mcpEnabled: true });
  const tok = await mods.website.createMcpToken(db, { name: "batch-a read", scopes: ["read"], canPublish: false, entity: "Entity 1" });
  const auth = await mods.website.validateMcpToken(db, tok.token);
  assert.equal(auth.entity, "Entity 1");
  assert.ok(auth.scopes.includes("read"));
  const listed = await mods.mcpTools.listRecords(db, mods.markerKey, 500, 0, { entity: "Entity 1" });
  const text = JSON.stringify(listed);
  assert.ok(text.includes("AlphaMarker"));
  assert.ok(!text.includes("BetaMarker"), "MCP read leaked the other business");
  await mods.website.revokeMcpToken(db, tok.id);
  assert.equal(await mods.website.validateMcpToken(db, tok.token), null, "revoked token must stop working");
});

// --- Live: AI chat fake-provider payload ----------------------------------------------

liveTest("AI chat payload respects company and field permissions for two roles", async () => {
  const fakeProvider = [];
  const capture = async (scope, question) => {
    const messages = await mods.ai.buildChatMessages(db, question, scope, []);
    fakeProvider.push(messages);
    return JSON.stringify(messages);
  };
  const memberAlpha = await capture(
    { entity: "Entity 1", caller: { name: "Member A", role: "Member", entities: ["Entity 1"] } },
    "AlphaMarker"
  );
  assert.ok(memberAlpha.includes("AlphaMarker"));
  assert.ok(!memberAlpha.includes("BetaMarker"), "provider payload leaked the other company");
  assert.ok(!memberAlpha.includes("alpha-secret-value"), "restricted field leaked to Member");
  const adminBeta = await capture(
    { entity: "Entity 2", caller: { name: "Admin B", role: "Admin", entities: ["Entity 2"] } },
    "BetaMarker"
  );
  assert.ok(adminBeta.includes("BetaMarker"));
  assert.ok(!adminBeta.includes("AlphaMarker"), "provider payload leaked the other company");
  assert.equal(fakeProvider.length, 2);
});

// --- Live: journal concurrency + period close -------------------------------------------

liveTest("concurrent journal postings get unique numbers and complete lines", async () => {
  const accounts = await db
    .prepare("SELECT cells FROM seed_rows WHERE db_key = 'accounting:chart-of-accounts' ORDER BY position LIMIT 2")
    .all();
  const [a, b] = accounts.map((r) => JSON.parse(r.cells)[0]);
  const results = await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      mods.journal.postJournalEntry(db, {
        date: "2027-01-15",
        memo: "Batch A concurrent " + i,
        entity: "Entity 1",
        lines: [
          { accountId: a, debit: 10 + i, credit: 0 },
          { accountId: b, debit: 0, credit: 10 + i },
        ],
      })
    )
  );
  assert.equal(new Set(results.map((r) => r.entryNumber)).size, 8, "JE numbers must be unique");
  assert.equal(new Set(results.map((r) => r.entryId)).size, 8, "entry ids must be unique");
  const lines = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = 'accounting:journal-lines'").all();
  const mine = lines.map((r) => JSON.parse(r.cells)).filter((c) => results.some((r) => r.entryId === c[2]));
  assert.equal(mine.length, 16, "every concurrent entry kept both lines");
});

liveTest("period close locks one business, reversal corrects, reopen is audited", async () => {
  const accounts = await db
    .prepare("SELECT cells FROM seed_rows WHERE db_key = 'accounting:chart-of-accounts' ORDER BY position LIMIT 2")
    .all();
  const [a, b] = accounts.map((r) => JSON.parse(r.cells)[0]);
  const posted = await mods.journal.postJournalEntry(db, {
    date: "2027-02-10", memo: "Batch A to reverse", entity: "Entity 1",
    lines: [{ accountId: a, debit: 25, credit: 0 }, { accountId: b, debit: 0, credit: 25 }],
  });
  await mods.period.closePeriod(db, { entity: "Entity 1", periodStart: "2027-02-01", periodEnd: "2027-02-28", actor: "Owner" });
  await assert.rejects(
    () => mods.journal.postJournalEntry(db, {
      date: "2027-02-11", memo: "Into closed period", entity: "Entity 1",
      lines: [{ accountId: a, debit: 1, credit: 0 }, { accountId: b, debit: 0, credit: 1 }],
    }),
    /closed/
  );
  // The same date in the other business stays open.
  const other = await mods.journal.postJournalEntry(db, {
    date: "2027-02-11", memo: "Other business open", entity: "Entity 2",
    lines: [{ accountId: a, debit: 1, credit: 0 }, { accountId: b, debit: 0, credit: 1 }],
  });
  assert.ok(other.entryNumber);
  // Correction is a linked reversal in an open period; original untouched.
  const reversal = await mods.journal.reverseJournalEntry(db, { entryId: posted.entryId, date: "2027-03-01" });
  assert.match(reversal.entryNumber, /^JE-/);
  const entries = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = 'accounting:journal-entries'").all();
  const revRow = entries.map((r) => JSON.parse(r.cells)).find((c) => c[0] === reversal.entryId);
  assert.match(String(revRow[3]), new RegExp("Reversal of " + posted.entryNumber));
  await assert.rejects(
    () => mods.period.reopenPeriod(db, { entity: "Entity 1", periodStart: "2027-02-01", periodEnd: "2027-02-28", actor: "Owner", reason: "" }),
    /reason/
  );
  await mods.period.reopenPeriod(db, { entity: "Entity 1", periodStart: "2027-02-01", periodEnd: "2027-02-28", actor: "Owner", reason: "Fix a posting date" });
  const audit = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:audit-trail'").all();
  assert.ok(
    audit.some((r) => JSON.stringify(r.cells).includes("Fix a posting date")),
    "reopen reason must land in the audit trail"
  );
});

// --- Live: backup rehearsal ---------------------------------------------------------------

liveTest("backup restores into a blank target and the rehearsal verifies it", async () => {
  const data = await mods.backup.exportBackup(db);
  assert.ok(data.tables.period_closes.length >= 1, "period closes are backed up");
  assert.ok(data.tables.process_maps.every((m) => "revision" in m), "map revisions are backed up");
  await closeDb();
  process.env.DATABASE_URL = mods.targetUrl;
  const targetDb = dbMod.getDb();
  const startedAt = new Date();
  await mods.backup.restoreBackup(targetDb, data);
  const links = rehearsal.attachmentLinksInBackup(data);
  const report = await rehearsal.verifyRehearsal(targetDb, data, links, startedAt);
  await rehearsal.recordRehearsal(targetDb, report);
  assert.equal(report.countsMatch, true, JSON.stringify(report.problems));
  assert.equal(report.journalBalanced, true);
  assert.ok(report.durationMs >= 0);
  const recorded = await targetDb.prepare("SELECT status, duration_ms FROM recovery_rehearsals").all();
  assert.equal(recorded.length, 1, "recovery time is recorded");
  await closeDb();
  process.env.DATABASE_URL = mods.sourceUrl;
  db = dbMod.getDb();
});
