// System health checks for Actus (Dec 9, 2026, health page v1).
//
// A read-only diagnostics report: each check answers pass/fail with one
// line of detail. Nothing here writes, migrates, seeds, or repairs
// anything; the page that shows the report only reads it.
//
// The six v1 checks turn the manual Dec 9 post-migration audit
// (actus-audit-2026-12-09.md) into live code:
//   database    - the app can reach Postgres (the audit found the live
//                 app reproducing 500s from a broken data layer after
//                 the migration)
//   migrations  - every file in supabase/migrations is applied, counting
//                 both the app's own schema_migrations table and the
//                 Supabase CLI's supabase_migrations.schema_migrations
//                 (the audit found the two trackers disagreeing, so
//                 0001 re-ran and failed with 42P07 "meta already exists")
//   auth        - Supabase Auth is configured and answers its health
//                 endpoint, without signing anyone in (the audit found
//                 sign-in failing on a fresh setup because SUPABASE_URL
//                 and SUPABASE_ANON_KEY were missing)
//   seed        - live counts match what seed-data/ should produce
//                 (exact match passes; an overrun or small drift
//                 warns in plain words; a large shortfall fails):
//                 151 CRM records, 1,880 seeded rows, 179 databases
//                 (Demo-only public seed, Dec 9, 2026; a private install
//                 adds the private seed on top: 153 CRM records, about 2,714
//                 seeded rows, 196 databases)
//                 (the audit found live counts not reconciling: 199
//                 databases and 103 CRM records against 196 / 153)
//   storage     - the actus-uploads bucket answers a list request (the
//                 audit: uploads need the bucket from migration 0003)
//   env         - required variables are set; present/missing only, a
//                 value is never printed
//
// Deliberately OUT of v1: background-jobs status and social-integrations
// status. Both need a definition of "healthy" first (what counts as a
// stuck job, an expired social token); they are not guessed here.

import { createClient } from "@supabase/supabase-js";
import fs from "node:fs";
import path from "node:path";
import { getDb, type ActusDb } from "./db";
import { supabaseUrl, supabaseAnonKey } from "./auth";
import { UPLOADS_BUCKET, storageConfigured } from "./uploads";

export type HealthStatus = "pass" | "warn" | "fail";
export type HealthCheck = { id: string; label: string; status: HealthStatus; detail: string };
export type HealthReport = { ok: boolean; checkedAt: string; checks: HealthCheck[] };

/** The six v1 checks, in display order. Nothing else may appear here. */
export const HEALTH_CHECK_IDS = ["database", "migrations", "auth", "seed", "storage", "env"] as const;

function pass(id: string, label: string, detail: string): HealthCheck {
  return { id, label, status: "pass", detail };
}

function fail(id: string, label: string, detail: string): HealthCheck {
  return { id, label, status: "fail", detail };
}

function warn(id: string, label: string, detail: string): HealthCheck {
  return { id, label, status: "warn", detail };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ---------------------------------------------------------------------------
// Expected seed counts, derived from seed-data/ with the same rules the
// seeder uses (src/lib/seed.ts), so the check never invents a number:
//   databases  - one per key in seed.json
//   seed rows  - seed.json rows, plus one chart-of-accounts copy per
//                entity beyond the first, plus each demo vertical's
//                seeded rows (sidebar-customization rows only for the
//                vertical's listed preset users)
//   CRM records - crm.json deals + contacts + companies, plus each demo
//                vertical's CRM records
// On the Dec 9 Demo-only seed files this returns exactly the recorded
// baseline: 151 CRM records, 1,880 seeded rows, 179 databases.
//
// Private seed (Dec 9, 2026): when seed-data-private/ exists next to
// seed-data/, its rows count too, with the same merge rules the seeder
// uses: a private database adds its rows whole; for a shared database
// only rows with an id the public seed does not have add a row (the
// admin row, role-tab permissions and entity-access rows are updates,
// not new rows). The chart-of-accounts copies use the COMBINED entity
// count (public entities + private entities), not one term per dir.
// A private install returns 153 CRM records, about 2,714 seeded rows, 196
// databases. Without the private bundle the check expects the public
// numbers, so a public install never fails for missing private data.
// ---------------------------------------------------------------------------

export type ExpectedSeedCounts = { crm: number; seedRows: number; databases: number };

type SeedJson = Record<string, { cols: [string, string?][]; rows: unknown[][] }>;
type CrmJson = Record<string, { records: unknown[] }>;
type VerticalJson = {
  crm: Record<string, unknown[]>;
  seedRows: Record<string, unknown[][]>;
  presetUsers: string[];
};

export function seedDataDir(): string {
  return path.join(process.cwd(), "seed-data");
}

export function privateSeedDir(dir = seedDataDir()): string | null {
  // Returns the directory when it exists, else null: every caller must
  // treat "no private seed" as the normal public-install case, never an
  // error. src/lib/seed.ts has a same-named helper with the same
  // contract; the two must stay in sync. An earlier version of this one
  // returned the path unconditionally, which made every
  // `if (privateSeedDir())` guard in the tests silently always-true, so
  // the private-bundle checks ran (and failed) on public checkouts.
  const priv = path.join(path.dirname(dir), "seed-data-private");
  return fs.existsSync(priv) ? priv : null;
}

export function migrationsDir(): string {
  return path.join(process.cwd(), "supabase", "migrations");
}

export function expectedSeedCounts(dir = seedDataDir(), privDir = privateSeedDir(dir)): ExpectedSeedCounts {
  const readJson = <T>(name: string, baseDir = dir): T =>
    JSON.parse(fs.readFileSync(path.join(baseDir, name), "utf8")) as T;
  const readJsonIfExists = <T>(name: string, baseDir: string): T | null => {
    const file = path.join(baseDir, name);
    return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as T) : null;
  };
  const seed = readJson<SeedJson>("seed.json");
  const crm = readJson<CrmJson>("crm.json");

  let crmCount = 0;
  for (const dbName of ["deals", "contacts", "companies"]) {
    crmCount += (crm[dbName]?.records ?? []).length;
  }

  let seedRows = 0;
  for (const entry of Object.values(seed)) seedRows += entry.rows.length;
  let databases = Object.keys(seed).length;

  // Demo verticals ship pre-loaded in their fixed entity.
  const verticalsDir = path.join(dir, "verticals");
  if (fs.existsSync(verticalsDir)) {
    for (const f of fs.readdirSync(verticalsDir).filter((x) => x.endsWith(".json")).sort()) {
      const vertical = readJson<VerticalJson>(path.join("verticals", f));
      for (const recs of Object.values(vertical.crm)) crmCount += recs.length;
      for (const [dbKey, rows] of Object.entries(vertical.seedRows)) {
        const useRows =
          dbKey === "users:sidebar-customization"
            ? rows.filter((r) => vertical.presetUsers.includes(String((r as unknown[])[1])))
            : rows;
        seedRows += useRows.length;
      }
    }
  }

  // Private seed: present only on a private install.
  let entityCount = seed["users:entities"]?.rows.length ?? 0;
  if (privDir && fs.existsSync(privDir)) {
    const privSeed = readJsonIfExists<SeedJson>("seed.json", privDir);
    const privCrm = readJsonIfExists<CrmJson>("crm.json", privDir);
    if (privCrm) {
      for (const dbName of ["deals", "contacts", "companies"]) {
        crmCount += (privCrm[dbName]?.records ?? []).length;
      }
    }
    if (privSeed) {
      for (const [key, entry] of Object.entries(privSeed)) {
        const base = seed[key];
        if (!base) {
          databases += 1;
          seedRows += entry.rows.length;
        } else {
          // Rows that update an existing id do not add a row.
          const baseIds = new Set(base.rows.map((r) => String((r as unknown[])[0])));
          for (const row of entry.rows) {
            if (!baseIds.has(String((row as unknown[])[0]))) seedRows += 1;
          }
        }
      }
      entityCount += privSeed["users:entities"]?.rows.length ?? 0;
    }
  }

  // One chart-of-accounts copy per entity beyond the first, copied from
  // the Entity 1 rows (same rule as copyChartOfAccounts in seed.ts),
  // using the combined entity count.
  let coaCopies = 0;
  const coa = seed["accounting:chart-of-accounts"];
  if (coa && entityCount > 0) {
    const entityIdx = coa.cols.findIndex((c) => c[0] === "Entity");
    const firstRows =
      entityIdx >= 0 ? coa.rows.filter((r) => String(r[entityIdx + 1]) === "Entity 1").length : 0;
    coaCopies = (entityCount - 1) * firstRows;
  }

  return { crm: crmCount, seedRows: seedRows + coaCopies, databases };
}

// ---------------------------------------------------------------------------
// 1. Database connection: one simple query through the app's own data
// layer. A missing meta table means the database was never migrated or
// seeded, and the data layer already says so in its error.
// ---------------------------------------------------------------------------

export async function checkDatabase(db: ActusDb): Promise<HealthCheck> {
  try {
    await db.prepare("SELECT 1 AS ok").get();
    return pass("database", "Database connection", "Postgres answered SELECT 1");
  } catch (err) {
    return fail("database", "Database connection", "Database query failed: " + errorMessage(err));
  }
}

// ---------------------------------------------------------------------------
// 2. Migration version: every file in supabase/migrations must be
// applied. Applied means recorded in the app's own schema_migrations
// table (scripts/db-migrate.mjs) OR in the Supabase CLI's
// supabase_migrations.schema_migrations table, matching a file by its
// numeric version prefix (the same reconciliation rule db-migrate.mjs
// uses when it backfills from the CLI history). A missing history table
// is not an error by itself: it just means that tracker has no rows.
// ---------------------------------------------------------------------------

export function listMigrationFiles(dir = migrationsDir()): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
}

async function appliedMigrations(db: ActusDb, files: string[]): Promise<Set<string>> {
  const applied = new Set<string>();
  try {
    const rows = (await db.prepare("SELECT filename FROM schema_migrations").all()) as {
      filename: string;
    }[];
    for (const r of rows) applied.add(r.filename);
  } catch {
    // No app history table: nothing applied through this runner.
  }
  try {
    const rows = (await db
      .prepare("SELECT version FROM supabase_migrations.schema_migrations")
      .all()) as { version: string }[];
    for (const r of rows) {
      const version = String(r.version);
      const matches = files.filter((f) => f.startsWith(version + "_"));
      if (matches.length === 1) applied.add(matches[0]);
    }
  } catch {
    // No CLI history table (plain Postgres, no Supabase CLI): ignore.
  }
  return applied;
}

export async function checkMigrations(db: ActusDb, dir = migrationsDir()): Promise<HealthCheck> {
  const files = listMigrationFiles(dir);
  if (files.length === 0) {
    return fail("migrations", "Migration version", "No migration files found in supabase/migrations");
  }
  try {
    const applied = await appliedMigrations(db, files);
    const missing = files.filter((f) => !applied.has(f));
    if (missing.length === 0) {
      return pass(
        "migrations",
        "Migration version",
        `${files.length} of ${files.length} applied: ${files.join(", ")}`
      );
    }
    return fail(
      "migrations",
      "Migration version",
      `Missing: ${missing.join(", ")} (${applied.size} of ${files.length} applied). Run npm run db:migrate.`
    );
  } catch (err) {
    return fail("migrations", "Migration version", "Migration check failed: " + errorMessage(err));
  }
}

// ---------------------------------------------------------------------------
// 3. Sign-in service: Supabase Auth must be configured and must answer
// its public health endpoint. No login is attempted and no credential
// is sent: the health endpoint needs no key. Only the host is reported,
// never the URL.
// ---------------------------------------------------------------------------

export async function checkAuth(fetchImpl: typeof fetch = fetch): Promise<HealthCheck> {
  // Same fallback as src/lib/auth.ts: SUPABASE_URL first, then the
  // NEXT_PUBLIC_ twin, and likewise for the anon key.
  const url = supabaseUrl();
  const anonKey = supabaseAnonKey();
  if (!url || !anonKey) {
    return fail(
      "auth",
      "Sign-in service",
      "Supabase URL or anon key not configured: set SUPABASE_URL and SUPABASE_ANON_KEY, or their NEXT_PUBLIC_ twins."
    );
  }
  let host: string;
  try {
    host = new URL(url).host;
  } catch {
    return fail("auth", "Sign-in service", "Supabase URL is not a valid URL.");
  }
  try {
    const res = await fetchImpl(url.replace(/\/$/, "") + "/auth/v1/health", {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      return fail("auth", "Sign-in service", `Auth service at ${host} answered HTTP ${res.status}, expected 200.`);
    }
    return pass("auth", "Sign-in service", `Supabase Auth reachable at ${host}`);
  } catch (err) {
    return fail("auth", "Sign-in service", `Auth service at ${host} did not answer: ${errorMessage(err)}`);
  }
}

// ---------------------------------------------------------------------------
// 4. Seed status: live counts against what the seed files should
// produce. A mismatch is a fail naming the counts, the way the audit
// caught 199 databases and 103 CRM records against 196 / 153.
// ---------------------------------------------------------------------------

export async function checkSeed(
  db: ActusDb,
  dir = seedDataDir(),
  privDir = privateSeedDir(dir)
): Promise<HealthCheck> {
  let expected: ExpectedSeedCounts;
  try {
    expected = expectedSeedCounts(dir, privDir);
  } catch (err) {
    return fail("seed", "Seed status", "Could not read seed-data/: " + errorMessage(err));
  }
  try {
    const dbs = (await db.prepare("SELECT COUNT(*) AS c FROM seed_dbs").get()) as { c: number } | undefined;
    const rows = (await db.prepare("SELECT COUNT(*) AS c FROM seed_rows").get()) as { c: number } | undefined;
    const crmCount = (await db.prepare("SELECT COUNT(*) AS c FROM crm_records").get()) as
      | { c: number }
      | undefined;
    const actual = { databases: dbs?.c ?? 0, seedRows: rows?.c ?? 0, crm: crmCount?.c ?? 0 };
    const fmt = (n: number) => n.toLocaleString("en-US");
    const detail =
      `Databases ${fmt(actual.databases)} of ${fmt(expected.databases)} expected from seed · ` +
      `seeded rows ${fmt(actual.seedRows)} of ${fmt(expected.seedRows)} expected from seed · ` +
      `CRM records ${fmt(actual.crm)} of ${fmt(expected.crm)} expected from seed. ` +
      "Counts cover the whole install, across every business.";
    if (actual.databases === expected.databases && actual.seedRows === expected.seedRows && actual.crm === expected.crm) {
      return pass("seed", "Seed status", detail);
    }
    // Verdict and expectation must agree (Dec 19, 2026 audit item 6):
    // a count over the seed expectation is not a pass. Lived-in
    // installs drift because the user adds records, databases, and
    // CRM entries and deletes sample rows, so an overrun, or a small
    // shortfall with no large gap, is a warning that names the extra
    // or missing rows in plain words. A large shortfall in any count
    // means seed data is missing or corrupt (the Dec 9 audit: 103 CRM
    // records against 151), and that still fails.
    const present = (have: number, want: number) => have >= Math.floor(want * 0.9);
    if (
      present(actual.databases, expected.databases) &&
      present(actual.seedRows, expected.seedRows) &&
      present(actual.crm, expected.crm)
    ) {
      const parts: string[] = [];
      const drift = (label: string, have: number, want: number) => {
        if (have > want) parts.push(`${fmt(have - want)} extra ${label} beyond the seed expectation`);
        else if (have < want) parts.push(`${fmt(want - have)} ${label} below the seed expectation`);
      };
      drift("database(s)", actual.databases, expected.databases);
      drift("seeded row(s)", actual.seedRows, expected.seedRows);
      drift("CRM record(s)", actual.crm, expected.crm);
      return warn(
        "seed",
        "Seed status",
        detail +
          ` Warning, not a pass: ${parts.join(", ")}. ` +
          "That is normal on a lived-in install where records were added or sample rows were deleted. " +
          "No action is needed unless you expected a fresh seed."
      );
    }
    return fail("seed", "Seed status", detail + " Seed data looks missing or incomplete. Run the data repair from Settings, then check again. Do not reseed a lived-in install.");
  } catch (err) {
    return fail("seed", "Seed status", "Seed tables missing or unreadable: " + errorMessage(err) + " Run npm run db:migrate && npm run seed.");
  }
}

// ---------------------------------------------------------------------------
// 5. Storage: the actus-uploads bucket must answer a list request
// through the service-role client (same client src/lib/uploads.ts
// uses). Read-only: it lists, it never uploads. When Storage is not
// configured at all the check fails with the setup step instead.
// ---------------------------------------------------------------------------

export type StorageListResult = { error: { message: string } | null };

export async function checkStorage(
  listImpl?: () => Promise<StorageListResult>
): Promise<HealthCheck> {
  if (!storageConfigured()) {
    return fail(
      "storage",
      "Storage",
      "Storage not configured: set SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY, then run the database migrations."
    );
  }
  const list =
    listImpl ??
    (async (): Promise<StorageListResult> => {
      const client = createClient(supabaseUrl() as string, process.env.SUPABASE_SERVICE_ROLE_KEY as string, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { error } = await client.storage.from(UPLOADS_BUCKET).list("", { limit: 1 });
      return { error: error ? { message: error.message } : null };
    });
  try {
    const { error } = await list();
    if (error) {
      if (/bucket.*not found|not found.*bucket/i.test(error.message)) {
        return fail(
          "storage",
          "Storage",
          `Bucket ${UPLOADS_BUCKET} missing: run the database migrations (0003_storage.sql).`
        );
      }
      return fail("storage", "Storage", "Storage list failed: " + error.message);
    }
    return pass("storage", "Storage", `Bucket ${UPLOADS_BUCKET} reachable`);
  } catch (err) {
    return fail("storage", "Storage", "Storage check failed: " + errorMessage(err));
  }
}

// ---------------------------------------------------------------------------
// 6. Environment configuration: required variables present or missing.
// Present/missing ONLY: a value is never printed, and a value that is
// still one of the documented .env.example placeholders counts as
// missing (a copied-but-unfilled .env.local is not configured).
// ---------------------------------------------------------------------------

const REQUIRED_ENV: { label: string; names: string[] }[] = [
  { label: "Supabase URL", names: ["SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL"] },
  { label: "Supabase anon key", names: ["SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY"] },
  { label: "Service-role key", names: ["SUPABASE_SERVICE_ROLE_KEY"] },
  { label: "Widget signing key", names: ["ACTUS_WIDGET_SIGNING_SECRET"] },
];

const OPTIONAL_ENV = [
  "DATABASE_URL",
  "ACTUS_BOOTSTRAP_SECRET",
  "ACTUS_WIDGET_SIGNING_SECRET_PREVIOUS",
  "ACTUS_HOSTED",
  "CRON_SECRET",
  "ACTUS_SOCIAL_KEY",
  "ACTUS_AI_KEY",
  "ACTUS_PLAID_KEY",
  "SOCIAL_BASE_URL",
  "LINKEDIN_CLIENT_ID",
  "LINKEDIN_CLIENT_SECRET",
  "FACEBOOK_APP_ID",
  "FACEBOOK_APP_SECRET",
  "STRIPE_SECRET_KEY",
  "STRIPE_PUBLISHABLE_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "GROQ_API_KEY",
  "AI_IMAGE_API_KEY",
];

// Exact placeholder values from .env.example. A real key never looks
// like these; a copied-but-unfilled .env.local does.
const PLACEHOLDER_VALUES = new Set([
  "generate-a-long-random-secret",
  "paste-anon-key-from-supabase-start-output",
  "paste-service-role-key-from-supabase-start-output",
  "paste-base64-of-32-random-bytes",
  "paste-linkedin-client-id",
  "paste-linkedin-client-secret",
  "paste-facebook-app-id",
  "paste-facebook-app-secret",
  "sk_test_paste-your-stripe-secret-key",
  "pk_test_paste-your-stripe-publishable-key",
  "whsec_paste-your-stripe-webhook-secret",
  "gsk_paste-your-groq-api-key",
  "paste-your-ai-image-api-key",
  "actus-widget-dev-secret",
  "paste-a-long-random-secret",
]);

export function envVarIsSet(env: NodeJS.ProcessEnv, name: string): boolean {
  const raw = env[name];
  if (!raw || !String(raw).trim()) return false;
  const value = String(raw).trim();
  if (PLACEHOLDER_VALUES.has(value)) return false;
  if (value.startsWith("paste-")) return false;
  return true;
}

export function checkEnv(env: NodeJS.ProcessEnv = process.env): HealthCheck {
  const missing = REQUIRED_ENV.filter((r) => !r.names.some((n) => envVarIsSet(env, n)));
  // Widget signing key strength (audit F47): a short key counts as
  // missing, the same rule the widget signer enforces.
  const widgetKey = String(env.ACTUS_WIDGET_SIGNING_SECRET ?? "").trim();
  if (
    widgetKey &&
    widgetKey.length < 32 &&
    !missing.some((r) => r.names.includes("ACTUS_WIDGET_SIGNING_SECRET"))
  ) {
    missing.push({ label: "Widget signing key (at least 32 characters)", names: ["ACTUS_WIDGET_SIGNING_SECRET"] });
  }
  const optionalSet = OPTIONAL_ENV.filter((n) => envVarIsSet(env, n)).length;
  const summary = `${REQUIRED_ENV.length - missing.length} of ${REQUIRED_ENV.length} required set` +
    ` · ${optionalSet} of ${OPTIONAL_ENV.length} optional set`;
  if (missing.length > 0) {
    const names = missing.map((r) => `${r.label} (${r.names.join(" or ")})`).join(", ");
    const hint = names.includes("ACTUS_WIDGET_SIGNING_SECRET")
      ? " For the widget signing key, run the Doctor or start.bat once: it generates and saves one to .env.local, then restart Actus. Hosted installs set it in the deploy environment."
      : "";
    return fail("env", "Environment configuration", `Missing required: ${names}. ${summary}.${hint}`);
  }
  return pass("env", "Environment configuration", summary);
}

// ---------------------------------------------------------------------------
// Run all six checks. One check throwing never fails the report: it
// becomes a failed check with its error as the detail.
// ---------------------------------------------------------------------------

export type HealthCheckDeps = {
  db?: ActusDb;
  fetchImpl?: typeof fetch;
  storageList?: () => Promise<StorageListResult>;
  env?: NodeJS.ProcessEnv;
  seedDir?: string;
  migrationsDir?: string;
  // Private seed dir for the seed check. Defaults to the seed-data-private/
  // sibling of seedDir (auto-detect); pass a non-existent path to force
  // the public Demo-only expectation, which is what the tests do so they
  // pass on a private install too.
  privateDir?: string;
};

export async function runHealthChecks(deps: HealthCheckDeps = {}): Promise<HealthReport> {
  const db = deps.db ?? getDb();
  const env = deps.env ?? process.env;
  const runners: { id: string; label: string; run: () => Promise<HealthCheck> }[] = [
    { id: "database", label: "Database connection", run: () => checkDatabase(db) },
    { id: "migrations", label: "Migration version", run: () => checkMigrations(db, deps.migrationsDir) },
    { id: "auth", label: "Sign-in service", run: () => checkAuth(deps.fetchImpl) },
    { id: "seed", label: "Seed status", run: () => checkSeed(db, deps.seedDir, deps.privateDir) },
    { id: "storage", label: "Storage", run: () => checkStorage(deps.storageList) },
    { id: "env", label: "Environment configuration", run: async () => checkEnv(env) },
  ];
  const checks: HealthCheck[] = [];
  for (const r of runners) {
    try {
      checks.push(await r.run());
    } catch (err) {
      checks.push(fail(r.id, r.label, "Check failed: " + errorMessage(err)));
    }
  }
  // A warning (lived-in seed drift) is not a failure: ok means no
  // check failed. The warn badge still shows on the health page.
  return { ok: checks.every((c) => c.status !== "fail"), checkedAt: new Date().toISOString(), checks };
}
