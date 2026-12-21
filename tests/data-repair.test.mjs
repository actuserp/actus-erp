// Data repair tests (Dec 11, 2026, Batch 5).
//
// The Dec 10 live audit found the seed data contradicting itself:
// pay runs with $0 net including Paid ones, "No date" pay dates on
// Paid runs, two duplicated periods, pay stubs only for PR-2027-02,
// a pipeline snapshot (9 open deals, $98,400) that disagrees with the
// deals table (26 open, $266,200), role counts totalling 12 against 6
// users, and bug notes describing numbers the seed never had. The
// public seed is fixed at the source; src/lib/data-repair.ts is the
// targeted repair for installs that already have the bad rows.
//
// Pure tests run without a database; the live tests seed a scratch
// Postgres and are skipped when none is reachable.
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
const crm = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "crm.json"), "utf8"));
const agency = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "verticals", "agency.json"), "utf8"));
const restaurants = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "verticals", "restaurants.json"), "utf8"));
const owners = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "owners.json"), "utf8"));
const clientJs = fs.readFileSync(path.join(root, "src", "app", "erp", "crm-app.js"), "utf8");

const {
  applyDataRepair,
  BUG1_NOTE,
  BUG1_TITLE,
  BUG2_NOTE,
  CANONICAL_PAY_STUBS,
  canonicalStubRows,
  monthLabel,
  parsePeriodLabel,
  pipelineStats,
  planPayrollFix,
} = await import("../src/lib/data-repair.ts");

const payroll = seed["hr:payroll"].rows;
const stubs = seed["hr:pay-stubs"].rows;
const payById = new Map(payroll.map((r) => [r[0], r]));

// --- Seed: payroll ---------------------------------------------------------

test("seed: every pay run's net is gross minus deductions", () => {
  for (const r of payroll) {
    const net = Math.round((Number(r[3]) - Number(r[6])) * 100) / 100;
    assert.equal(Number(r[7]), net, `${r[1]} net should be ${net}, not ${r[7]}`);
  }
  const gross = payroll.reduce((s, r) => s + Number(r[3] || 0), 0);
  assert.equal(gross, 66699.5, "payroll gross total");
});

test("seed: Paid runs have a pay date (period end + 1 day), unpaid runs do not", () => {
  assert.equal(payById.get("pay2")[5], "2026-11-23", "PR-2026-23 pay date");
  assert.equal(payById.get("pay3")[5], "2026-11-09", "PR-2026-22 pay date");
  assert.equal(payById.get("pay6")[5], "2027-03-01", "PR-2027-04 pay date");
  assert.equal(payById.get("pay9")[5], "2027-01-04", "PR-2027-02 pay date");
  for (const r of payroll) {
    // Scheduled runs may carry their planned pay date (PR-2027-04 pays
    // Mar 1, 2027); runs still in review or unnamed may not.
    if (r[4] !== "Paid" && r[4] !== "Scheduled") assert.equal(r[5], "", `${r[1]} is ${r[4]} and must not have a pay date`);
  }
});

test("seed: pay periods are unique and run numbers are unique", () => {
  const periods = payroll.map((r) => r[2]);
  assert.equal(new Set(periods).size, periods.length, "duplicate period: " + JSON.stringify(periods));
  const labels = payroll.map((r) => r[1]);
  assert.equal(new Set(labels).size, labels.length, "duplicate run label: " + JSON.stringify(labels));
});

test("seed: the two re-perioded runs took the next free biweekly slots", () => {
  assert.equal(payById.get("pay4")[1], "PR-2027-03");
  assert.equal(payById.get("pay4")[2], "Feb 1 to Feb 14");
  assert.equal(payById.get("pay6")[1], "PR-2027-04");
  assert.equal(payById.get("pay6")[2], "Feb 15 to Feb 28");
  assert.equal(payById.get("pay6")[3], 8350, "PR-2027-04 gross is the canonical stubs total, not the unreachable 7749");
});

test("seed: every Paid run has pay stubs that sum to its gross, deductions, and net", () => {
  assert.equal(stubs.length, 26, "7 old stubs plus 19 new ones");
  for (const r of payroll) {
    const runStubs = stubs.filter((s) => s[2] === "@sb:hr:payroll:" + r[0]);
    if (r[4] === "Paid" || r[0] === "pay6") {
      // pay6 is the Scheduled February 2027 run: its stubs are seeded
      // as Scheduled and still sum to the run.
      assert.ok(runStubs.length > 0, `${r[1]} is ${r[4]} but has no pay stubs`);
      const gross = runStubs.reduce((s, x) => s + Number(x[6] || 0), 0);
      const ded = runStubs.reduce((s, x) => s + Number(x[7] || 0), 0);
      const net = runStubs.reduce((s, x) => s + Number(x[8] || 0), 0);
      assert.equal(gross, Number(r[3]), `${r[1]} stub gross`);
      assert.equal(ded, Number(r[6]), `${r[1]} stub deductions`);
      assert.equal(net, Number(r[7]), `${r[1]} stub net`);
    } else {
      assert.equal(runStubs.length, 0, `${r[1]} is ${r[4]} and must have no stubs`);
    }
  }
});

test("seed: every stub points at a real pay run and a real employee, and no stub is for Hank Hill", () => {
  const employees = new Set(seed["hr:employees"].rows.map((r) => r[0]));
  for (const s of stubs) {
    assert.ok(payById.has(s[2].replace("@sb:hr:payroll:", "")), `stub ${s[0]} points at a missing pay run`);
    const emp = s[3].replace("@sb:hr:employees:", "");
    assert.ok(employees.has(emp), `stub ${s[0]} points at a missing employee`);
    assert.notEqual(emp, "e8", "Hank Hill has no pay rate, so no stub");
  }
});

test("seed: the canonical stub templates in data-repair.ts match the seed stubs exactly", () => {
  for (const t of CANONICAL_PAY_STUBS) {
    const firstId = t.runId === "pay2" ? 8 : t.runId === "pay3" ? 14 : 20;
    const expected = canonicalStubRows(t, firstId);
    const actual = stubs.filter((s) => s[2] === "@sb:hr:payroll:" + t.runId);
    assert.deepEqual(actual, expected, `seed stubs for ${t.runId} drifted from the canonical template`);
    const gross = t.stubs.reduce((s, x) => s + x.gross, 0);
    assert.equal(gross, t.gross, `${t.runId} canonical stubs sum to the run gross`);
  }
});

test("seed: PR-2027-02's journal entry resolves to JE-1059, not the bare id", () => {
  const entries = new Map(seed["accounting:journal-entries"].rows.map((r) => [r[0], r[1]]));
  assert.equal(entries.get(payById.get("pay9")[8]), "JE-1059");
});

// --- Seed: pipeline, roles, owners, bugs ------------------------------------

function allDeals() {
  const deals = [...crm.deals.records];
  for (const v of [agency, restaurants]) {
    if (Array.isArray(v.crm?.deals)) deals.push(...v.crm.deals);
  }
  return deals;
}

test("seed: the December pipeline snapshot matches the deals table", () => {
  const deals = allDeals();
  const open = deals.filter((d) => d.stage !== "Won" && d.stage !== "Lost");
  const value = open.reduce((s, d) => s + Number(d.value || 0), 0);
  const won = deals.filter((d) => d.stage === "Won").length;
  const lost = deals.filter((d) => d.stage === "Lost").length;
  assert.equal(open.length, 26, "open deals");
  assert.equal(value, 266200, "open pipeline value");
  assert.equal(Math.round((won / (won + lost)) * 100) + "%", "67%", "win rate");
  const dec = seed["crm:pipeline-analytics"].rows.find((r) => r[1] === "December 2026");
  assert.equal(dec[2], String(open.length), "snapshot open deals");
  assert.equal(dec[3], value, "snapshot pipeline value");
  assert.equal(dec[4], "67%", "snapshot win rate");
  const stats = pipelineStats(deals);
  assert.deepEqual(
    { open: stats.open, value: stats.value, winRate: stats.winRate },
    { open: 26, value: 266200, winRate: "67%" },
    "pipelineStats agrees with the hand count"
  );
});

test("seed: role member counts total the users and match users:users per role", () => {
  const users = seed["users:users"].rows;
  const counts = new Map();
  for (const u of users) counts.set(u[2], (counts.get(u[2]) || 0) + 1);
  let total = 0;
  for (const r of seed["users:roles-and-permissions"].rows) {
    const want = counts.get(r[1]) || 0;
    assert.equal(Number(r[2]), want, `${r[1]} members should be ${want}`);
    total += Number(r[2]);
  }
  assert.equal(total, users.length, "role counts total the users");
  assert.equal(users.length, 6, "six users");
});

test("seed: the record-owners list covers every user", () => {
  const userNames = seed["users:users"].rows.map((r) => r[1]).sort();
  const ownerNames = owners.map((o) => o.name).sort();
  assert.deepEqual(ownerNames, userNames, "owners must be exactly the users");
});

test("seed: the bugs notes describe the true numbers", () => {
  const bugs = new Map(seed["projects:bugs"].rows.map((r) => [r[0], r]));
  assert.equal(bugs.get("bug1")[1], BUG1_TITLE);
  // Bugs columns are Title, Module, Status, Priority, Severity, Tags,
  // Notes: the note is cells[7], the tags cells[6].
  assert.equal(bugs.get("bug1")[7], BUG1_NOTE);
  assert.equal(bugs.get("bug1")[6], "seed-data, users", "the tags column is untouched");
  assert.equal(bugs.get("bug2")[7], BUG2_NOTE);
  assert.equal(bugs.get("bug2")[6], "seed-data, crm", "the tags column is untouched");
  assert.equal(bugs.get("bug1")[3], "Resolved", "bug1 stays Resolved");
});

// --- Pure repair planning ----------------------------------------------------

test("pure: planning the repair on the healthy seed changes nothing", () => {
  const fix = planPayrollFix(payroll, stubs, "2026-12-11");
  assert.deepEqual(fix.updates, [], "no row updates on a healthy seed");
  assert.deepEqual(fix.stubInserts, [], "no stub inserts on a healthy seed");
  assert.deepEqual(fix.periodsMoved, []);
  assert.deepEqual(fix.grossCorrected, []);
});

test("pure: planning the repair on the old broken rows reproduces the seed fix", () => {
  const broken = payroll.map((r) => r.slice());
  const byId = new Map(broken.map((r) => [r[0], r]));
  // Undo the seed fix: zero the nets, clear the pay dates, restore the
  // duplicated periods and the unreachable gross.
  for (const r of broken) if (r[0] !== "pay9") r[7] = 0;
  byId.get("pay2")[5] = "";
  byId.get("pay3")[5] = "";
  byId.get("pay6")[5] = "";
  byId.get("pay4")[1] = "PR-2026-25";
  byId.get("pay4")[2] = "Dec 7 to Dec 20";
  byId.get("pay6")[1] = "PR-2026-27";
  byId.get("pay6")[2] = "Dec 21 to Jan 3";
  byId.get("pay6")[3] = 7749;
  byId.get("pay6")[4] = "Paid"; // the old seed read Paid for the future February run
  const oldStubs = stubs.filter((s) => ["ps1", "ps2", "ps3", "ps4", "ps5", "ps6", "ps7"].includes(s[0]));
  const fix = planPayrollFix(broken, oldStubs, "2026-12-11");
  assert.deepEqual(fix.netsFixed.sort(), ["pay1", "pay2", "pay3", "pay5", "pay6", "pay7"].sort());
  assert.deepEqual(fix.payDatesSet.sort(), ["pay2", "pay3", "pay6"].sort());
  assert.deepEqual(
    fix.periodsMoved.map((m) => [m.id, m.to, m.runLabel]),
    [
      ["pay4", "Feb 1 to Feb 14", "PR-2027-03"],
      ["pay6", "Feb 15 to Feb 28", "PR-2027-04"],
    ]
  );
  assert.deepEqual(fix.grossCorrected, [{ id: "pay6", from: 7749, to: 8350 }]);
  assert.deepEqual(fix.stubsInserted.sort(), ["pay2", "pay3", "pay6"].sort());
  assert.equal(fix.stubInserts.length, 19, "19 stubs inserted");
  // The planned rows equal the fixed seed rows. pay8 needs no change
  // (gross 0, net 0, In review), so it is correctly absent from updates.
  const plannedById = new Map(fix.updates.map((u) => [u.id, u.cells]));
  for (const id of ["pay1", "pay2", "pay3", "pay4", "pay5", "pay6", "pay7"]) {
    assert.deepEqual(plannedById.get(id), payById.get(id), `planned ${id} equals the fixed seed row`);
  }
  assert.equal(plannedById.has("pay8"), false, "pay8 needs no change");
  assert.equal(plannedById.has("pay9"), false, "pay9 needs no change");
  const plannedStubs = fix.stubInserts;
  const seedNewStubs = stubs.filter((s) => !oldStubs.some((o) => o[0] === s[0]));
  assert.deepEqual(plannedStubs, seedNewStubs, "planned stubs equal the fixed seed stubs");
});

test("pure: period labels parse across the December to January boundary", () => {
  const p = parsePeriodLabel("Dec 21 to Jan 3", 2026);
  assert.ok(p);
  // Local date components, not ISO strings: the VM runs behind UTC,
  // so toISOString would read the previous day.
  assert.deepEqual([p.start.getFullYear(), p.start.getMonth(), p.start.getDate()], [2026, 11, 21]);
  assert.deepEqual([p.end.getFullYear(), p.end.getMonth(), p.end.getDate()], [2027, 0, 3]);
  assert.equal(parsePeriodLabel("not a period", 2026), null);
  assert.equal(monthLabel("2026-12-11"), "December 2026");
});

// --- Source assertions -------------------------------------------------------

test("source: the payroll page shows bare journal-entry ids as their entry numbers", () => {
  assert.ok(clientJs.includes('sd.cols[col.seedIdx][0] === "Journal entry"'), "no Journal entry display rule");
  assert.ok(clientJs.includes('/^je\\d+$/'), "the resolver does not guard on a bare je id");
  assert.ok(clientJs.includes("var jeRow = acctEntryById()[cell];"), "the resolver does not use acctEntryById");
});

test("source: connected-apps Google Calendar and Gmail read their sync tables", () => {
  // Derived by app name in both directions (Dec 13 sweep), so a
  // copied or retagged row still agrees with the sync tables.
  assert.ok(clientJs.includes('app === "google calendar"') && clientJs.includes('calendarSyncConnected("Google")'), "Google Calendar is not derived from calendar-sync");
  assert.ok(clientJs.includes('app === "gmail"') && clientJs.includes('emailSyncConnected("Gmail")'), "Gmail is not derived from email-sync");
  assert.ok(clientJs.includes('seedRowVisible(dbKey, r)'), "the sync check does not scope to visible rows");
});

test("source: roles members and the pipeline snapshot are computed live from their sources", () => {
  assert.ok(clientJs.includes('col.label === "Members"') && clientJs.includes("usersWithRoleCount(row[1])"), "Members is not counted from users:users");
  assert.ok(clientJs.includes("pipelineLiveStats()"), "the pipeline row is not computed live");
  assert.ok(clientJs.includes('crmRecordVisible("deals", rec)'), "the live pipeline does not filter deals by visibility");
  assert.ok(clientJs.includes('col.label === "Open deals"') && clientJs.includes('col.label === "Pipeline value"'), "the live pipeline does not fill all three cells");
});

test("source: the payroll page detects the bad data and offers the repair", () => {
  assert.ok(clientJs.includes("function payrollRepairIssues"), "no payroll issue detection");
  assert.ok(clientJs.includes('id="payRepairBtn"'), "no Repair data button");
  assert.ok(clientJs.includes('previewFetch("/api/data-repair"'), "the button does not call /api/data-repair");
  assert.ok(clientJs.includes('currentUserRole(currentUserName()) === "Admin"'), "the repair button is not admin-gated");
});

test("source: the data-repair route is admin-only and supports a dry run", () => {
  const src = fs.readFileSync(path.join(root, "src", "app", "api", "data-repair", "route.ts"), "utf8");
  assert.ok(src.includes('session.role !== "Admin"'), "the route is not admin-only");
  assert.ok(src.includes("dryRun: true"), "the route has no preview mode");
  assert.ok(src.includes("previewToken"), "the route is not preview-bound");
  assert.ok(src.includes("applyDataRepair"), "the route does not call applyDataRepair");
});

test("source: every backup download is recorded, and /backup shows the real latest one", () => {
  const backupSrc = fs.readFileSync(path.join(root, "src", "lib", "backup.ts"), "utf8");
  assert.ok(backupSrc.includes("export async function recordBackupDownload"), "no recordBackupDownload");
  assert.ok(backupSrc.includes("export async function latestBackup"), "no latestBackup");
  assert.ok(backupSrc.includes('BACKUP_RETENTION_DB = "databases:backup-and-retention"'), "the recording does not target Backup and retention");
  const routeSrc = fs.readFileSync(path.join(root, "src", "app", "api", "backup", "route.ts"), "utf8");
  assert.equal((routeSrc.match(/recordBackupDownload\(db/g) || []).length, 3, "GET, plain POST, and encrypted POST must each record the download");
  const latestSrc = fs.readFileSync(path.join(root, "src", "app", "api", "backup", "latest", "route.ts"), "utf8");
  assert.ok(latestSrc.includes("latestBackup(db)"), "the latest route does not read latestBackup");
  const pageSrc = fs.readFileSync(path.join(root, "src", "app", "backup", "page.tsx"), "utf8");
  assert.ok(pageSrc.includes("Last backup:"), "the page shows no last backup");
  assert.ok(pageSrc.includes('guardedFetch("/api/backup/latest")'), "the page does not fetch the latest backup");
  assert.ok(pageSrc.includes("fetchLatest();"), "the page does not re-fetch after a download");
});

test("source: /audit never renders a count before a successful load", () => {
  const src = fs.readFileSync(path.join(root, "src", "app", "audit", "page.tsx"), "utf8");
  assert.ok(src.includes("const [loaded, setLoaded] = useState(false)"), "no loaded flag");
  assert.ok(src.includes("setLoaded(true)"), "the flag is never set on success");
  assert.ok(src.includes("{loaded ? ("), "the count line is not gated on loaded");
  assert.ok(!src.includes("{total} {total === 1 ? \"entry\" : \"entries\"}\n        {entries.length < total"), "the count line still renders unconditionally");
});

test("source: onboarding reads integrations, team, and the working entity from the live sources", () => {
  const src = fs.readFileSync(path.join(root, "src", "lib", "company-onboarding.ts"), "utf8");
  assert.ok(src.includes("FROM ai_api_keys WHERE provider = 'groq'"), "Groq does not check ai_api_keys");
  assert.ok(src.includes("describeSettings(db)"), "Stripe does not use describeSettings");
  assert.ok(src.includes("SELECT cells FROM seed_rows WHERE db_key = 'users:users'"), "listTeam does not read users:users");
  assert.ok(src.includes("export async function resolveWorkingEntity"), "no resolveWorkingEntity");
  assert.ok(src.includes("tags.includes(WORKING_ENTITY)"), "the resolver does not prefer Entity 1 when it exists");
  const routeSrc = fs.readFileSync(path.join(root, "src", "app", "api", "onboarding", "route.ts"), "utf8");
  assert.ok(routeSrc.includes("resolveWorkingEntity(db, user)"), "the route does not resolve the working entity");
  assert.ok(!routeSrc.includes("workingEntity: WORKING_ENTITY"), "the route still returns the hardcoded Entity 1");
  const wizardSrc = fs.readFileSync(path.join(root, "src", "app", "onboarding", "Wizard.tsx"), "utf8");
  assert.ok(wizardSrc.includes("<span>Workspace modules</span>"), "the recap still says Modules, not Workspace modules");
});

test("source: no em dashes in the new user-facing copy", () => {
  for (const f of ["src/lib/data-repair.ts", "src/lib/backup.ts", "src/app/backup/page.tsx", "src/app/audit/page.tsx", "src/app/api/data-repair/route.ts"]) {
    const src = fs.readFileSync(path.join(root, f), "utf8");
    assert.ok(!src.includes("—"), `${f} contains an em dash`);
    assert.ok(!src.includes("–"), `${f} contains an en dash`);
  }
});

// --- Live Postgres tests -------------------------------------------------------

import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
if (!live) {
  console.log(
    "data-repair: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; live data-repair tests skipped."
  );
}

let scratchDbName = null;
let dbMod = null;
let liveDb = null;
let closeDb = null;

if (live) {
  const scratch = await setupMigratedScratchDb(admin, adminUrl, "actus_data_repair", (m) =>
    console.log("data-repair: " + m)
  );
  scratchDbName = scratch.dbName;
  process.env.DATABASE_URL = scratch.url;
  dbMod = await import("../src/lib/db.ts");
  liveDb = dbMod.getDb();
  closeDb = dbMod.closeDb;
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(liveDb);
}

test.after(async () => {
  if (!live) return;
  if (closeDb) await closeDb();
  if (scratchDbName) await admin.query(`DROP DATABASE IF EXISTS "${scratchDbName}"`);
  await admin.end();
});

const liveTest = live ? test : test.skip;

async function seedRows(dbKey) {
  const rows = await liveDb.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC").all(dbKey);
  return rows.map((r) => ({ id: r.id, cells: JSON.parse(r.cells) }));
}

async function setCells(dbKey, id, cells) {
  await liveDb.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(JSON.stringify(cells), dbKey, id);
}

liveTest("live: the repair is a no-op on the healthy seeded install", async () => {
  const report = await applyDataRepair(liveDb, { actor: "Test", today: "2026-12-11" });
  assert.equal(report.changed, false, "the healthy seed must need no repair: " + report.summary);
  assert.equal(report.payroll.updates.length, 0);
  assert.equal(report.payroll.stubInserts.length, 0);
  assert.deepEqual(report.roles.updated, []);
  assert.equal(report.pipeline.updated, false);
  assert.equal(report.pipeline.inserted, false);
  assert.deepEqual(report.bugs.fixed, []);
});

liveTest("live: the repair fixes the old broken rows, then is a no-op", async () => {
  // Break the seeded install the way the old seed was broken.
  const runs = await seedRows("hr:payroll");
  const byId = new Map(runs.map((r) => [r.id, r.cells]));
  for (const r of runs) if (r.id !== "pay9") r.cells[7] = 0;
  byId.get("pay2")[5] = "";
  byId.get("pay3")[5] = "";
  byId.get("pay6")[5] = "";
  byId.get("pay4")[1] = "PR-2026-25";
  byId.get("pay4")[2] = "Dec 7 to Dec 20";
  byId.get("pay6")[1] = "PR-2026-27";
  byId.get("pay6")[2] = "Dec 21 to Jan 3";
  byId.get("pay6")[3] = 7749;
  byId.get("pay6")[4] = "Paid"; // the old seed read Paid for the future February run
  for (const r of runs) await setCells("hr:payroll", r.id, r.cells);
  const stubsBefore = await seedRows("hr:pay-stubs");
  for (const s of stubsBefore) {
    if (s.id !== "ps1" && s.id !== "ps2" && s.id !== "ps3" && s.id !== "ps4" && s.id !== "ps5" && s.id !== "ps6" && s.id !== "ps7") {
      await liveDb.prepare("DELETE FROM seed_rows WHERE db_key = ? AND id = ?").run("hr:pay-stubs", s.id);
    }
  }
  const roles = await seedRows("users:roles-and-permissions");
  for (const r of roles) {
    if (r.cells[1] === "Finance") r.cells[2] = "1";
    if (r.cells[1] === "Field lead") r.cells[2] = "1";
    if (r.cells[1] === "Showroom") r.cells[2] = "4";
    await setCells("users:roles-and-permissions", r.id, r.cells);
  }
  await setCells("crm:pipeline-analytics", "pa1", ["pa1", "December 2026", "9", 98400, "38%"]);
  // Bugs columns: Title, Module, Status, Priority, Severity, Tags, Notes.
  await setCells("projects:bugs", "bug1", [
    "bug1",
    "Roles and permissions seed claims 8 people but Users lists 5",
    "@sb:research:modules:m11",
    "Resolved",
    "Medium",
    "Major",
    "seed-data, users",
    "Resolved: Roles and permissions now shows Admin 1, Manager 1, Staff 3, Viewer 0 (5 people).",
  ]);
  await setCells("projects:bugs", "bug2", [
    "bug2",
    "Record-owners list is missing Brick Tamland and Champ Kind",
    "@sb:research:modules:m1",
    "Resolved",
    "Medium",
    "Minor",
    "seed-data, crm",
    "Resolved: record-owners list now includes all 5 users.",
  ]);

  const report = await applyDataRepair(liveDb, { actor: "Test", today: "2026-12-11" });
  assert.equal(report.changed, true, "the broken install must change");
  // pay4 and pay8 have gross 0, so their net 0 is already correct and
  // needs no fix; the other six nonzero runs do.
  assert.deepEqual(report.payroll.netsFixed.sort(), ["pay1", "pay2", "pay3", "pay5", "pay6", "pay7"].sort());
  assert.deepEqual(report.payroll.payDatesSet.sort(), ["pay2", "pay3", "pay6"].sort());
  assert.deepEqual(
    report.payroll.periodsMoved.map((m) => [m.id, m.to, m.runLabel]),
    [
      ["pay4", "Feb 1 to Feb 14", "PR-2027-03"],
      ["pay6", "Feb 15 to Feb 28", "PR-2027-04"],
    ]
  );
  assert.deepEqual(report.payroll.grossCorrected, [{ id: "pay6", from: 7749, to: 8350 }]);
  assert.equal(report.payroll.stubInserts.length, 19);
  assert.deepEqual(report.roles.updated.map((u) => [u.role, u.from, u.to]).sort(), [
    ["Field lead", 1, 0],
    ["Finance", 1, 0],
    ["Showroom", 4, 0],
  ]);
  assert.equal(report.pipeline.updated, true);
  assert.equal(report.pipeline.open, 26);
  assert.equal(report.pipeline.value, 266200);
  assert.equal(report.pipeline.winRate, "67%");
  assert.deepEqual(report.bugs.fixed.sort(), ["bug1", "bug2"]);

  // The repaired rows now match the fixed seed.
  const fixedRuns = await seedRows("hr:payroll");
  for (const r of fixedRuns) assert.deepEqual(r.cells, payById.get(r.id), `repaired ${r.id} differs from the seed`);
  const fixedStubs = await seedRows("hr:pay-stubs");
  assert.equal(fixedStubs.length, 26, "26 stubs after repair");
  const fixedRoles = await seedRows("users:roles-and-permissions");
  assert.equal(
    fixedRoles.reduce((s, r) => s + Number(r.cells[2]), 0),
    6,
    "role counts total 6 after repair"
  );

  const again = await applyDataRepair(liveDb, { actor: "Test", today: "2026-12-11" });
  assert.equal(again.changed, false, "the repair must be idempotent: " + again.summary);
});

liveTest("live: a dry run changes nothing", async () => {
  const before = await seedRows("hr:payroll");
  const report = await applyDataRepair(liveDb, { actor: "Test", dryRun: true, today: "2026-12-11" });
  assert.equal(report.changed, false);
  const after = await seedRows("hr:payroll");
  assert.deepEqual(after, before, "dry run must not write");
});

liveTest("live: backup recording makes the latest backup the one just downloaded", async () => {
  const { latestBackup, recordBackupDownload } = await import("../src/lib/backup.ts");
  const before = await latestBackup(liveDb);
  assert.ok(before, "the seeded install has backups");
  assert.equal(before.when, "2026-12-08", "the latest seeded backup is Dec 8, not Dec 7");
  await recordBackupDownload(liveDb, { name: "actus-backup-2026-12-11.json", sizeBytes: 1234567, actor: "Test" });
  const after = await latestBackup(liveDb);
  const { localToday } = await import("../src/lib/crm-server.ts");
  assert.equal(after.when, localToday(), "the recorded download is dated today and is now the latest backup");
  assert.equal(after.name, "actus-backup-2026-12-11.json");
  assert.equal(after.location, "Download");
  assert.equal(after.size, "1.2 MB");
});

liveTest("live: onboarding reads the live sources", async () => {
  const { getIntegrationsStatus, listTeam, resolveWorkingEntity } = await import("../src/lib/company-onboarding.ts");
  const integrations = await getIntegrationsStatus(liveDb);
  assert.equal(integrations.stripe, false, "no Stripe key on the fresh seed");
  assert.equal(integrations.groq, false, "no Groq key on the fresh seed");
  await liveDb
    .prepare("INSERT INTO ai_api_keys (id, entity_id, provider, label, model, endpoint, encrypted_key, key_last4, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run("test-groq", "Entity 1", "groq", "Test", "", "", "x", "", "Test");
  const withGroq = await getIntegrationsStatus(liveDb);
  assert.equal(withGroq.groq, true, "a Groq key in ai_api_keys reads Connected");
  const team = await listTeam(liveDb);
  assert.equal(team.length, 6, "the team is the 6 users");
  assert.deepEqual(
    team.map((m) => m.name),
    ["Demo Admin", "Veronica Corningstone", "Brian Fantana", "Brick Tamland", "Champ Kind", "Ed Harken"]
  );
  assert.equal(await resolveWorkingEntity(liveDb, "Demo Admin"), "Entity 1", "Entity 1 exists on the fresh seed");
  // Delete Entity 1 and add an Entity 2: the recap must follow the live entity, not the deleted one.
  await liveDb.prepare("DELETE FROM seed_rows WHERE db_key = ? AND id = ?").run("users:entities", "ent1");
  await liveDb
    .prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)")
    .run("users:entities", "ent2", JSON.stringify(["ent2", "Entity 2", "Business Process Improvement Consultant", "", "", "", "", "", "Active"]), 1);
  assert.equal(await resolveWorkingEntity(liveDb, "Demo Admin"), "Entity 2", "the working entity follows the live entity");
});

test("repair summary: every planned write kind names itself in the summary", () => {
  const src = fs.readFileSync(path.join(root, "src", "lib", "data-repair.ts"), "utf8");
  assert.ok(src.includes("payroll.statusesFixed.length"), "pay-run status fixes reach the summary");
  assert.ok(src.includes("sweep.customValueInserts.length"), "custom value restores reach the summary");
  assert.ok(src.includes("sweep.customColInserts.length"), "custom column restores reach the summary");
  assert.ok(src.includes("sweep.colUpdates.length"), "column upgrades reach the summary");
  assert.ok(src.includes("changed && !parts.length"), "a changed preview always lists at least one part");
  assert.ok(src.includes("sweep.updates = sweep.updates.filter"), "no-op writes are dropped before the changed flag is computed");
});
