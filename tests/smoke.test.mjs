// End-to-end smoke tests (Dec 10, 2026, pre-public four, item 1).
//
// Prove a fresh install works: seed load, database migrations, entity
// switching, view persistence (save/reload a view), record
// create/edit/delete through the real route handlers, and My Day links
// (the real myDayItems, extracted from src/app/erp/crm-app.js, run
// against the seeded data, with every link resolved to a real record).
// Sign-in is covered as far as it can be without Supabase Auth: the
// login route answers and rejects an unknown email with 401. A
// successful sign-in needs a configured Supabase Auth and a real user,
// so it is a live check on the installer's machine, not here.
//
// No browser automation: the route handlers are called directly with
// Request objects (the same handlers Next.js calls), and the database
// is a scratch Postgres when one is reachable. Without Postgres the
// live tests skip cleanly, following the existing pattern.
//
// Run just this file with `npm run test:e2e`. The full suite (`npm
// test`) runs it too, plus scripts/check-smoke.mjs over real HTTP
// against the scratch server.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// --- Live Postgres setup ------------------------------------------------------

import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
if (!live) {
  console.log(
    "smoke: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; live smoke tests skipped."
  );
}

let dbName = null;
let liveDb = null;
let closeDb = null;
let dbMod = null;

if (live) {
  const scratch = await setupMigratedScratchDb(admin, adminUrl, "actus_smoke_test", (m) => console.log("smoke: " + m));
  dbName = scratch.dbName;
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
  if (dbName) await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  await admin.end();
});

const liveTest = live ? test : test.skip;

async function postJson(handler, url, body) {
  const res = await handler(
    new Request("http://localhost" + url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );
  const json = (await res.json().catch(() => null));
  return { status: res.status, json };
}

liveTest("seed load: the seeded install matches the seed files", async () => {
  const { runHealthChecks, expectedSeedCounts } = await import("../src/lib/health.ts");
  const report = await runHealthChecks({ db: liveDb });
  const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
  assert.equal(byId.database.status, "pass", byId.database.detail);
  assert.equal(byId.seed.status, "pass", byId.seed.detail);
  // The seeded install holds whatever the seed files say in this
  // environment: the Demo-only counts (179 / 1,839 / 151) on a public
  // checkout, the combined private counts (196 / 2,695 / 153) when
  // seed-data-private/ is present, because seedDatabase merges it.
  const expected = expectedSeedCounts();
  assert.match(byId.seed.detail, new RegExp(`${expected.databases} of ${expected.databases}`));
  assert.match(byId.seed.detail, new RegExp(`${expected.seedRows.toLocaleString("en-US")} of ${expected.seedRows.toLocaleString("en-US")}`));
  assert.match(byId.seed.detail, new RegExp(`${expected.crm} of ${expected.crm}`));
});

liveTest("database migrations: every migration file is applied", async () => {
  const { runHealthChecks, listMigrationFiles } = await import("../src/lib/health.ts");
  const files = listMigrationFiles();
  assert.ok(files.includes("0004_import_history.sql"), "the import-history migration must be listed");
  const report = await runHealthChecks({ db: liveDb });
  const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
  assert.equal(byId.migrations.status, "pass", byId.migrations.detail);
  const recorded = (await liveDb.prepare("SELECT filename FROM schema_migrations").all());
  for (const f of files) assert.ok(recorded.some((r) => r.filename === f), f + " is not recorded");
});

liveTest("sign-in: the login route rejects an unknown email with 401", async () => {
  const { POST } = await import("../src/app/api/auth/login/route.ts");
  const { status, json } = await postJson(POST, "/api/auth/login", { email: "nobody@example.com", password: "wrong-password" });
  assert.equal(status, 401);
  assert.equal(json?.error, "Invalid email or password");
});

liveTest("entity switching: the entities load, and BPIC maps to Entity 2", async () => {
  const { privateSeedDir } = await import("../src/lib/health.ts");
  const entities = (await liveDb.prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:entities' ORDER BY position ASC").all());
  const names = entities.map((r) => (JSON.parse(r.cells))[1]);
  assert.ok(names.includes("Entity 1"), names.join(", "));
  // The BPIC workspace opens in its home entity (Batch 3): opening the
  // module switches the active entity to Entity 2, instead of the rail
  // button gating on the active entity.
  const appSrc = fs.readFileSync(path.join(root, "src", "app", "erp", "crm-app.js"), "utf8");
  assert.match(appSrc, /moduleId === "bpic"[^}]*return bpicBusinessTag\(\)/);
  assert.match(appSrc, /if \(!state\.page\) ensureWorkspaceEntity\(state\.module\);/);
  // The private subpages overlay lists the BPIC group.
  if (privateSeedDir()) {
    assert.deepEqual(names, ["Entity 1", "Entity 2", "Entity 5", "Entity 6", "Entity 7"]);
    // The private subpages overlay lists the BPIC group: the 11 BPIC
    // databases plus the three workspace pages (Content calendar,
    // Diagnostic pipeline, Invoicing), 14 entries in all.
    const subpages = JSON.parse(fs.readFileSync(path.join(privateSeedDir(), "subpages.json"), "utf8"));
    assert.equal(subpages.bpic.length, 14);
    const bpicKeys = (await liveDb.prepare("SELECT key FROM seed_dbs WHERE key LIKE 'bpic:%'").all());
    assert.equal(bpicKeys.length, 11);
    const bpicRows = (await liveDb.prepare("SELECT COUNT(*) AS c FROM seed_rows WHERE db_key LIKE 'bpic:%'").get());
    assert.equal(bpicRows.c, 399);
  }
});

liveTest("view persistence: a created view stays my active view across a reconnect", async () => {
  const createView = (await import("../src/app/api/views/route.ts")).POST;
  const setActive = (await import("../src/app/api/views/active/route.ts")).POST;
  const dbKey = "projects:tasks";
  // C1: the active view is personal (business + user + database);
  // creating or switching a view never moves the team default.
  const actor = "Demo Admin";
  const teamBefore = (await liveDb.prepare("SELECT view_id FROM active_views WHERE db_key = ?").get(dbKey));
  const created = await postJson(createView, "/api/views", {
    dbKey, entity: "Entity 1", actor,
    view: { id: "v-smoke", name: "Smoke view", type: "table" },
  });
  assert.equal(created.status, 200, JSON.stringify(created.json));
  assert.equal(created.json?.ok, true);
  const mine = () => liveDb.prepare(
    "SELECT view_id FROM user_active_views WHERE entity = 'Entity 1' AND db_key = ? AND user_key LIKE '%demo%'"
  ).get(dbKey);
  assert.equal((await mine()).view_id, "v-smoke", "creating a view makes it my active view");
  // Switch away and back: my choice is stored, not session state.
  await postJson(setActive, "/api/views/active", { dbKey, viewId: "v-table", entity: "Entity 1", actor });
  await postJson(setActive, "/api/views/active", { dbKey, viewId: "v-smoke", entity: "Entity 1", actor });
  const teamAfter = (await liveDb.prepare("SELECT view_id FROM active_views WHERE db_key = ?").get(dbKey));
  assert.equal(teamAfter?.view_id, teamBefore?.view_id, "team default unchanged");
  // Reconnect (a fresh getDb on the same DATABASE_URL): the stored
  // choice survives, which is what a reload reads.
  await closeDb();
  liveDb = dbMod.getDb();
  assert.equal((await mine()).view_id, "v-smoke");
});

liveTest("record create, edit and delete through the real routes, with audit entries", async () => {
  const createRow = (await import("../src/app/api/seed-rows/create/route.ts")).POST;
  const editCell = (await import("../src/app/api/seed-rows/cell/route.ts")).POST;
  const deleteRow = (await import("../src/app/api/seed-rows/delete/route.ts")).POST;
  const { listAuditEntries } = await import("../src/lib/audit-view.ts");
  const dbKey = "projects:tasks";
  const id = "t-smoke-1";
  const cells = [id, "Smoke test task", "To do", "2026-12-10", "High", "Ron Burgundy", "Entity 1"];
  const created = await postJson(createRow, "/api/seed-rows/create", { dbKey, id, cells });
  assert.equal(created.status, 200, JSON.stringify(created.json));
  const row = (await liveDb.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get(dbKey, id));
  assert.equal((JSON.parse(row.cells))[1], "Smoke test task");
  // Edit the Status cell (seedIdx 1): the audit trail records before/after.
  const edited = await postJson(editCell, "/api/seed-rows/cell", { dbKey, rowId: id, seedIdx: 1, value: "Done" });
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  const afterEdit = (await liveDb.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get(dbKey, id));
  assert.equal((JSON.parse(afterEdit.cells))[2], "Done");
  const edits = await listAuditEntries(liveDb, { action: "edited", q: "Smoke test task" }, 10, 0);
  assert.equal(edits.total, 1);
  assert.equal(edits.entries[0].before, "To do");
  assert.equal(edits.entries[0].after, "Done");
  // Delete the row: it is gone, and the trail has a delete entry.
  const deleted = await postJson(deleteRow, "/api/seed-rows/delete", { dbKey, rowId: id });
  assert.equal(deleted.status, 200, JSON.stringify(deleted.json));
  const gone = await liveDb.prepare("SELECT id FROM seed_rows WHERE db_key = ? AND id = ?").get(dbKey, id);
  assert.equal(gone, undefined);
  const deletes = await listAuditEntries(liveDb, { action: "deleted", q: "Smoke test task" }, 10, 0);
  assert.equal(deletes.total, 1);
});

// --- My Day links ---------------------------------------------------------------

function extractFn(src, name) {
  const start = src.indexOf("      function " + name + "(");
  assert.ok(start !== -1, "could not find function " + name + " in crm-app.js");
  const next = src.indexOf("\n      function ", start + 10);
  assert.ok(next !== -1, "could not find the end of function " + name);
  return src.slice(start, next);
}

async function buildSeedFromDb(db) {
  const dbs = (await db.prepare("SELECT key, cols FROM seed_dbs").all());
  const SEED = {};
  for (const d of dbs) {
    const rows = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC").all(d.key));
    SEED[d.key] = { cols: JSON.parse(d.cols), rows: rows.map((r) => JSON.parse(r.cells)) };
  }
  const DBS = {};
  for (const name of ["deals", "contacts", "companies"]) {
    const recs = (await db.prepare("SELECT data FROM crm_records WHERE db = ? ORDER BY position ASC").all(name));
    DBS[name] = { records: recs.map((r) => JSON.parse(r.data)) };
  }
  return { SEED, DBS };
}

function loadMyDayItems(appSrc, SEED, DBS, activeEntity) {
  const isoAdd = (iso, days) => {
    const p = String(iso).split("-");
    const d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + days);
    const q = (x) => (x < 10 ? "0" : "") + x;
    return d.getFullYear() + "-" + q(d.getMonth() + 1) + "-" + q(d.getDate());
  };
  const unreachable = (name) => () => {
    throw new Error(name + " must not be called on this My Day path");
  };
  // The extracted functions are declarations in the factory body, so
  // they bind their own names there; only the names they read from
  // outside the body are factory parameters. (entityTagOf, seedRowVisible
  // and the rest must NOT be parameters: a parameter would shadow the
  // declaration.)
  const body =
    extractFn(appSrc, "capabilityBusinessTag") +
    extractFn(appSrc, "bpicBusinessTag") +
    extractFn(appSrc, "activeBusinessHasBpic") +
    extractFn(appSrc, "entityTagOf") +
    extractFn(appSrc, "dbEntityHome") +
    extractFn(appSrc, "demoHomeTag") +
    extractFn(appSrc, "isEntityScopedDb") +
    extractFn(appSrc, "seedRowVisible") +
    extractFn(appSrc, "crmCompanyById") +
    extractFn(appSrc, "crmRecordVisible") +
    extractFn(appSrc, "bpicDiagStage") +
    extractFn(appSrc, "cellText") +
    extractFn(appSrc, "myDayItems") +
    "\nreturn myDayItems;";
  const factory = new Function(
    "SEED",
    "TODAY",
    "isoAdd",
    "DBS",
    "OWNERS",
    "state",
    "mbpColIdx",
    "mbpTitleCell",
    "canAccessEntity",
    "parseRel",
    "findRec",
    "seedRow",
    "findSub",
    "BPIC_DIAG_STAGES",
    "WORKSPACE_TABS",
    "entityList",
    "researchModuleEnabled",
    body
  );
  return factory(
    SEED,
    "2026-12-09",
    isoAdd,
    DBS,
    {},
    { activeEntity },
    unreachable("mbpColIdx"),
    unreachable("mbpTitleCell"),
    () => true, // the admin can access every entity
    () => null, // plain-text cells have no relation marker
    () => null,
    () => null,
    () => null,
    ["Lead", "Diagnostic booked", "Diagnostic delivered", "Support plan proposed", "Support plan active", "Done"],
    [],
    () => (SEED["users:entities"]?.rows || []).map((r) => ({ tag: r[1], legalName: r[2], status: r[8] })),
    () => true
  );
}

liveTest("My Day links resolve to real records (Entity 1)", async () => {
  const appSrc = fs.readFileSync(path.join(root, "src", "app", "erp", "crm-app.js"), "utf8");
  const { SEED, DBS } = await buildSeedFromDb(liveDb);
  const myDayItems = loadMyDayItems(appSrc, SEED, DBS, "Entity 1");
  const items = myDayItems("Ron Burgundy", "Admin");
  const all = [...items.overdue, ...items.today, ...items.upcoming, ...items.meetingsToday, ...items.meetingsSoon];
  assert.ok(all.length > 0, "Ron Burgundy should have My Day items");
  assert.ok(items.overdue.length > 0, "the Dec 7 task should be overdue on Dec 9");
  for (const item of all) {
    assert.ok(item.open, "every My Day item carries a link");
    const resolved = await resolveOpenTarget(liveDb, item.open);
    assert.ok(resolved, `My Day link ${item.open} (${item.title}) does not resolve to a record`);
  }
});

liveTest("My Day BPIC section lists Entity 2 work with resolving links", async () => {
  const { privateSeedDir } = await import("../src/lib/health.ts");
  if (!privateSeedDir()) {
    console.log("smoke: seed-data-private/ absent, BPIC My Day check skipped.");
    return;
  }
  const appSrc = fs.readFileSync(path.join(root, "src", "app", "erp", "crm-app.js"), "utf8");
  const { SEED, DBS } = await buildSeedFromDb(liveDb);
  const myDayItems = loadMyDayItems(appSrc, SEED, DBS, "Entity 2");
  const items = myDayItems("Brendan Steele", "Admin");
  assert.equal(items.bpic.outreach.length, 51, "every To do outreach task should list");
  assert.equal(items.bpic.issues.length, 32, "every Open or In progress issue should list");
  for (const item of [...items.bpic.outreach, ...items.bpic.issues]) {
    const resolved = await resolveOpenTarget(liveDb, item.open);
    assert.ok(resolved, `BPIC My Day link ${item.open} (${item.title}) does not resolve to a record`);
  }
  // Entity 1 never sees the BPIC lists.
  const entity1 = loadMyDayItems(appSrc, SEED, DBS, "Entity 1")("Ron Burgundy", "Admin");
  assert.equal(entity1.bpic.outreach.length, 0);
  assert.equal(entity1.bpic.issues.length, 0);
});

/** True when an `open` target ("seed:module:key:id" or "crm:deals:id") points at a real row. */
async function resolveOpenTarget(db, open) {
  const parts = String(open).split(":");
  if (parts[0] === "seed" && parts.length === 4) {
    const hit = await db.prepare("SELECT id FROM seed_rows WHERE db_key = ? AND id = ?").get(parts[1] + ":" + parts[2], parts[3]);
    return !!hit;
  }
  if (parts[0] === "crm" && parts.length === 3) {
    const hit = await db.prepare("SELECT id FROM crm_records WHERE db = ? AND id = ?").get(parts[1], parts[2]);
    return !!hit;
  }
  return false;
}
