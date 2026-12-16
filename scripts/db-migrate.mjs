// Apply supabase/migrations/*.sql to Postgres, in order, idempotently.
// Usage: npm run db:migrate
//   or: node scripts/db-migrate.mjs
// Applied files are tracked in the schema_migrations table, so a second
// run prints "already applied" and changes nothing. Each unapplied
// migration runs inside its own transaction. Migrations are plain SQL
// (no BEGIN/COMMIT inside the file); the runner wraps them.
//
// Reconciliation with `supabase start`: the Supabase CLI applies the
// same files on startup and records them in its own history table
// (supabase_migrations.schema_migrations), which this runner also
// consults before deciding what to run, so the documented flow
// (supabase start, then npm run db:migrate, then npm run seed) works
// first time. The migration files themselves use IF NOT EXISTS, so a
// re-run is safe even if the histories ever diverge.
//
// Also imported by scripts/seed.mjs, which migrates before seeding:
//   import { runMigrations } from "./db-migrate.mjs";

import { Pool } from "pg";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_DATABASE_URL,
  loadEnvFiles,
  resolveDatabaseTarget,
  targetLine,
} from "./env-loader.mjs";

export { DEFAULT_DATABASE_URL };

export function databaseUrl() {
  return process.env.DATABASE_URL || DEFAULT_DATABASE_URL;
}

/**
 * Load .env/.env.local and resolve the one target database, the
 * same way seed and the doctor do (audit F11). Throws before any
 * connection when a deployment target is missing.
 */
export function resolveMigrateTarget({ root = process.cwd(), env = process.env, override = "", deployment = false } = {}) {
  const { sources } = loadEnvFiles(root, env);
  return resolveDatabaseTarget({ env, sources, override, deployment });
}

export function migrationsDir() {
  return path.join(process.cwd(), "supabase", "migrations");
}

export function listMigrationFiles(dir = migrationsDir()) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => path.join(dir, f));
}

async function ensureMigrationsTable(client) {
  await client.query(
    "CREATE TABLE IF NOT EXISTS schema_migrations (" +
      "filename TEXT PRIMARY KEY, " +
      "applied_at TIMESTAMPTZ NOT NULL DEFAULT now()" +
      ")"
  );
}

/**
 * One-line description of a database error. node-postgres surfaces a
 * refused connection as an AggregateError with an empty message, so
 * report the code and the wrapped errors instead of printing nothing.
 */
export function describeDbError(err) {
  if (!err) return "unknown error";
  const code = err.code ? err.code + ": " : "";
  if (err instanceof AggregateError) {
    const parts = (err.errors || []).map((e) => (e && e.message) || String(e)).filter(Boolean);
    return code + (parts.join("; ") || "connection failed");
  }
  return code + (err.message || String(err));
}

/**
 * Apply every unapplied migration in supabase/migrations, in filename
 * order. Returns the list of filenames applied by this call (empty when
 * everything was already applied). When no pool is passed, a Pool is
 * created from DATABASE_URL and closed before returning.
 */
/**
 * Backfill the app's own migration history from the Supabase CLI's
 * history table, when it exists.
 *
 * `supabase start` applies supabase/migrations/*.sql itself and records
 * them in supabase_migrations.schema_migrations (schema-qualified). This
 * runner tracks the same files in its own unqualified schema_migrations
 * table. Without reconciliation, a database started by the CLI looks
 * unmigrated to this runner, which re-runs 0001 and fails with 42P07
 * (relation "meta" already exists). Each CLI version is the numeric
 * filename prefix (e.g. "0001" for 0001_initial_schema.sql); a version
 * that matches no local file, or matches more than one, is logged and
 * skipped rather than treated as applied. A missing or unreadable CLI
 * table is not an error: the runner falls back to its own history and
 * to the idempotent DDL in the migration files.
 */
async function backfillFromSupabaseCli(client, files, applied) {
  let versions;
  try {
    const res = await client.query("SELECT version FROM supabase_migrations.schema_migrations");
    versions = res.rows.map((r) => String(r.version));
  } catch {
    return;
  }
  const byName = new Map(files.map((f) => [path.basename(f), f]));
  for (const version of versions) {
    const matches = [...byName.keys()].filter((name) => name.startsWith(version + "_"));
    if (matches.length !== 1) {
      if (matches.length === 0) console.log(`Note: Supabase CLI history lists version ${version} with no matching local migration file; ignoring it.`);
      else console.log(`Note: Supabase CLI version ${version} matches several local files (${matches.join(", ")}); not marking any as applied.`);
      continue;
    }
    const name = matches[0];
    if (applied.has(name)) continue;
    await client.query("INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING", [name]);
    applied.add(name);
    console.log(`Marked migration ${name} as applied (already applied by Supabase CLI).`);
  }
}

export async function runMigrations(pool, opts = {}) {
  const ownPool = !pool;
  let p = pool;
  if (!p) {
    const resolved = opts.target || resolveMigrateTarget(opts);
    if (!opts.quietTarget) console.log(targetLine(resolved, "Migrating database"));
    p = new Pool({ connectionString: resolved.url });
  }
  try {
    const files = listMigrationFiles();
    if (files.length === 0) {
      console.log("No migrations found in " + migrationsDir() + ".");
      return [];
    }
    const client = await p.connect();
    try {
      await ensureMigrationsTable(client);
      const { rows } = await client.query("SELECT filename FROM schema_migrations");
      const applied = new Set(rows.map((r) => r.filename));
      // A database started by `supabase start` already has these
      // migrations applied under the CLI's own history table; reconcile
      // before deciding what to run (see backfillFromSupabaseCli).
      await backfillFromSupabaseCli(client, files, applied);
      const newlyApplied = [];
      for (const file of files) {
        const name = path.basename(file);
        if (applied.has(name)) continue;
        const sql = fs.readFileSync(file, "utf8");
        await client.query("BEGIN");
        try {
          await client.query(sql);
          await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [name]);
          await client.query("COMMIT");
        } catch (err) {
          await client.query("ROLLBACK");
          throw err;
        }
        newlyApplied.push(name);
        console.log("Applied migration " + name + ".");
      }
      if (newlyApplied.length === 0) console.log("All migrations already applied.");
      return newlyApplied;
    } finally {
      client.release();
    }
  } finally {
    if (ownPool) await p.end();
  }
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const argv = process.argv.slice(2);
  const overrideArg = argv.find((a) => a.startsWith("--database-url="));
  runMigrations(null, {
    override: overrideArg ? overrideArg.slice("--database-url=".length) : "",
    deployment: argv.includes("--deployment"),
  }).catch((err) => {
    console.error("db:migrate failed: " + describeDbError(err));
    process.exit(1);
  });
}
