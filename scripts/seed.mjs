// Seed the Postgres Actus database (local Supabase model) from
// seed-data/*.json.
// Usage: npm run seed [-- --force --confirm-reseed=<host:port/db>]
// Without --force it does nothing if the database is already seeded.
// With --force it truncates every app table except process_maps
// (user-edited maps survive a reseed) and seeds fresh. C03: --force
// is destructive, so it also needs --confirm-reseed naming the exact
// resolved target (host and database, as printed below). A missing
// or mismatched confirmation refuses before any connection, so a
// rehearsal can never reseed the wrong database by accident.
// Migrations run first (scripts/db-migrate.mjs), so this works on an
// empty database too. Connects with a pg Pool for the migration step
// and with getDb() for the seed itself; DATABASE_URL defaults to the
// local Supabase Postgres (postgresql://postgres:postgres@localhost:54322/postgres).
//
// Node type-stripping cannot resolve the extensionless relative imports
// the Next bundle uses (src/lib/seed.ts imports ./social-schema, and
// that file will import ./db once its conversion lands). The resolve
// hook registered below maps an extensionless relative import to the
// matching .ts file, so `node scripts/seed.mjs` works with no loader
// flag and no package.json change. It only fires for relative imports
// with no file extension, and falls through when no such file exists.

import { register } from "node:module";
import fs from "node:fs";
import path from "node:path";

const TS_RESOLVE_HOOK = `import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import fs from "node:fs";
export async function resolve(specifier, context, nextResolve) {
  if ((specifier.startsWith("./") || specifier.startsWith("../")) && !/\\.[a-z0-9]+$/i.test(specifier)) {
    const parentPath = fileURLToPath(context.parentURL);
    const base = path.resolve(path.dirname(parentPath), specifier);
    for (const ext of [".ts", ".tsx", ".js", ".mjs"]) {
      if (fs.existsSync(base + ext)) return { url: pathToFileURL(base + ext).href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}`;
register(`data:text/javascript,${encodeURIComponent(TS_RESOLVE_HOOK)}`);

const { checkDatabaseTarget, loadEnvFiles, resolveDatabaseTarget, targetLine } =
  await import("./env-loader.mjs");
// Audit F11: seed resolves the same explicit target as db:migrate
// and the doctor, from the process environment over .env.local over
// .env, and prints the redacted host and database before any write.
// A deployment setup with no DATABASE_URL aborts here, before any
// connection, instead of seeding the local default. --force always
// needs an explicit target: it truncates, so it never runs against
// a guessed database.
const seedArgv = process.argv.slice(2);
const seedOverride = seedArgv.find((a) => a.startsWith("--database-url="));
const { sources: seedEnvSources } = loadEnvFiles(process.cwd(), process.env);
const seedTarget = resolveDatabaseTarget({
  env: process.env,
  sources: seedEnvSources,
  override: seedOverride ? seedOverride.slice("--database-url=".length) : "",
  deployment: seedArgv.includes("--deployment"),
  requireExplicit: seedArgv.includes("--force"),
});
console.log(targetLine(seedTarget, "Seeding database"));
if (seedArgv.includes("--force")) {
  const confirmArg = seedArgv.find((a) => a.startsWith("--confirm-reseed="));
  const confirm = confirmArg ? confirmArg.slice("--confirm-reseed=".length) : "";
  if (!confirm) {
    console.error(
      "Refusing: --force truncates app tables and needs " +
        "--confirm-reseed=" + seedTarget.target + " naming this exact target. " +
        "Nothing was connected to and nothing was written."
    );
    process.exit(2);
  }
  const check = checkDatabaseTarget({ databaseUrl: seedTarget.url, expectedTarget: confirm });
  if (!check.ok) {
    console.error(check.reason + " The destructive reseed did not run.");
    process.exit(2);
  }
}
process.env.DATABASE_URL = seedTarget.url;
const { runMigrations, describeDbError } = await import("./db-migrate.mjs");
const { seedDatabase } = await import("../src/lib/seed.ts");
const { getDb, closeDb } = await import("../src/lib/db.ts");

const force = process.argv.includes("--force");

// Every app table except process_maps (which survives a reseed) and
// schema_migrations (which tracks what is already applied).
const TRUNCATE_TABLES = [
  "meta",
  "crm_records",
  "seed_dbs",
  "seed_rows",
  "custom_cols",
  "col_labels",
  "hidden_cols",
  "custom_values",
  "views",
  "active_views",
  "user_dbs",
  "record_meta",
  "saved_searches",
  "dashboard_layouts",
  "automation_runs",
  "automation_state",
  "bank_feed_txns",
  "social_connections",
  "bank_feed_rules",
  "simplefin_connections",
  "esign_envelopes",
  "esign_fields",
  "esign_audit",
  "stripe_webhook_events",
  "website_preview_tokens",
];

async function main() {
  await runMigrations(null, { target: seedTarget, quietTarget: true });
  const db = getDb();

  const seeded = await db.prepare("SELECT value FROM meta WHERE key = 'seeded'").get();
  if (seeded && !force) {
    console.log(
      "Database is already seeded; nothing changed. A destructive reseed needs " +
        "--force --confirm-reseed=" + seedTarget.target + "."
    );
    return;
  }
  if (force) {
    await db.exec("TRUNCATE " + TRUNCATE_TABLES.join(", "));
  }

  await seedDatabase(db);
  const counts = await db.prepare(
    "SELECT (SELECT COUNT(*) FROM crm_records) AS crm, (SELECT COUNT(*) FROM seed_rows) AS seed, (SELECT COUNT(*) FROM seed_dbs) AS dbs"
  ).get();
  console.log(
    "Seeded Postgres (" + counts.crm + " CRM records, " + counts.seed + " seeded records, " + counts.dbs + " databases)."
  );

  // ---- DEMO MAPS (Stream 2) ----
  // Process-map graphs for the demo verticals live in the process_maps
  // table in the same database, so a reseed never wipes them. ON CONFLICT
  // DO NOTHING on purpose: a map the user already edited keeps their
  // edits across reseeds; only maps that are not there yet are seeded.
  // The main seed above inserts the matching workflows:process-maps
  // table rows (same ids, same titles).
  const verticalsDir = path.join(process.cwd(), "seed-data", "verticals");
  if (fs.existsSync(verticalsDir)) {
    const insertMap = db.prepare(
      `INSERT INTO process_maps
         (id, title, seed_key, current_json, after_a_json, after_b_json, after_c_json, updated_at, entity)
       VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, ?)
       ON CONFLICT (id) DO NOTHING`
    );
    // ENTITY SCOPING (Stream 3): demo trees belong to their demo
    // entity. A row seeded before the entity column existed keeps its
    // graph (ON CONFLICT DO NOTHING skips it), so backfill its entity here.
    const backfillMap = db.prepare(
      "UPDATE process_maps SET entity = ? WHERE id = ? AND (entity IS NULL OR entity = '' OR entity = 'Entity 1')"
    );
    let seededMaps = 0;
    for (const f of fs.readdirSync(verticalsDir).filter((x) => x.endsWith(".json")).sort()) {
      const vertical = JSON.parse(fs.readFileSync(path.join(verticalsDir, f), "utf8"));
      const entityTag = (vertical.entity && vertical.entity.tag) || "Entity 1";
      for (const m of vertical.maps || []) {
        const r = await insertMap.run(m.id, m.title, m.id, JSON.stringify(m.current), "2026-12-08", entityTag);
        seededMaps += r.changes;
        await backfillMap.run(entityTag, m.id);
      }
    }
    // ENTITY 1 STARTER TREE (bugfix batch, Dec 8, 2026): Entity 1 ships
    // no demo vertical, so its Process trees page had no tree to open
    // (the seed-table rows pm1-pm8 have no graph behind them). One small
    // realistic tree, client onboarding in six steps, seeds here with
    // the matching workflows:process-maps row in seed-data/seed.json
    // (same id, same title). Same ON CONFLICT DO NOTHING rule as the demos:
    // a tree the user already edited keeps its edits. seed_key is the
    // id, so the tree lists through its seed-table row, like the demos.
    const starter = JSON.parse(fs.readFileSync(path.join(process.cwd(), "seed-data", "starter-map.json"), "utf8"));
    seededMaps += (await insertMap.run(starter.id, starter.title, starter.id, JSON.stringify(starter.current), "2026-12-08", "Entity 1")).changes;
    console.log("Seeded process_maps (" + seededMaps + " new demo maps).");
  }
}

try {
  await main();
} catch (err) {
  console.error("seed failed: " + describeDbError(err));
  await closeDb();
  process.exit(1);
}
await closeDb();
