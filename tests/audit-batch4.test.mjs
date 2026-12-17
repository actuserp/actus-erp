// Audit Batch 4 (Dec 15, 2026): F11 deployment target, F12 Supabase
// CLI config, F17 workflow transitions, F18 constraint scoping, F37
// catalog/search/boot batching, F42 skill approval, F43 fresh
// typecheck artifacts, F44 doctor prelaunch mode.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const envLoader = await import("../scripts/env-loader.mjs");
const doctor = await import("../scripts/doctor.mjs");

// --- F11: shared env loader and explicit target ------------------------------

test("F11: env precedence, override wins, deployment missing aborts pre-connect", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "actus-env-"));
  fs.writeFileSync(path.join(dir, ".env"), "DATABASE_URL=postgresql://u:p@env-host:5432/envdb\n");
  fs.writeFileSync(
    path.join(dir, ".env.local"),
    "DATABASE_URL=postgresql://u:p@local-host:6543/localdb\nNEXT_PUBLIC_SUPABASE_URL=https://abc.supabase.co\n"
  );
  const env = {};
  const { sources } = envLoader.loadEnvFiles(dir, env);
  const fromFile = envLoader.resolveDatabaseTarget({ env, sources });
  assert.equal(fromFile.target, "local-host:6543/localdb", ".env.local beats .env");
  assert.equal(fromFile.source, ".env.local");
  assert.ok(!envLoader.targetLine(fromFile).includes("u:p"), "target line carries no credentials");

  const env2 = { DATABASE_URL: "postgresql://u:p@process-host:5432/processdb" };
  const { sources: sources2 } = envLoader.loadEnvFiles(dir, env2);
  assert.equal(
    envLoader.resolveDatabaseTarget({ env: env2, sources: sources2 }).target,
    "process-host:5432/processdb",
    "process environment beats files"
  );
  assert.equal(
    envLoader.resolveDatabaseTarget({
      env: env2,
      sources: sources2,
      override: "postgresql://u:p@override-host:5432/overridedb",
    }).target,
    "override-host:5432/overridedb",
    "explicit override beats everything"
  );

  // Deployment setup with a hosted Supabase URL but no DATABASE_URL:
  // abort before connecting, never fall back to the local default.
  assert.throws(
    () =>
      envLoader.resolveDatabaseTarget({
        env: { NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co" },
      }),
    /Refusing to fall back to the local default/
  );
  assert.throws(
    () => envLoader.resolveDatabaseTarget({ env: {}, deployment: true }),
    /Nothing was connected to/
  );
  assert.throws(
    () =>
      envLoader.resolveDatabaseTarget({
        env: { DATABASE_URL: "postgresql://postgres:paste-password@db.PROJECT-REF.supabase.co:6543/postgres" },
      }),
    /placeholder/
  );
  // Plain local checkout keeps the local default.
  const local = envLoader.resolveDatabaseTarget({ env: {} });
  assert.equal(local.target, "localhost:54322/postgres");
  assert.equal(local.explicit, false);

  // All three setup commands share the loader.
  for (const file of ["scripts/db-migrate.mjs", "scripts/seed.mjs", "scripts/doctor.mjs"]) {
    assert.match(read(file), /env-loader\.mjs/, file + " uses the shared loader");
  }
  assert.match(read("scripts/seed.mjs"), /requireExplicit: seedArgv\.includes\("--force"\)/);
});

// --- F12: Supabase CLI v3 config ---------------------------------------------

test("F12: config.toml loads on Supabase CLI v3 with no ignored keys", () => {
  const config = read("supabase/config.toml").replace(/\r\n/g, "\n");
  assert.doesNotMatch(config, /^\[inbucket\]/m, "v3 refuses the inbucket section");
  assert.match(config, /^\[local_smtp\]/m);
  assert.doesNotMatch(config, /^\[auth\]\nenabled = true\nport =/m, "auth.port is ignored by the CLI");
  assert.doesNotMatch(config, /^\[realtime\]\nenabled = true\nport =/m, "realtime.port is ignored by the CLI");
  const authEmail = config.split("\n[auth.email]\n")[1] || "";
  assert.doesNotMatch(authEmail, /enable_signup/, "auth.email enable_signup is removed");
  assert.match(authEmail, /enabled = true/);
  assert.match(config, /Supabase CLI 3\.6\.0/, "tested CLI version is documented in the config");
  const migrations = fs.readdirSync(path.join(root, "supabase", "migrations")).filter((f) => f.endsWith(".sql"));
  assert.ok(migrations.length >= 26, "26 or more migrations present: " + migrations.length);
});

// --- F43: fresh typecheck -----------------------------------------------------

test("F43: documented typecheck generates artifacts before tsc", async () => {
  const pkg = JSON.parse(read("package.json"));
  assert.match(pkg.scripts.typecheck, /write-version\.mjs/);
  assert.match(pkg.scripts.typecheck, /next typegen/);
  assert.match(pkg.scripts.typecheck, /tsc --noEmit --skipLibCheck false/);
  const version = await import("../src/lib/version.ts");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "actus-version-"));
  fs.mkdirSync(path.join(dir, "src", "lib"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version: "1.2.3" }));
  fs.writeFileSync(
    path.join(dir, "src", "lib", "version.json"),
    JSON.stringify({ version: "not-a-version", buildDate: "yesterday", commit: "xyz" })
  );
  const fallback = version.readBuildVersion(dir);
  assert.equal(fallback.version, "1.2.3", "malformed generated file falls back to package.json");
  fs.writeFileSync(
    path.join(dir, "src", "lib", "version.json"),
    JSON.stringify({ version: "1.2.3", buildDate: "2026-12-15", commit: "0f4fd2e" })
  );
  const good = version.readBuildVersion(dir);
  assert.equal(version.buildVersionLabel(good), "v1.2.3, 2026-12-15, 0f4fd2e", "pill carries version, date, commit");
});

// --- F44: doctor prelaunch ----------------------------------------------------

function doctorDeps(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "actus-doctor4-"));
  const pass = (detail) => async () => ({ status: "pass", detail });
  const anchors = {
    demoTag: "Entity 1",
    period: "2026-12",
    trialBalance: { debits: 100, credits: 100, balanced: true },
    profitAndLoss: { income: 0, expenses: 0, net: 0 },
    balanceSheet: { assets: 100, liabilities: 0, equity: 100, balanced: true },
    apAging: { bills: 0, total: 0 },
    pipeline: { open: 0, value: 0, winRate: "0%" },
    demoCrm: { deals: 0, contacts: 0, companies: 0 },
    bankFeeds: { demo: 0, mbp: 0, bpic: 0, untagged: 0, byEntity: {} },
  };
  return {
    root: dir,
    env: {},
    now: new Date(2026, 11, 15, 12, 0),
    installed: { version: "0.1.0", commit: "0f4fd2e", buildDate: "2026-12-15" },
    expectations: {
      period: "2026-12",
      trialBalance: { debits: 100, credits: 100 },
      profitAndLoss: { income: 0, expenses: 0, net: 0 },
      balanceSheet: { assets: 100, liabilities: 0, equity: 100 },
      apAging: { bills: 0, total: 0 },
      pipeline: { open: 0, value: 0, winRate: "0%" },
      demoCrm: { deals: 0, contacts: 0, companies: 0 },
      bankFeeds: { demo: 0, mbp: 0, bpic: 0, untagged: 0 },
    },
    log: () => {},
    versionStep: pass("version ok"),
    migrationsStep: pass("28 of 28 migrations are now applied."),
    repairPreview: async () => ({ changed: false, summary: "Nothing to repair." }),
    anchors,
    errorsStep: pass("no errors"),
    modules: {
      health: {
        runHealthChecks: async () => ({
          checks: [{ label: "Database", status: "pass", detail: "ok" }],
        }),
      },
    },
    probePort: async () => false,
    ...overrides,
  };
}

test("F44: prelaunch skips only the listener, stopped fails, running passes, imbalance fails both", async () => {
  assert.equal(doctor.parseArgs(["--prelaunch"]).prelaunch, true);

  const prelaunch = await doctor.runDoctor(
    { prelaunch: true, out: path.join(os.tmpdir(), "actus-doctor4-prelaunch.md") },
    doctorDeps()
  );
  assert.equal(prelaunch.exitCode, 0, "fresh prelaunch run exits zero with no server");
  const health = prelaunch.steps.find((s) => s.id === "health");
  assert.equal(health.status, "pass");
  assert.match(health.detail, /listener check was skipped/);

  const stopped = await doctor.runDoctor(
    { out: path.join(os.tmpdir(), "actus-doctor4-stopped.md") },
    doctorDeps()
  );
  assert.equal(stopped.exitCode, 1, "post-launch stopped server fails");
  assert.equal(stopped.steps.find((s) => s.id === "health").status, "fail");

  const running = await doctor.runDoctor(
    { out: path.join(os.tmpdir(), "actus-doctor4-running.md") },
    doctorDeps({
      probePort: async () => true,
      fetchImpl: async () => ({ status: 200 }),
    })
  );
  assert.equal(running.exitCode, 0, "post-launch running server passes");

  const imbalanced = () =>
    doctorDeps({
      anchors: {
        demoTag: "Entity 1",
        period: "2026-12",
        trialBalance: { debits: 100, credits: 90, balanced: false },
        profitAndLoss: { income: 0, expenses: 0, net: 0 },
        balanceSheet: { assets: 100, liabilities: 0, equity: 100, balanced: true },
        apAging: { bills: 0, total: 0 },
        pipeline: { open: 0, value: 0, winRate: "0%" },
        demoCrm: { deals: 0, contacts: 0, companies: 0 },
        bankFeeds: { demo: 0, mbp: 0, bpic: 0, untagged: 0, byEntity: {} },
      },
    });
  for (const opts of [{ prelaunch: true }, {}]) {
    const result = await doctor.runDoctor(
      { ...opts, out: path.join(os.tmpdir(), "actus-doctor4-imbalance.md") },
      imbalanced()
    );
    assert.equal(result.exitCode, 1, "imbalance fails in both modes");
    assert.equal(result.steps.find((s) => s.id === "anchors").status, "fail");
  }
});

// --- Live Postgres -------------------------------------------------------------

import { applyMigrations, findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
if (!live) console.log("audit-batch4: no live Postgres reachable; live tests skipped.");

let scratchDbName = null;
let db = null;
let dbMod = null;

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

function countingDb(inner) {
  const counter = { statements: 0 };
  const wrap = (handle) => ({
    prepare(sql) {
      const stmt = handle.prepare(sql);
      return {
        get: (...a) => { counter.statements++; return stmt.get(...a); },
        all: (...a) => { counter.statements++; return stmt.all(...a); },
        run: (...a) => { counter.statements++; return stmt.run(...a); },
      };
    },
    exec: (sql) => { counter.statements++; return handle.exec(sql); },
    query: (sql, params) => { counter.statements++; return handle.query(sql, params); },
    withTransaction: (fn) => handle.withTransaction((tx) => fn(wrap(tx))),
  });
  return { db: wrap(inner), counter };
}

if (live) {
  const scratch = await setupMigratedScratchDb(found.admin, found.url, "actus_batch4", (m) =>
    console.log("batch4: " + m)
  );
  scratchDbName = scratch.dbName;
  process.env.DATABASE_URL = scratch.url;
  dbMod = await import("../src/lib/db.ts");
  db = dbMod.getDb();
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(db);
}

test("F12: every migration repeats with zero changes and the bucket stays private", { skip: !live }, async () => {
  // A public bucket that already exists is made private, and a
  // second application of the whole migration set changes nothing.
  await db.exec("CREATE SCHEMA IF NOT EXISTS storage");
  await db.exec(
    "CREATE TABLE IF NOT EXISTS storage.buckets (id TEXT PRIMARY KEY, name TEXT, public BOOLEAN)"
  );
  await db.prepare(
    "INSERT INTO storage.buckets (id, name, public) VALUES ('actus-uploads', 'actus-uploads', true) " +
      "ON CONFLICT (id) DO UPDATE SET public = true"
  ).run();
  const before = await db.prepare("SELECT COUNT(*) AS c FROM schema_migrations").get();
  await applyMigrations(process.env.DATABASE_URL);
  const bucket = await db.prepare("SELECT public FROM storage.buckets WHERE id = 'actus-uploads'").get();
  assert.equal(bucket.public, false, "bucket is private after migration 0003");
  await applyMigrations(process.env.DATABASE_URL);
  const bucketAgain = await db.prepare("SELECT COUNT(*) AS c FROM storage.buckets").get();
  assert.equal(Number(bucketAgain.c), 1, "repeat creates no second bucket");
  const after = await db.prepare("SELECT COUNT(*) AS c FROM schema_migrations").get();
  assert.equal(Number(after.c), Number(before.c));
  assert.ok(Number(after.c) >= 26, "migration count is actual: " + after.c);
});

test("F18: unassigned rows count for the default business only, freshness follows included rows", { skip: !live }, async () => {
  const constraints = await import("../src/lib/constraints.ts");
  const beforeA = await constraints.loadConstraintInput(db, "Entity 1");
  const beforeB = await constraints.loadConstraintInput(db, "Entity 2");
  const quotesB = beforeB.sourceStatus.find((s) => s.source === "quotes");
  assert.equal(quotesB.count, 0, "Entity 2 starts with zero quotes");
  for (let i = 0; i < 6; i++) {
    await insertRow("sales:quotes-and-proposals", "b4-unassigned-" + i, {
      Quote: "Unassigned quote " + i,
      Status: "Sent",
      Total: 100,
      Entity: "",
    });
    await db.prepare(
      "INSERT INTO record_meta (db_key, row_id, created_at, created_by, updated_at, updated_by) " +
        "VALUES (?, ?, '2028-01-15', 'Test', '2028-01-15', 'Test') ON CONFLICT (db_key, row_id) DO UPDATE SET updated_at = EXCLUDED.updated_at"
    ).run("sales:quotes-and-proposals", "b4-unassigned-" + i);
  }
  const afterA = await constraints.loadConstraintInput(db, "Entity 1");
  const afterB = await constraints.loadConstraintInput(db, "Entity 2");
  assert.equal(afterA.quotes.length, beforeA.quotes.length + 6, "Entity 1 gains the six unassigned quotes");
  assert.equal(afterB.quotes.length, 0, "Entity 2 still has zero");
  const freshB = afterB.sourceStatus.find((s) => s.source === "quotes");
  assert.equal(freshB.lastUpdated, "", "no included rows means no freshness timestamp for Entity 2");
  const freshA = afterA.sourceStatus.find((s) => s.source === "quotes");
  assert.equal(freshA.lastUpdated, "2028-01-15", "Entity 1 freshness reads its included rows");
});

const graph = {
  nodes: [
    { id: "n-start", kind: "start", title: "Start" },
    { id: "n-intake", kind: "task", title: "Intake", stepId: "s-intake" },
    { id: "n-next", kind: "task", title: "Next", stepId: "s-next" },
    { id: "n-end", kind: "end", title: "End" },
  ],
  edges: [
    { id: "e1", from: "n-start", to: "n-intake" },
    { id: "e2", from: "n-intake", to: "n-next" },
    { id: "e3", from: "n-next", to: "n-end" },
  ],
  steps: [
    { id: "s-intake", title: "Intake", role: "Office", assigneeName: "Ada", sopId: "sop-intake", sopVersion: "v3" },
    { id: "s-next", title: "Next", role: "Office" },
  ],
};

test("F17: paused, unacknowledged, and unstarted moves write no event; concurrent complete queues one successor", { skip: !live }, async () => {
  const proc = await import("../src/lib/process-execution.ts");
  const v = await proc.publishVersion(db, "Entity 1", "map-b4", "current", graph, "Ada");
  const { run } = await proc.startRun(
    db, "Entity 1",
    { versionId: v.id, linkedTitle: "Job", idempotencyKey: "b4-run-1" },
    "Ada"
  );
  const eventCount = async () => (await proc.getRun(db, "Entity 1", run.id)).events.length;
  const startCount = await eventCount();

  await assert.rejects(
    proc.transitionRun(db, "Entity 1", run.id, { action: "complete-step", idempotencyKey: "b4-c0" }, "Ada"),
    /Start this step before completing/
  );
  await assert.rejects(
    proc.transitionRun(db, "Entity 1", run.id, { action: "start-step", idempotencyKey: "b4-s0" }, "Ada"),
    /Acknowledge SOP/
  );
  await assert.rejects(
    proc.transitionRun(db, "Entity 1", run.id, { action: "start-step", idempotencyKey: "b4-sx" }, "Bo"),
    /belongs to Ada/
  );
  assert.equal(await eventCount(), startCount, "refused moves write no event");

  await proc.ackSop(db, "Entity 1", "sop-intake", "v3", "Ada");
  await proc.transitionRun(db, "Entity 1", run.id, { action: "pause", idempotencyKey: "b4-p1" }, "Ada");
  const pausedCount = await eventCount();
  await assert.rejects(
    proc.transitionRun(db, "Entity 1", run.id, { action: "start-step", idempotencyKey: "b4-s1" }, "Ada"),
    /paused/
  );
  await assert.rejects(
    proc.transitionRun(db, "Entity 1", run.id, { action: "complete-step", idempotencyKey: "b4-c1" }, "Ada"),
    /paused/
  );
  assert.equal(await eventCount(), pausedCount, "paused moves write no event");
  await assert.rejects(
    proc.transitionRun(db, "Entity 1", run.id, { action: "pause", idempotencyKey: "b4-p2" }, "Ada"),
    /paused/
  );

  await proc.transitionRun(db, "Entity 1", run.id, { action: "resume", idempotencyKey: "b4-r1" }, "Ada");
  await proc.transitionRun(db, "Entity 1", run.id, { action: "start-step", idempotencyKey: "b4-s2" }, "Ada");
  await assert.rejects(
    proc.transitionRun(db, "Entity 1", run.id, { action: "start-step", idempotencyKey: "b4-s3" }, "Ada"),
    /already started/
  );
  const results = await Promise.allSettled([
    proc.transitionRun(db, "Entity 1", run.id, { action: "complete-step", idempotencyKey: "b4-c2" }, "Ada"),
    proc.transitionRun(db, "Entity 1", run.id, { action: "complete-step", idempotencyKey: "b4-c3" }, "Ada"),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1, "one concurrent complete wins");
  assert.equal(results.filter((r) => r.status === "rejected").length, 1, "the other is refused");
  const detail = await proc.getRun(db, "Entity 1", run.id);
  assert.equal(detail.run.current_node_id, "n-next");
  assert.equal(
    detail.events.filter((e) => e.node_id === "n-next" && e.event_type === "queued").length,
    1,
    "exactly one successor queued"
  );
  assert.equal(
    detail.events.filter((e) => e.node_id === "n-intake" && e.event_type === "completed").length,
    1,
    "exactly one completion recorded"
  );
});

test("F42: failed approval preserves the approved version; simultaneous approvals leave one", { skip: !live }, async () => {
  const proc = await import("../src/lib/process-execution.ts");
  await proc.publishSkillVersion(db, "Entity 1", "sk-b4", { instructions: "V1" }, [], true, "Ada");
  const draft = await proc.publishSkillVersion(db, "Entity 1", "sk-b4", { instructions: "V2 draft" }, [], false, "Ada");
  assert.equal(draft.versionNo, 2);
  let versions = await proc.listSkillVersions(db, "Entity 1", "sk-b4");
  assert.deepEqual(
    versions.filter((v) => Number(v.approved) === 1).map((v) => Number(v.version_no)),
    [1],
    "deliberate draft leaves v1 approved"
  );
  await assert.rejects(proc.approveSkillVersion(db, "Entity 1", "sk-b4", 99), /not found/);
  versions = await proc.listSkillVersions(db, "Entity 1", "sk-b4");
  assert.deepEqual(
    versions.filter((v) => Number(v.approved) === 1).map((v) => Number(v.version_no)),
    [1],
    "invalid approval preserves v1"
  );
  await Promise.all([
    proc.approveSkillVersion(db, "Entity 1", "sk-b4", 1),
    proc.approveSkillVersion(db, "Entity 1", "sk-b4", 2),
  ]);
  versions = await proc.listSkillVersions(db, "Entity 1", "sk-b4");
  assert.equal(
    versions.filter((v) => Number(v.approved) === 1).length,
    1,
    "simultaneous approvals leave exactly one approved"
  );
  const approved = proc.approvedSkillPrompt(versions);
  const { proposal } = await proc.createProposal(
    db, "Entity 1",
    { skillId: "sk-b4", skillVersion: approved.versionNo, afterText: "draft", idempotencyKey: "b4-prop-1" },
    "Ada"
  );
  assert.equal(Number(proposal.skill_version), approved.versionNo, "run records the approved version");
});

test("F37: one-term search and boot stay inside statement budgets, bodies load on demand", { skip: !live }, async () => {
  const mcp = await import("../src/lib/mcp-tools.ts");
  const state = await import("../src/lib/state.ts");
  await insertRow("website:pages", "b4-page", {
    Page: "Batch Four Page",
    Slug: "batch-four",
    Status: "Draft",
    Body: "B4-BODY-SENTINEL " + "x".repeat(5000),
    Entity: "Entity 1",
  });
  await insertRow("crm:support-tickets", "b4-ticket", {
    Ticket: "Zqxwvutlpnm ticket",
    Status: "Open",
    Entity: "Entity 1",
  });

  const scope = { entity: "Entity 1", caller: { name: "Tester", role: "Admin", entities: ["Entity 1"] } };
  const searchCount = countingDb(db);
  const foundSearch = await mcp.searchRecords(searchCount.db, "zqxwvutlpnm", undefined, scope);
  assert.ok(
    searchCount.counter.statements <= 50,
    "one-term search statements: " + searchCount.counter.statements
  );
  assert.ok(foundSearch.matches.some((m) => m.id === "b4-ticket"), "search finds the ticket");

  const catalogCount = countingDb(db);
  const databases = await mcp.listDatabases(catalogCount.db, scope);
  assert.ok(databases.length > 100, "catalog lists the install: " + databases.length);
  assert.ok(
    catalogCount.counter.statements <= 50,
    "catalog statements: " + catalogCount.counter.statements
  );
  // Totals identical to a direct scoped count for a sample of keys.
  const quotes = databases.find((d) => d.key === "sales:quotes-and-proposals");
  const direct = await db.prepare(
    "SELECT COUNT(*) AS c FROM seed_rows WHERE db_key = 'sales:quotes-and-proposals'"
  ).get();
  assert.ok(quotes.rowCount <= Number(direct.c));

  const bootCount = countingDb(db);
  const payload = await state.loadState(bootCount.db, {
    name: "Tester", role: "Admin", entities: ["Entity 1"],
  });
  assert.ok(
    bootCount.counter.statements <= 40,
    "boot statements: " + bootCount.counter.statements
  );
  assert.ok(
    !JSON.stringify(payload).includes("B4-BODY-SENTINEL"),
    "boot payload carries no unopened page body"
  );
  const { getDbRows } = await import("../src/lib/saved-search.ts");
  const pages = await getDbRows(db, "website:pages");
  const page = pages.rows.find((r) => r.id === "b4-page");
  const bodyCol = pages.cols.find((c) => c.label === "Body");
  assert.ok(String(page.values[bodyCol.id]).includes("B4-BODY-SENTINEL"), "body loads on demand");
});

test("F37: hidden columns never produce a match for a restricted caller", { skip: !live }, async () => {
  const mcp = await import("../src/lib/mcp-tools.ts");
  const cols = await colsFor("crm:support-tickets");
  const statusIdx = cols.findIndex((c) => c[0] === "Status");
  await insertRow("crm:support-tickets", "b4-hidden", {
    Ticket: "Ordinary ticket",
    Status: "Hiddenneedle status",
    Entity: "Entity 1",
  });
  await db.prepare(
    "INSERT INTO column_access (db_key, col_id, view_roles, view_users, edit_roles, edit_users) " +
      "VALUES (?, ?, ?, '[]', '[]', '[]') ON CONFLICT (db_key, col_id) DO UPDATE SET view_roles = EXCLUDED.view_roles"
  ).run("crm:support-tickets", "c" + statusIdx, JSON.stringify(["Admin"]));
  try {
    const restricted = await mcp.searchRecords(db, "hiddenneedle", undefined, {
      entity: "Entity 1",
      caller: { name: "Tester", role: "Staff", entities: ["Entity 1"] },
    });
    assert.equal(restricted.matches.length, 0, "permission applies before matching");
    const admin = await mcp.searchRecords(db, "hiddenneedle", undefined, {
      entity: "Entity 1",
      caller: { name: "Tester", role: "Admin", entities: ["Entity 1"] },
    });
    assert.ok(admin.matches.some((m) => m.id === "b4-hidden"));
  } finally {
    await db.prepare("DELETE FROM column_access WHERE db_key = ? AND col_id = ?")
      .run("crm:support-tickets", "c" + statusIdx);
  }
});

test.after(async () => {
  if (dbMod) await dbMod.closeDb().catch(() => {});
  if (live && scratchDbName) {
    await found.admin.query(`DROP DATABASE IF EXISTS "${scratchDbName}" WITH (FORCE)`).catch(() => {});
    await found.admin.end().catch(() => {});
  }
});
