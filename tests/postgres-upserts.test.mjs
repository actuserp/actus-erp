// PostgreSQL upsert tests (ChatGPT review item 11, Dec 9, 2026).
//
// The app used to say INSERT OR REPLACE, which is SQLite syntax that
// PostgreSQL rejects with `syntax error at or near "OR"`. Every site
// was rewritten with explicit ON CONFLICT ... DO UPDATE using the
// table's real unique columns:
//
//   active_views   ON CONFLICT (db_key)
//   record_meta    ON CONFLICT (db_key, row_id)
//   meta           ON CONFLICT (key)
//
// These tests exercise the real paths: view activation, view save,
// record metadata, onboarding metadata, and the database deletion
// marker. They run against a live scratch Postgres database when one
// is reachable, and skip with a clear note when it is not.
//
// Live database selection, in order:
//   ACTUS_TEST_DATABASE_URL, DATABASE_URL, then the local defaults
//   postgresql://postgres:postgres@localhost:54322/postgres (the
//   `supabase start` Postgres) and ...:5432/postgres (a plain local
//   Postgres). The first URL that answers is used as the admin
//   connection; a scratch database actus_upsert_test_<random> is
//   created on it, migrations 0001 and 0002 are applied, and the
//   scratch database is dropped afterwards. Migration 0003 (the
//   Supabase Storage bucket) is attempted and skipped with a note
//   when the storage schema does not exist, which is the case on a
//   plain Postgres without Supabase; none of the code under test
//   touches Storage.
//
// When no live Postgres is reachable, the live tests are skipped and
// only the no-database tests run: a static scan proving no
// INSERT OR REPLACE remains in the five files, and a fake-adapter
// check that the upsert statements sent by insertMeta,
// ensureViewsExist, and resetActiveView carry ON CONFLICT.
//
// Env overrides:
//   ACTUS_TEST_DATABASE_URL - admin Postgres URL to use for the scratch
//     database (default: DATABASE_URL, then the local defaults above).
//   ACTUS_UPSERT_TEST_KEEP_DB=1 - keep the scratch database after the
//     run and print its name, instead of dropping it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const UPSERT_FILES = [
  "src/app/api/views/active/route.ts",
  // C1: creating a view sets the creator's personal choice via
  // personal-layout's upsert, not the team default.
  "src/lib/personal-layout.ts",
  "src/lib/crm-server.ts",
  "src/lib/onboarding.ts",
  "src/lib/delete-database.ts",
  "src/lib/workspace-tabs.ts",
];

// --- No-database guards (always run) --------------------------------------

test("no INSERT OR REPLACE remains in the upsert files", () => {
  for (const rel of UPSERT_FILES) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    assert.doesNotMatch(src, /INSERT\s+OR\s+REPLACE/i, `${rel} still uses SQLite INSERT OR REPLACE`);
    assert.match(src, /ON CONFLICT/i, `${rel} should carry an ON CONFLICT upsert`);
  }
});

// A fake ActusDb that records every statement and answers canned rows,
// so the upsert SQL can be checked without a database.
function fakeDb(handlers) {
  const captured = [];
  return {
    captured,
    prepare(sql) {
      captured.push(sql);
      return {
        get: async (...params) => handlers.get?.(sql, params),
        all: async (...params) => handlers.all?.(sql, params) ?? [],
        run: async (...params) => {
          handlers.run?.(sql, params);
          return { changes: 1 };
        },
      };
    },
    exec: async () => {},
    query: async () => ({ rows: [], rowCount: 0 }),
  };
}

const crmServer = await import("../src/lib/crm-server.ts");
const { insertMeta, touchMeta, ensureViewsExist, resetActiveView } = crmServer;

test("insertMeta sends an ON CONFLICT (db_key, row_id) upsert, not INSERT OR REPLACE", async () => {
  const db = fakeDb({});
  await insertMeta(db, "test:db", "r1", "2026-12-09", "Jordan Example");
  assert.equal(db.captured.length, 1);
  assert.match(db.captured[0], /ON CONFLICT \(db_key, row_id\) DO UPDATE SET/);
  assert.match(db.captured[0], /created_at = EXCLUDED\.created_at/);
  assert.doesNotMatch(db.captured[0], /INSERT OR REPLACE/i);
});

test("ensureViewsExist resets the active view with an ON CONFLICT (db_key) upsert", async () => {
  const db = fakeDb({
    get: (sql) => {
      if (sql.includes("COUNT(*) AS c FROM views")) return { c: 0 };
      if (sql.includes("FROM seed_dbs")) return { cols: JSON.stringify([["Title"], ["Status", "chip"]]) };
      return undefined;
    },
  });
  await ensureViewsExist(db, { kind: "seed", key: "test:db" });
  const active = db.captured.filter((s) => s.includes("active_views"));
  assert.equal(active.length, 1, "expected one active_views upsert, got: " + active.join(" | "));
  assert.match(active[0], /VALUES \(\?, 'v-table'\) ON CONFLICT \(db_key\) DO UPDATE SET view_id = EXCLUDED\.view_id/);
});

test("resetActiveView resets the active view with an ON CONFLICT (db_key) upsert", async () => {
  const db = fakeDb({
    get: (sql) => {
      if (sql.includes("FROM views")) return { view_id: "v-board" };
      return undefined;
    },
  });
  await resetActiveView(db, { kind: "seed", key: "test:db" });
  const active = db.captured.filter((s) => s.includes("active_views"));
  assert.equal(active.length, 1, "expected one active_views upsert, got: " + active.join(" | "));
  assert.match(active[0], /ON CONFLICT \(db_key\) DO UPDATE SET view_id = EXCLUDED\.view_id/);
});

// --- Live Postgres setup --------------------------------------------------

import { applyMigrations, createScratchDb, findLivePostgres, scratchDbUrl } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
if (!live) {
  console.log(
    "postgres-upserts: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; live upsert tests skipped."
  );
}

const dbName = live ? await createScratchDb(admin, "actus_upsert_test") : null;
let db = null;
let closeDb = null;

if (live) {
  const scratchUrl = scratchDbUrl(adminUrl, dbName);
  process.env.DATABASE_URL = scratchUrl;
  await applyMigrations(scratchUrl, (msg) => console.log("postgres-upserts: " + msg));
  const dbMod = await import("../src/lib/db.ts");
  db = dbMod.getDb();
  closeDb = dbMod.closeDb;
}

test.after(async () => {
  if (!live) return;
  if (closeDb) await closeDb();
  if (process.env.ACTUS_UPSERT_TEST_KEEP_DB) {
    console.log(`Scratch database kept: ${dbName} on ${adminUrl}`);
  } else {
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  }
  await admin.end();
});

// --- Live tests (skipped without Postgres) --------------------------------

const liveTest = live ? test : test.skip;

async function seedTestDb(key, cols) {
  await db.prepare("INSERT INTO seed_dbs (key, module, sub_key, cols) VALUES (?, ?, ?, ?)").run(
    key,
    key.split(":")[0],
    key.split(":")[1] ?? key,
    JSON.stringify(cols)
  );
}


async function seedTestUser() {
  await db.prepare("INSERT INTO seed_dbs (key, module, sub_key, cols) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO NOTHING").run(
    "users:users", "users", "users", JSON.stringify([["User"], ["Role"]])
  );
  await db.prepare("INSERT INTO seed_rows (id, db_key, position, cells) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING").run(
    "test-user-1", "users:users", 0, JSON.stringify(["U1", "Brendan Steele", "Admin"])
  );
}

liveTest("POST /api/views/active returns 200 and persists the selection", async () => {
  const { POST } = await import("../src/app/api/views/active/route.ts");
  await seedTestUser();
  await seedTestDb("test:views-db", [["Title"], ["Status", "chip"]]);
  const call = (viewId) =>
    POST(
      new Request("http://localhost/api/views/active", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dbKey: "test:views-db", viewId, actor: "Brendan Steele", entity: "Entity 1" }),
      })
    );

  const first = await call("v-table");
  assert.equal(first.status, 200, await first.text());
  // C1: clicking a view tab saves only my choice, not the team row.
  let row = await db.prepare("SELECT view_id FROM user_active_views WHERE db_key = ?").get("test:views-db");
  assert.equal(row.view_id, "v-table");

  // Switching views updates the same row instead of adding a second one:
  // this is the ON CONFLICT path, and the one that used to 500.
  const second = await call("v-board");
  assert.equal(second.status, 200, await second.text());
  const rows = await db.prepare("SELECT view_id FROM user_active_views WHERE db_key = ?").all("test:views-db");
  assert.equal(rows.length, 1, "user_active_views must hold one row per user and database");
  assert.equal(rows[0].view_id, "v-board");

  const unknown = await POST(
    new Request("http://localhost/api/views/active", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dbKey: "test:nope", viewId: "v-table" }),
    })
  );
  assert.equal(unknown.status, 404);
  const bad = await POST(
    new Request("http://localhost/api/views/active", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dbKey: "test:views-db" }),
    })
  );
  assert.equal(bad.status, 400);
});

liveTest("POST /api/views saves a view and makes it the active view", async () => {
  const { POST } = await import("../src/app/api/views/route.ts");
  await seedTestUser();
  await seedTestDb("test:views-save", [["Title"], ["Status", "chip"]]);
  const call = (view) =>
    POST(
      new Request("http://localhost/api/views", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dbKey: "test:views-save", view, actor: "Brendan Steele", entity: "Entity 1" }),
      })
    );

  const first = await call({ id: "v-board-1", name: "Board", type: "board", groupBy: "c1" });
  assert.equal(first.status, 200, await first.text());
  let row = await db.prepare("SELECT view_id FROM user_active_views WHERE db_key = ?").get("test:views-save");
  assert.equal(row.view_id, "v-board-1");

  const second = await call({ id: "v-cal-1", name: "Calendar", type: "calendar", dateBy: "c1" });
  assert.equal(second.status, 200, await second.text());
  const rows = await db.prepare("SELECT view_id FROM user_active_views WHERE db_key = ?").all("test:views-save");
  assert.equal(rows.length, 1, "user_active_views must hold one row per user and database");
  assert.equal(rows[0].view_id, "v-cal-1");
});

liveTest("record metadata: insertMeta upserts, touchMeta creates then updates", async () => {
  await insertMeta(db, "test:meta-db", "r1", "2026-12-09", "Jordan Example");
  await insertMeta(db, "test:meta-db", "r1", "2026-12-10", "Casey Sample");
  let rows = await db.prepare("SELECT * FROM record_meta WHERE db_key = ? AND row_id = ?").all("test:meta-db", "r1");
  assert.equal(rows.length, 1, "insertMeta twice must leave one row");
  assert.equal(rows[0].created_at, "2026-12-10");
  assert.equal(rows[0].created_by, "Casey Sample");

  await touchMeta(db, "test:meta-db", "r2", "Jordan Example");
  rows = await db.prepare("SELECT * FROM record_meta WHERE db_key = ? AND row_id = ?").all("test:meta-db", "r2");
  assert.equal(rows.length, 1, "touchMeta on a new row must create it");
  const createdAt = rows[0].created_at;
  await touchMeta(db, "test:meta-db", "r2", "Casey Sample");
  rows = await db.prepare("SELECT * FROM record_meta WHERE db_key = ? AND row_id = ?").all("test:meta-db", "r2");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].created_at, createdAt, "touchMeta must keep the original created_at");
  assert.equal(rows[0].updated_by, "Casey Sample");
});

liveTest("onboarding metadata: a hired applicant gets one instance and its meta rows", async () => {
  const { handleOnboardingSave } = await import("../src/lib/onboarding.ts");
  const applicants = "hr:hiring-and-applicants";
  const templates = "hr:onboarding-templates";
  const templateTasks = "hr:onboarding-template-tasks";
  const onboarding = "hr:onboarding";
  const tasks = "hr:onboarding-tasks";
  const employees = "hr:employees";
  await seedTestDb(applicants, [["Candidate"], ["Role"], ["Email"], ["Stage"]]);
  await seedTestDb(templates, [["Template"], ["Role"]]);
  await seedTestDb(templateTasks, [["Task"], ["Template"], ["Owner role"], ["Due day"]]);
  await seedTestDb(onboarding, [
    ["New hire"],
    ["Checklist"],
    ["Progress"],
    ["Starts"],
    ["Email"],
    ["Template"],
    ["Employee"],
    ["Overdue"],
  ]);
  await seedTestDb(tasks, [["Task"], ["Onboarding"], ["Owner"], ["Due"], ["Done"]]);
  await seedTestDb(employees, [["Employee"], ["Role"], ["Email"]]);

  const insertRow = async (dbKey, id, cells) => {
    const pos = await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(dbKey);
    await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
      dbKey,
      id,
      JSON.stringify(cells),
      pos.m + 1
    );
  };
  await insertRow(templates, "tpl-general", ["tpl-general", "General", "General"]);
  await insertRow(templateTasks, "tt-1", ["tt-1", "Set up laptop", "@sb:hr:onboarding-templates:tpl-general", "Coordinator", "1"]);
  const applicantCells = ["app-1", "Jordan Example", "Coordinator", "jordan@example.test", "Hired"];
  await insertRow(applicants, "app-1", applicantCells);

  const effects = await handleOnboardingSave(db, { dbKey: applicants, rowId: "app-1", after: applicantCells });
  assert.ok(effects.length > 0, "expected onboarding effects for a hired applicant");

  const instances = await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?").all(onboarding);
  assert.equal(instances.length, 1, "one onboarding instance per hired applicant");
  const instanceMeta = await db.prepare("SELECT * FROM record_meta WHERE db_key = ?").all(onboarding);
  assert.equal(instanceMeta.length, 1, "the instance gets one record_meta row");
  assert.equal(instanceMeta[0].row_id, instances[0].id);
  const taskMeta = await db.prepare("SELECT * FROM record_meta WHERE db_key = ?").all(tasks);
  assert.equal(taskMeta.length, 1, "the generated task gets one record_meta row");

  // Idempotency: a second save for the same applicant creates nothing new.
  await handleOnboardingSave(db, { dbKey: applicants, rowId: "app-1", after: applicantCells });
  const instancesAgain = await db.prepare("SELECT id FROM seed_rows WHERE db_key = ?").all(onboarding);
  assert.equal(instancesAgain.length, 1, "a re-hire must not create a second instance");
  const instanceMetaAgain = await db.prepare("SELECT * FROM record_meta WHERE db_key = ?").all(onboarding);
  assert.equal(instanceMetaAgain.length, 1, "a re-hire must not duplicate the meta row");
});

liveTest("database deletion marker: seeded databases get one, user-created ones do not", async () => {
  const { POST } = await import("../src/app/api/databases/delete/route.ts");
  const call = (dbKey) =>
    POST(
      new Request("http://localhost/api/databases/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dbKey }),
      })
    );

  await seedTestDb("test:delete-me", [["Title"]]);
  await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
    "test:delete-me",
    "row-1",
    JSON.stringify(["row-1", "Some row"]),
    0
  );
  await insertMeta(db, "test:delete-me", "row-1", "2026-12-09", "Jordan Example");

  const res = await call("test:delete-me");
  assert.equal(res.status, 200, await res.text());
  const gone = await db.prepare("SELECT key FROM seed_dbs WHERE key = ?").get("test:delete-me");
  assert.equal(gone, undefined, "the seed_dbs row must be gone");
  const marker = await db.prepare("SELECT value FROM meta WHERE key = ?").get("deleted-db:test:delete-me");
  assert.equal(marker?.value, "1", "a seeded database needs its deleted marker");
  const metaLeft = await db.prepare("SELECT * FROM record_meta WHERE db_key = ?").all("test:delete-me");
  assert.equal(metaLeft.length, 0, "the deleted database's meta rows must go");

  // Deleting it again is a 404, and the marker is not re-written as a duplicate.
  const again = await call("test:delete-me");
  assert.equal(again.status, 404);

  // A database the user created in the app needs no marker: its sidebar
  // entry lives in user_dbs, which the delete already removed.
  await seedTestDb("test:user-db", [["Title"]]);
  await db.prepare("INSERT INTO user_dbs (module, sub_key, label, icon, description) VALUES (?, ?, ?, ?, ?)").run(
    "test",
    "user-db",
    "User DB",
    "table",
    "created in the app"
  );
  const userRes = await call("test:user-db");
  assert.equal(userRes.status, 200, await userRes.text());
  const userMarker = await db.prepare("SELECT value FROM meta WHERE key = ?").get("deleted-db:test:user-db");
  assert.equal(userMarker, undefined, "a user-created database gets no deleted marker");
});
