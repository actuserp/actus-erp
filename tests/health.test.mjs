// System health page tests (Dec 9, 2026).
//
// Two layers, like the other test files:
//   1. No-database tests (always run): expected seed counts derived
//      from seed-data/, env present/missing rules, and every check
//      against a fake ActusDb adapter, plus stubbed fetch for the
//      sign-in-service probe and an injected storage list.
//   2. Live Postgres tests (skipped with a clear note when no Postgres
//      is reachable): a scratch database is migrated and seeded with
//      the real seed, then the database, migration, and seed checks
//      must pass against it. The sign-in-service and storage checks are
//      NOT asserted live: they need a running Supabase stack, which
//      the scratch database does not provide; their outcomes are
//      covered by the stubbed unit tests instead.
//
// The report is the guard for v1 scope: runHealthChecks must return
// exactly the six v1 checks, in order, and nothing else (no
// background-jobs or social-integrations rows).
//
// Env overrides:
//   ACTUS_TEST_DATABASE_URL - admin Postgres URL for the scratch
//     database (default: DATABASE_URL, then the local defaults).
//   ACTUS_HEALTH_TEST_KEEP_DB=1 - keep the scratch database after the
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

const health = await import("../src/lib/health.ts");
const {
  HEALTH_CHECK_IDS,
  checkAuth,
  checkDatabase,
  checkEnv,
  checkMigrations,
  checkSeed,
  checkStorage,
  envVarIsSet,
  expectedSeedCounts,
  runHealthChecks,
} = health;

// A fake ActusDb that answers canned rows, so the check SQL can be
// exercised without a database. Handlers route on the SQL text.
function fakeDb(handlers) {
  return {
    prepare(sql) {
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

// Run fn with process.env replaced by vars (keys absent from vars are
// deleted), then restore. The health checks read Supabase config from
// process.env at call time, so tests must not leak their stubs.
async function withEnv(vars, fn) {
  const keys = [
    "SUPABASE_URL",
    "NEXT_PUBLIC_SUPABASE_URL",
    "SUPABASE_ANON_KEY",
    "NEXT_PUBLIC_SUPABASE_ANON_KEY",
    "SUPABASE_SERVICE_ROLE_KEY",
  ];
  const saved = {};
  for (const k of keys) saved[k] = process.env[k];
  try {
    for (const k of keys) delete process.env[k];
    for (const [k, v] of Object.entries(vars)) process.env[k] = v;
    return await fn();
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

// --- Expected counts (no database) -----------------------------------------

// A path that never holds a private seed, so the public-baseline tests
// below pass on a private install too (where seed-data-private/ exists
// next to seed-data/ and expectedSeedCounts() would otherwise return
// the combined private counts).
const NO_PRIVATE_DIR = path.join(root, "tests", "no-such-private-seed-dir");

test("expected seed counts match the recorded Demo-only baseline (Dec 11, 2026)", () => {
  // Dec 11, 2026 (Batch 5): 1,839 + 19 pay stubs = 1,858. Dec 12,
  // 2026 corrective repair: + 12 sales tax lines (6 invoice lines and
  // 6 order lines) = 1,870. Dec 13, 2026 sweep: + 8 vertical
  // quote lines for Q-2001 to Q-3002 = 1,878.
  assert.deepEqual(expectedSeedCounts(path.join(root, "seed-data"), NO_PRIVATE_DIR), {
    crm: 151,
    seedRows: 1878,
    databases: 179,
  });
});

test("expected seed counts add the private seed when seed-data-private/ is present", () => {
  // A temp private dir counts with the seeder's merge rules: a new
  // database adds its rows whole, a row that updates an existing id
  // adds nothing, and the chart-of-accounts copies use the COMBINED
  // entity count. The public dir below is the real Demo-only seed
  // (151 / 1,878 / 179); the private dir is synthetic: one new entity
  // (ent2), one new database (test:things, 2 rows), one row updating
  // the existing admin (u1, adds 0), and one CRM company.
  // Combined: CRM 151 + 1 = 152; databases 179 + 1 = 180;
  // seed rows 1,878 + 3 (the new entity row + 2 test rows) + (2 entities
  // - 1) x 36 CoA copies = 1,917.
  const tmp = fs.mkdtempSync(path.join(root, "tests", ".tmp-private-"));
  try {
    const pubDir = path.join(tmp, "seed-data");
    const privDir = path.join(tmp, "seed-data-private");
    fs.mkdirSync(path.join(pubDir, "verticals"), { recursive: true });
    fs.mkdirSync(privDir, { recursive: true });
    for (const f of ["seed.json", "crm.json"]) {
      fs.copyFileSync(path.join(root, "seed-data", f), path.join(pubDir, f));
    }
    for (const f of ["agency.json", "restaurants.json"]) {
      fs.copyFileSync(path.join(root, "seed-data", "verticals", f), path.join(pubDir, "verticals", f));
    }
    const pubSeed = JSON.parse(fs.readFileSync(path.join(pubDir, "seed.json"), "utf8"));
    const privSeed = {
      "users:entities": {
        cols: pubSeed["users:entities"].cols,
        rows: [["ent2", "Entity 2", "Test Business", "", "USD", "December 31", "TEST-", "Test checking", "Active"]],
      },
      "users:users": {
        cols: pubSeed["users:users"].cols,
        rows: [["u1", "Test Admin", "Admin", "2026-12-05", "Active", 0, ""]],
      },
      "test:things": { cols: [["Name"]], rows: [["t1", "Thing one"], ["t2", "Thing two"]] },
    };
    fs.writeFileSync(path.join(privDir, "seed.json"), JSON.stringify(privSeed));
    const privCrm = {
      deals: { records: [] },
      contacts: { records: [] },
      companies: {
        records: [
          { id: "co-test", name: "Test Business", type: "Own business", entity: "Entity 2" },
        ],
      },
    };
    fs.writeFileSync(path.join(privDir, "crm.json"), JSON.stringify(privCrm));
    assert.deepEqual(expectedSeedCounts(pubDir, privDir), { crm: 152, seedRows: 1917, databases: 180 });
    // And the same public dir without the private bundle stays Demo-only.
    assert.deepEqual(expectedSeedCounts(pubDir, path.join(tmp, "no-such-private-dir")), {
      crm: 151,
      seedRows: 1878,
      databases: 179,
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// --- Env check (no database) ------------------------------------------------

const FULL_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key-for-test-only",
  SUPABASE_SERVICE_ROLE_KEY: "SECRET-SENTINEL-12345",
  DATABASE_URL: "postgresql://postgres:postgres@localhost:54322/postgres",
};

test("env check passes when all required variables are set", () => {
  const check = checkEnv({ ...FULL_ENV });
  assert.equal(check.id, "env");
  assert.equal(check.status, "pass");
  assert.match(check.detail, /3 of 3 required set/);
});

test("env check fails naming the missing required variable", () => {
  const env = { ...FULL_ENV };
  delete env.SUPABASE_SERVICE_ROLE_KEY;
  const check = checkEnv(env);
  assert.equal(check.status, "fail");
  assert.match(check.detail, /Service-role key/);
  assert.match(check.detail, /SUPABASE_SERVICE_ROLE_KEY/);
});

test("env check accepts the NEXT_PUBLIC_ twin for the Supabase URL and anon key", () => {
  const env = {
    SUPABASE_URL: "http://127.0.0.1:54321",
    SUPABASE_ANON_KEY: "anon-key-for-test-only",
    SUPABASE_SERVICE_ROLE_KEY: "SECRET-SENTINEL-12345",
  };
  assert.equal(checkEnv(env).status, "pass");
});

test("env check treats a documented .env.example placeholder as missing", () => {
  assert.equal(envVarIsSet({ NEXT_PUBLIC_SUPABASE_ANON_KEY: "paste-anon-key-from-supabase-start-output" }, "NEXT_PUBLIC_SUPABASE_ANON_KEY"), false);
  assert.equal(envVarIsSet({ SUPABASE_SERVICE_ROLE_KEY: "generate-a-long-random-secret" }, "SUPABASE_SERVICE_ROLE_KEY"), false);
  const check = checkEnv({ ...FULL_ENV, SUPABASE_SERVICE_ROLE_KEY: "generate-a-long-random-secret" });
  assert.equal(check.status, "fail");
});

test("env check never prints a value", () => {
  const check = checkEnv({ ...FULL_ENV });
  assert.doesNotMatch(check.detail, /SECRET-SENTINEL-12345/);
  const failing = checkEnv({});
  assert.doesNotMatch(failing.detail, /SECRET-SENTINEL-12345/);
});

// --- Database check (fake adapter) ------------------------------------------

test("database check passes when Postgres answers SELECT 1", async () => {
  const db = fakeDb({ get: () => ({ ok: 1 }) });
  const check = await checkDatabase(db);
  assert.equal(check.id, "database");
  assert.equal(check.status, "pass");
  assert.match(check.detail, /Postgres answered SELECT 1/);
});

test("database check fails when the query throws", async () => {
  const db = fakeDb({
    get: () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:54322");
    },
  });
  const check = await checkDatabase(db);
  assert.equal(check.status, "fail");
  assert.match(check.detail, /ECONNREFUSED/);
});

// --- Migration check (fake adapter) -----------------------------------------

function migrationDb({ app = ["0001_initial_schema.sql", "0002_login_attempts.sql", "0003_storage.sql", "0004_import_history.sql", "0005_audit_details.sql", "0006_ai_section.sql", "0007_constraint_visibility.sql", "0008_proposal_signing.sql", "0009_plaid.sql", "0010_bank_feed_posting.sql", "0011_column_access_and_order.sql", "0012_bank_feed_entity.sql", "0013_dashboard_blocks.sql", "0014_workspace_tabs.sql", "0015_team_channels.sql"], cli = [] }) {
  return fakeDb({
    all: (sql) => {
      if (sql.includes("FROM schema_migrations") && !sql.includes("supabase_migrations")) {
        return app.map((filename) => ({ filename }));
      }
      if (sql.includes("supabase_migrations.schema_migrations")) {
        return cli.map((version) => ({ version }));
      }
      return [];
    },
  });
}

test("migration check passes when all files are recorded as applied", async () => {
  const check = await checkMigrations(migrationDb({}));
  assert.equal(check.id, "migrations");
  assert.equal(check.status, "pass");
  assert.match(check.detail, /15 of 15 applied/);
  assert.match(check.detail, /0001_initial_schema\.sql/);
});

test("migration check fails naming the missing file", async () => {
  const db = migrationDb({ app: ["0001_initial_schema.sql", "0002_login_attempts.sql"] });
  const check = await checkMigrations(db);
  assert.equal(check.status, "fail");
  assert.match(check.detail, /0003_storage\.sql/);
  assert.match(check.detail, /2 of 15 applied/);
});

test("migration check counts a CLI-only version as applied by its prefix", async () => {
  // A database started by `supabase start`: the app table is empty,
  // the CLI history lists versions 0001-0015.
  const db = migrationDb({ app: [], cli: ["0001", "0002", "0003", "0004", "0005", "0006", "0007", "0008", "0009", "0010", "0011", "0012", "0013", "0014", "0015"] });
  const check = await checkMigrations(db);
  assert.equal(check.status, "pass");
  assert.match(check.detail, /15 of 15 applied/);
});

test("migration check fails when no migration files exist on disk", async () => {
  const check = await checkMigrations(fakeDb({}), path.join(root, "tests"));
  assert.equal(check.status, "fail");
  assert.match(check.detail, /No migration files/);
});

// --- Seed check (fake adapter) ----------------------------------------------

function seedDb(counts) {
  return fakeDb({
    get: (sql) => {
      if (sql.includes("FROM seed_dbs")) return { c: counts.databases };
      if (sql.includes("FROM seed_rows")) return { c: counts.seedRows };
      if (sql.includes("FROM crm_records")) return { c: counts.crm };
      return undefined;
    },
  });
}

test("seed check passes when live counts match the seed files", async () => {
  const check = await checkSeed(seedDb({ databases: 179, seedRows: 1878, crm: 151 }), undefined, NO_PRIVATE_DIR);
  assert.equal(check.id, "seed");
  assert.equal(check.status, "pass");
  assert.match(check.detail, /179 of 179/);
  assert.match(check.detail, /1,878 of 1,878/);
  assert.match(check.detail, /151 of 151/);
});

test("seed check fails naming the mismatch, the way the audit caught it", async () => {
  // The Dec 9 audit found 199 databases and 103 CRM records live
  // against the expected 196 / 153; on the Demo-only seed the expected
  // numbers are 179 / 151.
  const check = await checkSeed(seedDb({ databases: 199, seedRows: 2692, crm: 103 }), undefined, NO_PRIVATE_DIR);
  assert.equal(check.status, "fail");
  assert.match(check.detail, /199 of 179/);
  assert.match(check.detail, /103 of 151/);
});

test("seed check fails when the seed tables are missing", async () => {
  const db = fakeDb({
    get: () => {
      throw new Error('relation "seed_dbs" does not exist');
    },
  });
  const check = await checkSeed(db, undefined, NO_PRIVATE_DIR);
  assert.equal(check.status, "fail");
  assert.match(check.detail, /seed tables missing|not set up/i);
});

// --- Sign-in-service check (stubbed fetch) -----------------------------------

const okFetch = async () => new Response(JSON.stringify({ name: "gotrue" }), { status: 200 });
const refusedFetch = async () => {
  throw new Error("fetch failed");
};

test("auth check passes when the Auth health endpoint answers", async () => {
  const check = await withEnv(
    { NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key" },
    () => checkAuth(okFetch)
  );
  assert.equal(check.id, "auth");
  assert.equal(check.status, "pass");
  assert.match(check.detail, /127\.0\.0\.1:54321/);
});

test("auth check fails when Supabase is not configured, without signing anyone in", async () => {
  let fetched = false;
  const check = await withEnv({}, () =>
    checkAuth(async () => {
      fetched = true;
      return new Response("{}", { status: 200 });
    })
  );
  assert.equal(check.status, "fail");
  assert.equal(fetched, false, "an unconfigured auth check must not make a request");
  assert.match(check.detail, /not configured/);
});

test("auth check fails when the Auth service does not answer", async () => {
  const check = await withEnv(
    { NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key" },
    () => checkAuth(refusedFetch)
  );
  assert.equal(check.status, "fail");
  assert.match(check.detail, /did not answer/);
});

test("auth check fails when the Auth service answers a non-200 status", async () => {
  const check = await withEnv(
    { NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key" },
    () => checkAuth(async () => new Response("{}", { status: 503 }))
  );
  assert.equal(check.status, "fail");
  assert.match(check.detail, /503/);
});

// --- Storage check (injected list) -------------------------------------------

test("storage check fails when Storage is not configured", async () => {
  const check = await withEnv({}, () => checkStorage(async () => ({ error: null })));
  assert.equal(check.id, "storage");
  assert.equal(check.status, "fail");
  assert.match(check.detail, /not configured/);
});

test("storage check passes when the bucket answers a list request", async () => {
  const check = await withEnv(
    { NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321", SUPABASE_SERVICE_ROLE_KEY: "service-key" },
    () => checkStorage(async () => ({ error: null }))
  );
  assert.equal(check.status, "pass");
  assert.match(check.detail, /actus-uploads reachable/);
});

test("storage check fails naming the bucket when the bucket is missing", async () => {
  const check = await withEnv(
    { NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321", SUPABASE_SERVICE_ROLE_KEY: "service-key" },
    () => checkStorage(async () => ({ error: { message: "Bucket not found" } }))
  );
  assert.equal(check.status, "fail");
  assert.match(check.detail, /actus-uploads missing/);
});

// --- Whole report ------------------------------------------------------------

test("runHealthChecks returns exactly the six v1 checks, in order", async () => {
  const db = fakeDb({
    get: (sql) => {
      if (sql.includes("SELECT 1")) return { ok: 1 };
      if (sql.includes("FROM seed_dbs")) return { c: 179 };
      if (sql.includes("FROM seed_rows")) return { c: 1878 };
      if (sql.includes("FROM crm_records")) return { c: 151 };
      return undefined;
    },
    all: (sql) => {
      if (sql.includes("FROM schema_migrations") && !sql.includes("supabase_migrations")) {
        return [
          { filename: "0001_initial_schema.sql" },
          { filename: "0002_login_attempts.sql" },
          { filename: "0003_storage.sql" },
          { filename: "0004_import_history.sql" },
          { filename: "0005_audit_details.sql" },
          { filename: "0006_ai_section.sql" },
          { filename: "0007_constraint_visibility.sql" },
          { filename: "0008_proposal_signing.sql" },
          { filename: "0009_plaid.sql" },
          { filename: "0010_bank_feed_posting.sql" },
          { filename: "0011_column_access_and_order.sql" },
          { filename: "0012_bank_feed_entity.sql" },
          { filename: "0013_dashboard_blocks.sql" },
          { filename: "0014_workspace_tabs.sql" },
          { filename: "0015_team_channels.sql" },
        ];
      }
      return [];
    },
  });
  const report = await withEnv({ ...FULL_ENV }, () =>
    runHealthChecks({ db, fetchImpl: okFetch, storageList: async () => ({ error: null }), privateDir: NO_PRIVATE_DIR })
  );
  assert.deepEqual(
    report.checks.map((c) => c.id),
    [...HEALTH_CHECK_IDS]
  );
  assert.equal(report.checks.length, 6);
  assert.equal(report.ok, true);
  assert.ok(report.checkedAt);
});

test("runHealthChecks reports fail when one check fails, and never throws", async () => {
  const throwingDb = fakeDb({
    get: () => {
      throw new Error("database is down");
    },
    all: () => {
      throw new Error("database is down");
    },
  });
  const report = await withEnv({ ...FULL_ENV }, () =>
    runHealthChecks({ db: throwingDb, fetchImpl: okFetch, storageList: async () => ({ error: null }), privateDir: NO_PRIVATE_DIR })
  );
  assert.equal(report.checks.length, 6);
  assert.equal(report.ok, false);
  assert.equal(report.checks.find((c) => c.id === "database")?.status, "fail");
  assert.equal(report.checks.find((c) => c.id === "auth")?.status, "pass");
});

// --- Route gate ---------------------------------------------------------------

test("GET /api/health is admin-gated: signed-out callers get 401", async () => {
  const { GET } = await import("../src/app/api/health/route.ts");
  const res = await GET(new Request("http://localhost/api/health"));
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.equal(body.error, "Not signed in");
});

test("GET /api/health refuses non-admin roles in code", () => {
  const src = fs.readFileSync(path.join(root, "src", "app", "api", "health", "route.ts"), "utf8");
  assert.match(src, /getSessionUser/);
  assert.match(src, /session\.role !== "Admin"/);
  assert.match(src, /403/);
});

test("health page fetches the report and has a Recheck button", () => {
  const src = fs.readFileSync(path.join(root, "src", "app", "health", "page.tsx"), "utf8");
  assert.match(src, /\/api\/health/);
  assert.match(src, /Recheck/);
});

// --- Live Postgres setup ------------------------------------------------------

import { applyMigrations, createScratchDb, findLivePostgres, scratchDbUrl } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
if (!live) {
  console.log(
    "health: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; live health tests skipped."
  );
}

const dbName = live ? await createScratchDb(admin, "actus_health_test") : null;
let liveDb = null;
let closeDb = null;

if (live) {
  const scratchUrl = scratchDbUrl(adminUrl, dbName);
  process.env.DATABASE_URL = scratchUrl;
  await applyMigrations(scratchUrl, (msg) => console.log("health: " + msg));
  // applyMigrations runs the files but does not record them; record
  // every migration filename the way scripts/db-migrate.mjs does on a
  // Supabase Postgres, where all of them apply. (On a plain Postgres
  // 0003 is skipped by applyMigrations for lack of a storage schema,
  // so the 0003 row here is a fixture for the check's history-reading
  // logic, not proof that 0003 applied.)
  const { Client } = await import("pg");
  const recorder = new Client({ connectionString: scratchUrl });
  await recorder.connect();
  try {
    await recorder.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (filename TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())"
    );
    for (const f of ["0001_initial_schema.sql", "0002_login_attempts.sql", "0003_storage.sql", "0004_import_history.sql", "0005_audit_details.sql", "0006_ai_section.sql", "0007_constraint_visibility.sql", "0008_proposal_signing.sql", "0009_plaid.sql", "0010_bank_feed_posting.sql", "0011_column_access_and_order.sql", "0012_bank_feed_entity.sql", "0013_dashboard_blocks.sql", "0014_workspace_tabs.sql", "0015_team_channels.sql"]) {
      await recorder.query("INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING", [f]);
    }
  } finally {
    await recorder.end();
  }
  const dbMod = await import("../src/lib/db.ts");
  liveDb = dbMod.getDb();
  closeDb = dbMod.closeDb;
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(liveDb);
  await closeDb();
  // Reopen for the tests below: getDb() caches the client per process,
  // and closeDb dropped it, so the next getDb() reconnects.
  liveDb = dbMod.getDb();
}

test.after(async () => {
  if (!live) return;
  if (closeDb) await closeDb();
  if (process.env.ACTUS_HEALTH_TEST_KEEP_DB) {
    console.log(`Scratch database kept: ${dbName} on ${adminUrl}`);
  } else {
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  }
  await admin.end();
});

// --- Live tests (skipped without Postgres) ------------------------------------

const liveTest = live ? test : test.skip;

liveTest("live database, migration, and seed checks pass on a migrated and seeded database", async () => {
  const report = await runHealthChecks({ db: liveDb });
  assert.equal(report.checks.length, 6);
  const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
  assert.equal(byId.database.status, "pass", byId.database.detail);
  assert.equal(byId.migrations.status, "pass", byId.migrations.detail);
  assert.equal(byId.seed.status, "pass", byId.seed.detail);
  // The seeded database holds whatever the seed files say in this
  // environment: the Demo-only counts (179 / 1,839 / 151) on a public
  // checkout, the combined private counts (196 / 2,695 / 153) when
  // seed-data-private/ is present, because seedDatabase merges it.
  const expected = expectedSeedCounts();
  const fmt = (n) => n.toLocaleString("en-US");
  assert.match(byId.seed.detail, new RegExp(`${expected.databases} of ${expected.databases}`));
  assert.match(byId.seed.detail, new RegExp(`${fmt(expected.seedRows)} of ${fmt(expected.seedRows)}`));
  assert.match(byId.seed.detail, new RegExp(`${expected.crm} of ${expected.crm}`));
});
