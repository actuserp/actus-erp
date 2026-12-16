// Actus doctor tests (Dec 12, 2026).
//
// Fixture tests cover every step rule: version comparison, migration
// pending detection, anchor comparison and mismatch flagging, secret
// redaction, report rendering, exit codes, and the repair guardrail
// (a real repair is impossible without the flag or an interactive yes).
// One live test runs the real migrations, repair preview, and anchor
// reading against a scratch Postgres database seeded with the public
// seed. It skips with a named note when no Postgres is reachable, the
// same pattern the health tests use. Nothing here touches a real
// install database.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const doctor = await import("../scripts/doctor.mjs");
const {
  compareAnchors,
  compareVersions,
  decideRepair,
  envSanity,
  exitCodeFor,
  extractErrorLines,
  findLogFile,
  latestGreenMain,
  loadEnvFiles,
  parseArgs,
  parseEnvFile,
  pendingMigrations,
  previewFileName,
  readInstalledVersion,
  redactSecrets,
  renderReport,
  reportFileName,
  runDoctor,
  tailLines,
  verdictFor,
} = doctor;

const NOW = new Date(2026, 11, 12, 21, 5);
const EXPECTATIONS = JSON.parse(
  fs.readFileSync(path.join(root, "scripts", "doctor-expectations.json"), "utf8")
);

function matchingAnchors() {
  return {
    demoTag: "Entity 8",
    period: "2026-12",
    trialBalance: { debits: 241138.5, credits: 241138.5, balanced: true },
    profitAndLoss: { income: 75606, expenses: 2407, net: 73199 },
    balanceSheet: { assets: 133489, liabilities: 11120, equity: 122369, balanced: true },
    apAging: { bills: 5, total: 8450 },
    pipeline: { open: 26, value: 266200, winRate: "67%" },
    demoCrm: { deals: 29, contacts: 87, companies: 35 },
    bankFeeds: { demo: 0, mbp: 0, bpic: 57, untagged: 0, byEntity: { "Entity 2": 57 } },
  };
}

const passStep = (detail) => async () => ({ status: "pass", detail });

function fakeDeps(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "actus-doctor-test-"));
  return {
    dir,
    deps: {
      root: dir,
      env: { SUPABASE_URL: "http://127.0.0.1:54321" },
      now: NOW,
      installed: { version: "0.1.0", commit: "a70142c", buildDate: "2026-12-12" },
      expectations: EXPECTATIONS,
      anchors: matchingAnchors(),
      versionStep: passStep("Installed commit a70142c is the latest green build."),
      migrationsStep: passStep("No migrations were pending."),
      healthStep: passStep("All 6 health checks passed."),
      errorsStep: passStep("No recent errors were found."),
      repairPreview: async () => ({ changed: false, summary: "Nothing to repair." }),
      repairReal: async () => {
        throw new Error("real repair must not run in this test");
      },
      interactive: false,
      log: () => {},
      ...overrides,
    },
  };
}

// --- Arguments and file names -------------------------------------------------

test("parseArgs reads the documented flags and rejects unknown ones", () => {
  assert.deepEqual(parseArgs([]), {
    repair: false,
    noPrompt: false,
    skipMigrations: false,
    prelaunch: false,
    out: "",
    expectations: "",
    envLabel: "",
    expectedTarget: "",
    rehearsalKind: "",
    port: 3000,
    help: false,
  });
  const opts = parseArgs(["--repair", "--no-prompt", "--out", "r.md", "--port", "3101"]);
  assert.equal(opts.repair, true);
  assert.equal(opts.noPrompt, true);
  assert.equal(opts.out, "r.md");
  assert.equal(opts.port, 3101);
  assert.throws(() => parseArgs(["--reseed"]), /Unknown argument/);
  assert.throws(() => parseArgs(["--out"]), /needs a file path/);
});

test("report and preview file names carry the date and time stamp", () => {
  assert.equal(reportFileName(NOW), "actus-report-2026-12-12-2105.md");
  assert.equal(previewFileName(NOW), "actus-repair-preview-2026-12-12-2105.json");
});

// --- Version check --------------------------------------------------------------

test("compareVersions passes when installed matches the latest green build", () => {
  assert.equal(compareVersions("a70142c", "a70142cf30e3322eb67a851c2f86aa0fa79a35f1").status, "pass");
});

test("compareVersions flags an available update as attention", () => {
  const result = compareVersions("1111111", "a70142cf30e3");
  assert.equal(result.status, "attention");
  assert.match(result.detail, /1111111/);
  assert.match(result.detail, /a70142c/);
  assert.match(result.detail, /Actus icon/);
});

test("compareVersions reports unknown without failing when GitHub gave nothing", () => {
  assert.equal(compareVersions("a70142c", "").status, "unknown");
  assert.equal(compareVersions("dev", "a70142c").status, "attention");
  assert.equal(compareVersions("", "a70142c").status, "attention");
});

test("latestGreenMain walks past a red main to the newest green commit", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes("/commits?")) {
      return {
        ok: true,
        json: async () => [{ sha: "redred1" + "0".repeat(33) }, { sha: "a70142c" + "0".repeat(33) }],
      };
    }
    const green = url.includes("a70142c");
    return {
      ok: true,
      json: async () => ({
        check_runs: [
          { name: "check", status: "completed", conclusion: green ? "success" : "failure" },
        ],
      }),
    };
  };
  const result = await latestGreenMain(fetchImpl);
  assert.equal(result.sha.slice(0, 7), "a70142c");
  assert.equal(result.checked, 2);
  assert.equal(calls.length, 3);
});

// --- Migrations -----------------------------------------------------------------

test("pendingMigrations lists files neither history table records", () => {
  const files = ["0001_a.sql", "0002_b.sql", "0013_c.sql"];
  assert.deepEqual(pendingMigrations(files, ["0001_a.sql", "0013_c.sql"]), ["0002_b.sql"]);
  assert.deepEqual(pendingMigrations(files, files), []);
  assert.deepEqual(pendingMigrations(files, []), files);
});

// --- Anchors ----------------------------------------------------------------------

test("compareAnchors passes every row when actual matches expectations", () => {
  const compared = compareAnchors(matchingAnchors(), EXPECTATIONS, NOW);
  assert.equal(compared.status, "pass");
  assert.ok(compared.rows.every((row) => row.status === "pass"));
  assert.deepEqual(compared.stale, []);
});

test("compareAnchors hard-fails an unbalanced trial balance and balance sheet", () => {
  const actual = matchingAnchors();
  actual.trialBalance = { debits: 100, credits: 90, balanced: false };
  actual.balanceSheet = { assets: 100, liabilities: 40, equity: 50, balanced: false };
  const compared = compareAnchors(actual, EXPECTATIONS, NOW);
  assert.equal(compared.status, "fail");
  const structural = compared.rows.filter((row) => row.label.includes("structural"));
  assert.equal(structural.length, 2);
  assert.ok(structural.every((row) => row.status === "fail"));
});

test("compareAnchors flags moving totals and counts as attention with expected and actual", () => {
  const actual = matchingAnchors();
  actual.profitAndLoss = { income: 76000, expenses: 2407, net: 73593 };
  actual.demoCrm = { deals: 30, contacts: 87, companies: 35 };
  actual.bankFeeds = { demo: 0, mbp: 0, bpic: 58, untagged: 0 };
  const compared = compareAnchors(actual, EXPECTATIONS, NOW);
  assert.equal(compared.status, "attention");
  const deals = compared.rows.find((row) => row.label === "Demo deals");
  assert.equal(deals.expected, "29");
  assert.equal(deals.actual, "30");
  assert.equal(deals.status, "attention");
  const feeds = compared.rows.find((row) => row.label.includes("Business Process"));
  assert.equal(feeds.expected, "57");
  assert.equal(feeds.actual, "58");
});

test("compareAnchors names stale expectations instead of comparing a new month blindly", () => {
  const january = new Date(2027, 0, 15, 9, 0);
  const compared = compareAnchors(matchingAnchors(), EXPECTATIONS, january);
  assert.equal(compared.status, "attention");
  assert.ok(compared.stale.some((reason) => reason.includes("2026-12")));
  const pl = compared.rows.find((row) => row.label === "Profit and loss, current month");
  assert.equal(pl.status, "attention");
  assert.match(pl.note, /stale/);
  // Structural rows still hard-check in a stale month.
  const structural = compared.rows.filter((row) => row.label.includes("structural"));
  assert.ok(structural.every((row) => row.status === "pass"));
});

test("compareAnchors flags untagged bank feed rows", () => {
  const actual = matchingAnchors();
  actual.bankFeeds = { demo: 0, mbp: 0, bpic: 57, untagged: 4 };
  const compared = compareAnchors(actual, EXPECTATIONS, NOW);
  const row = compared.rows.find((r) => r.label === "Bank feed rows with no entity");
  assert.equal(row.status, "attention");
  assert.equal(row.actual, "4");
});

test("the checked in expectations carry the Dec 12 known good anchors", () => {
  assert.equal(EXPECTATIONS.trialBalance.debits, 241138.5);
  assert.equal(EXPECTATIONS.profitAndLoss.net, 73199);
  assert.equal(EXPECTATIONS.balanceSheet.assets, 133489);
  assert.equal(EXPECTATIONS.apAging.total, 8450);
  assert.equal(EXPECTATIONS.pipeline.open, 26);
  assert.deepEqual(EXPECTATIONS.demoCrm, { deals: 29, contacts: 87, companies: 35 });
  assert.deepEqual(EXPECTATIONS.bankFeeds, { demo: 0, mbp: 0, bpic: 57, untagged: 0 });
  const notes = EXPECTATIONS._notes.join(" ");
  assert.match(notes, /structural/i);
  assert.match(notes, /attention/i);
});

// --- Secret redaction ---------------------------------------------------------------

const FAKE_ENV = {
  SUPABASE_SERVICE_ROLE_KEY: "fake-service-role-value-123456",
  ACTUS_WIDGET_SIGNING_SECRET: "fake-widget-signing-key-value-0123456789",
  DATABASE_URL: "postgresql://postgres:fake-db-password@127.0.0.1:54322/postgres",
  ACTUS_AI_KEY: "fake-ai-key-value-abcdef",
  PLAIN_SETTING: "visible",
};

test("redactSecrets removes environment values and secret shapes", () => {
  const text = [
    "key is fake-service-role-value-123456",
    "db postgresql://postgres:fake-db-password@127.0.0.1:54322/postgres",
    "password alone fake-db-password",
    "Authorization: Bearer abcdefgh12345678",
    "token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturepart123",
    "stripe sk_test_fakefakefake1234",
    "SUPABASE_SERVICE_ROLE_KEY=some-other-value",
    "plain visible text stays",
  ].join("\n");
  const clean = redactSecrets(text, FAKE_ENV);
  for (const secret of [
    "fake-service-role-value-123456",
    "fake-db-password",
    "abcdefgh12345678",
    "eyJhbGciOiJIUzI1NiJ9",
    "sk_test_fakefakefake1234",
    "some-other-value",
  ]) {
    assert.ok(!clean.includes(secret), "report text leaked: " + secret);
  }
  assert.match(clean, /plain visible text stays/);
  assert.equal(
    redactSecrets("Service role key: missing (SUPABASE_SERVICE_ROLE_KEY)", FAKE_ENV),
    "Service role key: missing (SUPABASE_SERVICE_ROLE_KEY)"
  );
  assert.match(clean, /\[redacted\]/);
});

test("envSanity lists names only and never values", () => {
  const sanity = envSanity(FAKE_ENV);
  const text = sanity.lines.join("\n");
  assert.ok(!text.includes("fake-service-role-value-123456"));
  assert.ok(!text.includes("fake-db-password"));
  assert.match(text, /Service role key: set \(SUPABASE_SERVICE_ROLE_KEY\)/);
  assert.match(text, /Supabase URL: missing/);
  assert.deepEqual(sanity.missing.length, 2);
});

test("environment files load with Next.js precedence and are never modified", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "actus-doctor-env-"));
  fs.writeFileSync(path.join(dir, ".env"), "A=from-env\nB=from-env\n# comment\n");
  fs.writeFileSync(path.join(dir, ".env.local"), "B=from-local\nC='quoted value'\n");
  const before = fs.readFileSync(path.join(dir, ".env.local"), "utf8");
  const env = { A: "from-process" };
  const loaded = loadEnvFiles(dir, env);
  assert.equal(env.A, "from-process");
  assert.equal(env.B, "from-local");
  assert.equal(env.C, "quoted value");
  assert.deepEqual(loaded, ["B", "C"]);
  assert.equal(fs.readFileSync(path.join(dir, ".env.local"), "utf8"), before);
  assert.deepEqual(parseEnvFile("export X=1\nbad line\nY=\n"), { X: "1", Y: "" });
});

// --- Repair guardrail -----------------------------------------------------------------

test("decideRepair needs the flag or an interactive yes, and only when changed", () => {
  assert.equal(decideRepair({ flag: false, interactive: false, answer: "", previewChanged: true }).apply, false);
  assert.equal(decideRepair({ flag: false, interactive: true, answer: "no", previewChanged: true }).apply, false);
  assert.equal(decideRepair({ flag: false, interactive: true, answer: "", previewChanged: true }).apply, false);
  assert.equal(decideRepair({ flag: true, interactive: false, answer: "", previewChanged: true }).apply, true);
  assert.equal(decideRepair({ flag: false, interactive: true, answer: "yes", previewChanged: true }).apply, true);
  assert.equal(decideRepair({ flag: true, interactive: false, answer: "", previewChanged: false }).apply, false);
});

// --- Whole run with fixtures -------------------------------------------------------------

test("a default run previews only, writes the report and preview, and exits 1 on attention", async () => {
  let realCalls = 0;
  const { dir, deps } = fakeDeps({
    env: { ...FAKE_ENV },
    errorsStep: async () => ({
      status: "pass",
      detail: "Log tail mentioned fake-service-role-value-123456 and DATABASE_URL=postgresql://postgres:fake-db-password@127.0.0.1:54322/postgres",
    }),
    repairPreview: async () => ({
      changed: true,
      summary: "Would repair: 2 role counts corrected. Key fake-ai-key-value-abcdef was in scope.",
    }),
    repairReal: async () => {
      realCalls += 1;
      return { changed: true, summary: "Repaired." };
    },
  });
  const result = await runDoctor({}, deps);
  assert.equal(realCalls, 0);
  assert.equal(result.exitCode, 1);
  assert.equal(path.basename(result.reportPath), "actus-report-2026-12-12-2105.md");
  assert.equal(path.basename(result.previewPath), "actus-repair-preview-2026-12-12-2105.json");
  const report = fs.readFileSync(result.reportPath, "utf8");
  const preview = fs.readFileSync(result.previewPath, "utf8");
  for (const secret of ["fake-service-role-value-123456", "fake-db-password", "fake-ai-key-value-abcdef"]) {
    assert.ok(!report.includes(secret), "report leaked " + secret);
    assert.ok(!preview.includes(secret), "preview leaked " + secret);
  }
  assert.match(report, /Verdict: items needing attention:/);
  assert.match(report, /Data repair preview/);
  assert.match(report, /npm run doctor -- --repair/);
  assert.match(report, /Trial balance balanced \(structural\)/);
  assert.ok(fs.existsSync(path.join(dir, "actus-report-2026-12-12-2105.md")));
});

test("the repair flag applies the real repair exactly once", async () => {
  let realCalls = 0;
  const { deps } = fakeDeps({
    repairPreview: async () => ({ changed: true, summary: "Would repair: 1 bug note corrected." }),
    repairReal: async () => {
      realCalls += 1;
      return { changed: true, summary: "Repaired: 1 bug note corrected." };
    },
  });
  const result = await runDoctor({ repair: true }, deps);
  assert.equal(realCalls, 1);
  assert.equal(result.exitCode, 0);
  assert.match(result.reportText, /Verdict: all good\./);
  assert.match(result.reportText, /explicit --repair flag/);
});

test("an interactive yes applies the repair and an interactive no does not", async () => {
  for (const [answer, expectedCalls] of [["yes", 1], ["no", 0], ["", 0]]) {
    let realCalls = 0;
    const { deps } = fakeDeps({
      interactive: true,
      promptAnswer: answer,
      repairPreview: async () => ({ changed: true, summary: "Would repair." }),
      repairReal: async () => {
        realCalls += 1;
        return { changed: true, summary: "Repaired." };
      },
    });
    await runDoctor({}, deps);
    assert.equal(realCalls, expectedCalls, "answer " + JSON.stringify(answer));
  }
});

test("a failing step is captured and later steps still run", async () => {
  const { deps } = fakeDeps({
    migrationsStep: async () => {
      throw new Error("database refused the connection");
    },
  });
  const result = await runDoctor({}, deps);
  assert.equal(result.exitCode, 1);
  assert.deepEqual(
    result.steps.map((step) => step.id),
    ["version", "migrations", "health", "repair", "anchors", "errors"]
  );
  const migrations = result.steps.find((step) => step.id === "migrations");
  assert.equal(migrations.status, "fail");
  assert.match(migrations.detail, /database refused/);
  assert.equal(result.steps.find((step) => step.id === "anchors").status, "pass");
  assert.match(result.reportText, /Database migrations: Fail/);
});

test("GitHub being unreachable reports unknown and does not fail the run", async () => {
  const { deps } = fakeDeps({
    versionStep: undefined,
    fetchImpl: async () => {
      throw new Error("network unreachable");
    },
  });
  const result = await runDoctor({}, deps);
  const version = result.steps.find((step) => step.id === "version");
  assert.equal(version.status, "unknown");
  assert.match(version.detail, /does not fail the run/);
  assert.equal(result.exitCode, 0);
  assert.match(result.reportText, /Verdict: all good\./);
});

test("exit codes and verdict follow the step statuses", () => {
  assert.equal(exitCodeFor([{ label: "A", status: "pass", detail: "ok" }]), 0);
  assert.equal(exitCodeFor([{ label: "A", status: "unknown", detail: "?" }]), 0);
  assert.equal(exitCodeFor([{ label: "A", status: "attention", detail: "look" }]), 1);
  assert.equal(exitCodeFor([{ label: "A", status: "fail", detail: "bad" }]), 1);
  const verdict = verdictFor([
    { label: "A", status: "pass", detail: "ok", items: ["extra item"] },
  ]);
  assert.equal(verdict.ok, false);
  assert.deepEqual(verdict.items, ["extra item"]);
});

test("renderReport includes the anchor table and the sending instructions", () => {
  const compared = compareAnchors(matchingAnchors(), EXPECTATIONS, NOW);
  const text = renderReport({
    root: "/install",
    env: {},
    installed: { version: "0.1.0", commit: "a70142c", buildDate: "2026-12-12" },
    generatedAt: NOW.toISOString(),
    steps: [
      {
        id: "anchors",
        label: "Anchor verification",
        status: compared.status,
        detail: "Every anchor matches.",
        lines: [],
        items: [],
        table: compared.rows,
      },
    ],
    changedSummary: "The doctor changed nothing.",
  });
  assert.match(text, /\| Trial balance total \| \$241,138\.50 \| \$241,138\.50 \| Pass \|/);
  assert.match(text, /Send this file/);
  assert.ok(!text.includes("—"), "report copy carries no em dash");
});

// --- Error collection helpers ----------------------------------------------------------------

test("log tail and error extraction keep the recent error lines", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "actus-doctor-log-"));
  const logPath = path.join(dir, "server.log");
  const lines = [];
  for (let i = 0; i < 50; i++) lines.push("line " + i);
  lines.push("GET /api/state 500 in 12ms");
  lines.push("Error: database connection failed");
  fs.writeFileSync(logPath, lines.join("\n") + "\n");
  assert.equal(findLogFile(dir, {}), logPath);
  const tail = tailLines(fs.readFileSync(logPath, "utf8"), 40);
  assert.equal(tail.length, 40);
  const errors = extractErrorLines(tail);
  assert.equal(errors.length, 2);
  assert.equal(findLogFile(path.join(dir, "missing"), {}), "");
});

// --- Source guardrails ---------------------------------------------------------------------------

test("the doctor never reseeds and never writes environment or data files", () => {
  const src = fs.readFileSync(path.join(root, "scripts", "doctor.mjs"), "utf8");
  assert.ok(!src.includes("seedDatabase"), "doctor must not import the seeder");
  assert.ok(!/import\([^)]*seed/.test(src), "doctor must not import a seed module");
  assert.ok(!/writeFileSync\([^)]*\.env/.test(src), "doctor must not write .env files");
  assert.ok(!/writeFileSync\([^)]*data\//.test(src), "doctor must not write data/");
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.scripts.doctor, "node scripts/doctor.mjs");
});

// --- Live scratch database -----------------------------------------------------------
// Real migrations, real repair preview, real anchor reading. Version,
// health, and error steps are injected as passing so this test isolates
// the database behavior; those steps have fixture coverage above and
// the health checks have their own live test file.

import { applyMigrations, createScratchDb, findLivePostgres, scratchDbUrl } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
if (!live) {
  console.log(
    "doctor: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; live doctor test skipped."
  );
}
const liveTest = live ? test : test.skip;

liveTest("live doctor applies a pending migration, previews repair, and verifies anchors", async () => {
  const admin = found.admin;
  const dbName = await createScratchDb(admin, "actus_doctor_test");
  const scratchUrl = scratchDbUrl(found.url, dbName);
  const previousDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = scratchUrl;
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "actus-doctor-live-"));
  try {
    await applyMigrations(scratchUrl, (msg) => console.log("doctor: " + msg));
    const { Client } = await import("pg");
    const recorder = new Client({ connectionString: scratchUrl });
    await recorder.connect();
    try {
      await recorder.query(
        "CREATE TABLE IF NOT EXISTS schema_migrations (filename TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())"
      );
      const files = fs
        .readdirSync(path.join(root, "supabase", "migrations"))
        .filter((name) => name.endsWith(".sql"))
        .sort();
      for (const file of files) {
        // Leave the newest migration unrecorded so the doctor has one
        // pending migration to apply. Its statements are idempotent,
        // so applying it over the scratch schema is the real path.
        if (file === files[files.length - 1]) continue;
        await recorder.query(
          "INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING",
          [file]
        );
      }
    } finally {
      await recorder.end();
    }

    const dbMod = await import("../src/lib/db.ts");
    const { seedDatabase } = await import("../src/lib/seed.ts");
    await seedDatabase(dbMod.getDb());
    await dbMod.closeDb();

    // Public seed expectations, loaded from the shipped fresh-install
    // file a stranger runs: Demo is Entity 1, there are no tagged bank
    // feed rows, and the seed ships nine untagged sample bank feed
    // rows. Every other anchor is the same known good book.
    const expectations = JSON.parse(
      fs.readFileSync(path.join(root, "scripts", "doctor-expectations-fresh.json"), "utf8")
    );

    const result = await runDoctor(
      { out: path.join(outDir, "actus-report-2026-12-12-2105.md") },
      {
        root,
        env: { ...process.env },
        now: NOW,
        installed: { version: "0.1.0", commit: "a70142c", buildDate: "2026-12-12" },
        expectations,
        versionStep: passStep("Installed commit a70142c is the latest green build."),
        healthStep: passStep("All 6 health checks passed."),
        errorsStep: passStep("No recent errors were found."),
        interactive: false,
        log: () => {},
      }
    );
    const byId = Object.fromEntries(result.steps.map((step) => [step.id, step]));
    assert.equal(byId.migrations.status, "pass", byId.migrations.detail);
    assert.match(byId.migrations.detail, /Applied 1 pending migration/);
    assert.equal(byId.repair.status, "pass", byId.repair.detail);
    assert.equal(byId.anchors.status, "pass", JSON.stringify(byId.anchors.table, null, 2));
    assert.equal(result.exitCode, 0, result.reportText);
    assert.ok(fs.existsSync(result.reportPath));
    assert.ok(fs.existsSync(result.previewPath));
    const preview = JSON.parse(fs.readFileSync(result.previewPath, "utf8"));
    assert.equal(preview.changed, false);

    // A second run finds nothing pending and changes nothing.
    const second = await runDoctor(
      { out: path.join(outDir, "second.md") },
      {
        root,
        env: { ...process.env },
        now: NOW,
        installed: { version: "0.1.0", commit: "a70142c", buildDate: "2026-12-12" },
        expectations,
        versionStep: passStep("Installed commit a70142c is the latest green build."),
        healthStep: passStep("All 6 health checks passed."),
        errorsStep: passStep("No recent errors were found."),
        interactive: false,
        log: () => {},
      }
    );
    const secondById = Object.fromEntries(second.steps.map((step) => [step.id, step]));
    assert.match(secondById.migrations.detail, /No migrations were pending/);
    assert.equal(second.exitCode, 0, second.reportText);
  } finally {
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`).catch(() => {});
    await admin.end();
  }
});

test("installed version: a byte order mark from the launcher still reads", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "actus-doctor-version-"));
  try {
    fs.mkdirSync(path.join(dir, "src", "lib"), { recursive: true });
    // PowerShell Out-File writes UTF-8 with a byte order mark.
    fs.writeFileSync(
      path.join(dir, "src", "lib", "version.json"),
      "\uFEFF" + JSON.stringify({ version: "0.1.0", buildDate: "2026-12-12", commit: "3a395d3" }),
      "utf8"
    );
    const installed = readInstalledVersion(dir);
    assert.equal(installed.commit, "3a395d3", "the launcher commit reads instead of unknown");
    assert.equal(installed.buildDate, "2026-12-12");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
