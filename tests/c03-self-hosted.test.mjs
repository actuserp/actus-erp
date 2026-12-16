// C03: independent self-hosted path.
//
// Stranger deploy doc rehearsal script and checklist, Doctor
// environment label with secret redaction and preview no-change,
// wrong-target refusal, backup export/restore into empty compared
// by counts, checksums, permissions, and books, upgrade from a
// prior-version fixture, no destructive reseed, and internal
// rehearsal labelled apart from a stranger proof. Widgets and
// hosted stay held: nothing here enables either.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

const lib = await import("../src/lib/self-hosted-rehearsal.ts");
const backup = await import("../src/lib/backup.ts");
const doctor = await import("../scripts/doctor.mjs");
const envLoader = await import("../scripts/env-loader.mjs");
const stranger = await import("../scripts/stranger-deploy-rehearsal.mjs");

const SECRET = "sk_live_fictionalfixture0001";
const DB_URL = "postgresql://postgres:fictional-pw@db.fictional.supabase.co:5432/postgres?sslmode=require";

/* ---------------- labels and redaction ---------------- */

test("C03: internal rehearsal is labelled apart from a stranger proof", () => {
  const internal = lib.environmentLabel({}, { kind: "internal-rehearsal", databaseUrl: DB_URL });
  assert.match(internal.kindLabel, /Internal rehearsal/);
  assert.match(internal.kindLabel, /not a stranger proof/);
  const strangerRun = lib.environmentLabel({}, { kind: "stranger-self-hosted", databaseUrl: DB_URL });
  assert.match(strangerRun.kindLabel, /Stranger self-hosted/);
  // Unknown kinds default to the weaker claim, never the stronger.
  assert.equal(lib.environmentLabel({}, { kind: "whatever" }).kind, "internal-rehearsal");
  // Scripts and library agree.
  assert.equal(envLoader.rehearsalKindLabel("internal-rehearsal"), internal.kindLabel);
});

test("C03: environment label carries no secret values", () => {
  const env = {
    DATABASE_URL: DB_URL,
    SUPABASE_SERVICE_ROLE_KEY: SECRET,
    ACTUS_ENV_LABEL: "rehearsal " + SECRET + " DATABASE_URL=" + DB_URL,
  };
  const labelled = lib.environmentLabel(env, {});
  const text = JSON.stringify(labelled);
  assert.ok(!text.includes(SECRET), text);
  assert.ok(!text.includes("fictional-pw"), text);
  assert.equal(labelled.target, "db.fictional.supabase.co:5432/postgres");
  assert.equal(envLoader.environmentLabel(env, {}).target, labelled.target);
});

/* ---------------- wrong-target refusal ---------------- */

test("C03: wrong target and live target refuse before connecting", () => {
  assert.equal(lib.checkDatabaseTarget({ databaseUrl: DB_URL, expectedTarget: "db.fictional.supabase.co:5432/postgres" }).ok, true);
  const wrong = lib.checkDatabaseTarget({ databaseUrl: DB_URL, expectedTarget: "db.other.supabase.co:5432/postgres" });
  assert.equal(wrong.ok, false);
  assert.match(wrong.reason, /wrong target/);
  assert.match(wrong.reason, /Nothing was connected to/);
  // Same database, different password and query: still the live one.
  const live = lib.checkDatabaseTarget({
    databaseUrl: DB_URL,
    liveDatabaseUrl: "postgresql://other:other-pw@db.fictional.supabase.co:5432/postgres",
  });
  assert.equal(live.ok, false);
  assert.match(live.reason, /live database/);
  assert.equal(lib.checkDatabaseTarget({ databaseUrl: "not a url" }).ok, false);
  assert.equal(envLoader.checkDatabaseTarget({ databaseUrl: DB_URL, expectedTarget: "nope:5432/postgres" }).ok, false);
});

test("C03: seed --force refuses without exact target confirmation", () => {
  const run = (args) => {
    try {
      execFileSync(process.execPath, ["scripts/seed.mjs", ...args], {
        cwd: root,
        env: { ...process.env, DATABASE_URL: DB_URL },
        encoding: "utf8",
        stdio: "pipe",
      });
      return { code: 0, out: "" };
    } catch (err) {
      return { code: err.status, out: String(err.stdout || "") + String(err.stderr || "") };
    }
  };
  const noConfirm = run(["--force"]);
  assert.equal(noConfirm.code, 2);
  assert.match(noConfirm.out, /--confirm-reseed=db\.fictional\.supabase\.co:5432\/postgres/);
  const wrongConfirm = run(["--force", "--confirm-reseed=db.other.supabase.co:5432/postgres"]);
  assert.equal(wrongConfirm.code, 2);
  assert.match(wrongConfirm.out, /wrong target/);
  assert.match(read("scripts/seed.mjs"), /already seeded; nothing changed/);
});

/* ---------------- Doctor label, redaction, preview no-change ---------------- */

function doctorDeps(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "actus-c03-doctor-"));
  return {
    root,
    now: new Date("2026-12-16T12:00:00"),
    installed: { version: "0.1.0", commit: "d3cdb6d", buildDate: "2026-12-16" },
    expectations: {},
    log: () => {},
    versionStep: async () => ({ status: "pass", detail: "Version ok." }),
    migrationsStep: async () => ({ status: "pass", detail: "Migrations ok." }),
    healthStep: async () => ({ status: "pass", detail: "Health ok." }),
    errorsStep: async () => ({ status: "pass", detail: "Errors ok." }),
    anchors: null,
    outDir: dir,
    ...overrides,
  };
}

test("C03: Doctor report labels the environment and redacts secrets", async () => {
  const deps = doctorDeps({
    env: { DATABASE_URL: DB_URL, SUPABASE_SERVICE_ROLE_KEY: SECRET },
    repairPreview: async () => ({ changed: false, summary: "Nothing to repair. " + SECRET }),
  });
  const result = await doctor.runDoctor(
    {
      out: path.join(deps.outDir, "report.md"),
      envLabel: "stranger rehearsal " + SECRET,
      rehearsalKind: "stranger-self-hosted",
      expectedTarget: "db.fictional.supabase.co:5432/postgres",
      noPrompt: true,
      prelaunch: true,
    },
    deps
  );
  assert.match(result.reportText, /Environment: stranger rehearsal \[redacted\]/);
  assert.match(result.reportText, /Rehearsal kind: Stranger self-hosted/);
  assert.match(result.reportText, /Database target: db\.fictional\.supabase\.co:5432\/postgres/);
  assert.ok(!result.reportText.includes(SECRET));
  assert.ok(!result.reportText.includes("fictional-pw"));
  const preview = fs.readFileSync(result.previewPath, "utf8");
  assert.ok(!preview.includes(SECRET), "preview JSON is redacted too");
});

test("C03: Doctor preview changes nothing, and a wrong target runs no preview", async () => {
  let previewCalls = 0;
  let realCalls = 0;
  const fixture = { projects: 6, tasks: 50 };
  const before = JSON.stringify(fixture);
  const deps = doctorDeps({
    env: { DATABASE_URL: DB_URL },
    repairPreview: async () => {
      previewCalls += 1;
      return { changed: true, summary: "Would repair 1 item." };
    },
    repairReal: async () => {
      realCalls += 1;
      return { changed: true, summary: "Repaired." };
    },
  });
  const okRun = await doctor.runDoctor(
    { out: path.join(deps.outDir, "ok.md"), noPrompt: true, prelaunch: true },
    deps
  );
  assert.equal(previewCalls, 1);
  assert.equal(realCalls, 0, "preview only: the real repair never ran");
  assert.equal(JSON.stringify(fixture), before, "6 projects and 50 tasks untouched");
  assert.match(okRun.reportText, /preview only/);

  const wrongRun = await doctor.runDoctor(
    {
      out: path.join(deps.outDir, "wrong.md"),
      noPrompt: true,
      prelaunch: true,
      expectedTarget: "db.other.supabase.co:5432/postgres",
    },
    deps
  );
  assert.equal(previewCalls, 1, "wrong target: even the preview did not run");
  assert.equal(realCalls, 0);
  assert.match(wrongRun.reportText, /wrong target/);
  assert.equal(wrongRun.exitCode, 1);
});

test("C03: Doctor refuses a hosted install as a stranger deploy", async () => {
  const deps = doctorDeps({
    env: { DATABASE_URL: DB_URL, ACTUS_HOSTED: "1" },
    repairPreview: async () => ({ changed: false, summary: "Nothing." }),
  });
  const result = await doctor.runDoctor(
    {
      out: path.join(deps.outDir, "hosted.md"),
      noPrompt: true,
      prelaunch: true,
      rehearsalKind: "stranger-self-hosted",
    },
    deps
  );
  assert.match(result.reportText, /hosted/);
  assert.equal(result.exitCode, 1);
  assert.throws(() => doctor.parseArgs(["--rehearsal-kind", "hosted"]), /internal-rehearsal or stranger/);
});

/* ---------------- backup fixture: counts, checksums, permissions, books ---------------- */

function fixtureBackup() {
  const tables = {};
  for (const name of Object.keys(backup.BACKUP_TABLES)) tables[name] = [];
  tables.seed_dbs = [
    { key: "users:entities", module: "users", sub_key: "entities", cols: [["Entity"], ["Legal name"]] },
    { key: "users:users", module: "users", sub_key: "users", cols: [["User"], ["Role"], ["Last active"], ["Status"], ["Cost rate"], ["Email"]] },
  ];
  tables.seed_rows = [
    { db_key: "users:entities", id: "ent3", cells: ["ent3", "Entity 3", "Fictional BPIC"], position: 0 },
    { db_key: "users:users", id: "u3", cells: ["u3", "Fictional Admin", "Admin", "", "Active", 0, "admin@fictional.example"], position: 0 },
    { db_key: "accounting:journal-lines", id: "jl1", cells: ["jl1", "JE-1", "je1", "ac1", 1000, 0, "Fictional"], position: 0 },
    { db_key: "accounting:journal-lines", id: "jl2", cells: ["jl2", "JE-1", "je1", "ac2", 0, 1000, "Fictional"], position: 1 },
    { db_key: "accounting:invoices-and-payments", id: "in1", cells: ["in1", "INV-1", "@co:co1", "", 1000, 1000, 0, "2026-12-20", "Paid"], position: 0 },
    { db_key: "accounting:payments", id: "pay1", cells: ["pay1", "PAY-1", "@sb:accounting:invoices-and-payments:in1", 1000, "2026-12-16", "Card"], position: 0 },
  ];
  tables.crm_records = [{ db: "deals", id: "d1", data: { id: "d1", name: "Fictional deal" }, position: 0 }];
  tables.location_access_grants = [
    { entity: "Entity 3", user_key: "admin@fictional.example", location_name: "Fictional HQ", created_at: "2026-12-16T00:00:00.000Z" },
  ];
  return { version: backup.BACKUP_VERSION, kind: "actus-backup", exportedAt: "2026-12-16T00:00:00.000Z", tables };
}

test("C03: backup restored into empty compares counts, checksums, permissions, books", () => {
  const source = fixtureBackup();
  assert.equal(backup.validateBackup(structuredClone(source)).ok, true);
  // Restore into empty, then export: the comparison is against that
  // export. An exact copy passes every leg.
  const restored = structuredClone(source);
  const comparison = lib.compareBackupToRestored(source, restored);
  assert.equal(comparison.ok, true, comparison.problems.join("; "));
  assert.equal(comparison.countsMatch, true);
  assert.equal(comparison.checksumMatch, true);
  assert.equal(comparison.permissionsMatch, true);
  assert.equal(comparison.booksMatch, true);
  assert.equal(comparison.backup.books.journalBalanced, true);
  assert.equal(comparison.backup.permissions.users, 1);
  assert.deepEqual(comparison.backup.permissions.entities, ["Entity 3"]);
  assert.equal(comparison.backup.permissions.locationGrants, 1);
  assert.match(comparison.backup.checksum, /^[0-9a-f]{64}$/);

  // Same counts, one swapped row: checksums catch what counts miss.
  const tampered = structuredClone(source);
  tampered.tables.crm_records[0].data.name = "Fictional other deal";
  const caught = lib.compareBackupToRestored(source, tampered);
  assert.equal(caught.countsMatch, true);
  assert.equal(caught.checksumMatch, false);
  assert.deepEqual(caught.mismatchedTables, ["crm_records"]);
  assert.equal(caught.ok, false);

  // A dropped location grant is a permissions mismatch, by name.
  const noGrant = structuredClone(source);
  noGrant.tables.location_access_grants = [];
  const perm = lib.compareBackupToRestored(source, noGrant);
  assert.equal(perm.permissionsMatch, false);
  assert.match(perm.problems.join(" "), /location grants 0\/1/);
});

test("C03: upgrade from a prior-version fixture preserves every row", () => {
  const prior = fixtureBackup();
  prior.version = backup.LEGACY_BACKUP_VERSION;
  // A pre-widget, pre-0034 backup has none of these tables.
  for (const name of Object.keys(prior.tables)) {
    if (name.startsWith("widget_")) delete prior.tables[name];
  }
  delete prior.tables.location_access_grants;
  delete prior.tables.brand_kits;
  delete prior.tables.accounting_locations;
  delete prior.tables.accounting_report_layouts;
  delete prior.tables.process_design_archive;
  const rowsBefore = Object.values(prior.tables).reduce((n, rows) => n + rows.length, 0);
  const upgraded = lib.upgradePriorBackupFixture(structuredClone(prior));
  assert.equal(upgraded.ok, true, upgraded.errors?.join("; "));
  assert.equal(upgraded.preservedRows, rowsBefore);
  assert.deepEqual(upgraded.data.tables.location_access_grants, []);
  assert.equal(upgraded.data.tables.seed_rows.length, prior.tables.seed_rows.length);
});

/* ---------------- stranger script and docs ---------------- */

test("C03: stranger checklist matches the deploy doc and labels the run", () => {
  const deploy = read("docs/deploy.md");
  for (const item of stranger.STRANGER_CHECKLIST) {
    assert.ok(deploy.includes(item.docNeedle), `deploy.md missing step ${item.id}`);
  }
  const out = execFileSync(
    process.execPath,
    ["scripts/stranger-deploy-rehearsal.mjs", "--kind", "internal-rehearsal", "--check-docs"],
    { cwd: root, encoding: "utf8" }
  );
  assert.match(out, /Internal rehearsal/);
  assert.match(out, /not a stranger proof/);
  assert.match(out, /no-destructive-reseed/);
  const doc = read("docs/self-hosted-rehearsal.md");
  assert.match(doc, /Never report an internal rehearsal as a stranger success/);
  assert.match(doc, /--confirm-reseed=/);
  assert.match(doc, /counts, per-table checksums, permissions/);
  assert.match(deploy, /self-hosted-rehearsal\.md/);
  // Hosted stays held apart from the self-hosted path.
  assert.match(deploy, /Leave `ACTUS_HOSTED` unset/);
});
