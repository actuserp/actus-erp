// Shared scratch-Postgres helpers for node:test files.
//
// Live database selection, in order: ACTUS_TEST_DATABASE_URL,
// DATABASE_URL, then the local defaults
// postgresql://postgres:postgres@localhost:54322/postgres (the
// `supabase start` Postgres) and ...:5432/postgres (a plain local
// Postgres). The first URL that answers is the admin connection; a
// scratch database is created on it, migrations are applied, and the
// caller drops it afterwards.
//
// Migration 0003 (the Supabase Storage bucket) is attempted and
// skipped with a note when the storage schema does not exist, which
// is the case on a plain Postgres without Supabase. On a Supabase
// Postgres it applies normally.
import { Client } from "pg";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

export function candidateDatabaseUrls() {
  return [
    process.env.ACTUS_TEST_DATABASE_URL,
    process.env.DATABASE_URL,
    "postgresql://postgres:postgres@localhost:54322/postgres",
    "postgresql://postgres:postgres@localhost:5432/postgres",
  ].filter(Boolean);
}

async function tryConnect(url) {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 2000 });
  try {
    await client.connect();
    await client.query("SELECT 1");
    return client;
  } catch {
    await client.end().catch(() => {});
    return null;
  }
}

// Returns { admin, url } for the first reachable Postgres, or null
// when none answers. The returned admin client stays open for the
// caller to create and drop scratch databases; close it with .end().
export async function findLivePostgres() {
  for (const url of candidateDatabaseUrls()) {
    const client = await tryConnect(url);
    if (client) return { admin: client, url };
  }
  return null;
}

export async function createScratchDb(admin, prefix) {
  const name = `${prefix}_${crypto.randomBytes(4).toString("hex")}`;
  await admin.query(`CREATE DATABASE "${name}"`);
  return name;
}

export function scratchDbUrl(adminUrl, dbName) {
  const u = new URL(adminUrl);
  u.pathname = "/" + dbName;
  return u.toString();
}

// Apply supabase/migrations/*.sql to a scratch database, in order,
// each inside its own transaction. Migration 0003 is skipped with a
// note when the storage schema is absent (plain Postgres).
export async function applyMigrations(connectionString, log) {
  const client = new Client({ connectionString });
  await client.connect();
  try {
    const dir = path.join(root, "supabase", "migrations");
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
      const sql = fs.readFileSync(path.join(dir, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        if (file.startsWith("0003_") && /storage/i.test(err.message)) {
          log?.(
            `skipped ${file} (no storage schema on plain Postgres; ` +
              "the code under test does not touch Storage)."
          );
          continue;
        }
        throw err;
      }
    }
  } finally {
    await client.end();
  }
}
