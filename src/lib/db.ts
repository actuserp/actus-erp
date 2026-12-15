// Postgres access for the Actus app (local Supabase model, Dec 2026).
//
// The app used to keep all state in local SQLite files (data/actus.db).
// It now talks to Postgres: locally that is the Postgres from
// `supabase start` (Supabase CLI, Docker), and on a self-deploy it is
// the user's own Supabase project. The connection comes from
// DATABASE_URL, defaulting to the local Supabase Postgres
// (postgresql://postgres:postgres@localhost:54322/postgres).
//
// The adapter keeps the call shape the codebase already uses so the
// migration is mechanical, not a rewrite of every query:
//   const db = getDb();
//   const row = await db.prepare("SELECT ... WHERE id = ?").get(id);
//   const rows = await db.prepare("SELECT ...").all();
//   await db.prepare("UPDATE ... SET x = ? WHERE id = ?").run(v, id);
//   await db.exec("BEGIN"); ... await db.exec("COMMIT");
// Differences from the old SQLite handle, all deliberate:
//   - Every method is async. Call sites must await it.
//   - `?` placeholders are translated to Postgres `$1, $2, ...`.
//   - `INSERT OR IGNORE` is translated to `ON CONFLICT DO NOTHING`.
//   - `PRAGMA table_info(name)` is translated to information_schema.
//   - Transactions use one shared connection: every query in this
//     process goes through the same pg.Client, so BEGIN / COMMIT /
//     ROLLBACK work exactly the way they did on the old single SQLite
//     connection, with no per-request checkout to get wrong. (An
//     earlier Pool + AsyncLocalStorage design could not work: a store
//     set inside exec("BEGIN") does not propagate back to the caller's
//     async context, so transactions silently ran on the wrong
//     connection. One connection per process is also the right shape
//     for a local app and for one serverless function instance.)
//   - There is no auto-seed and no auto-schema here. The database must
//     be migrated and seeded first (supabase/migrations + npm run seed).
//     getDb() fails loudly when the meta table is missing, with the
//     setup command in the error, instead of silently creating an
//     empty database.
//   - `getMapsDb()` returns the same Postgres handle: process maps live
//     in the process_maps table now, and reseeds are non-destructive,
//     so the separate maps file is no longer needed.
//   - There is no getAuthDb(). Credentials and sessions are Supabase
//     Auth now; see src/lib/auth.ts.

import { Client, types as pgTypes } from "pg";
import { redactSecretText } from "./integration-secrets";

// COUNT(*) and other int8 columns come back as strings from node-postgres
// by default. Parse them as numbers so `count.c > 0` and `count.c + 1`
// behave the way the old SQLite code expected.
pgTypes.setTypeParser(20, (v: string) => parseInt(v, 10));
pgTypes.setTypeParser(1700, (v: string) => parseFloat(v));

export type DbValue = string | number | boolean | null | undefined;

export interface StatementResult {
  changes: number;
}

export interface Statement {
  get<T = Record<string, unknown>>(...params: DbValue[]): Promise<T | undefined>;
  all<T = Record<string, unknown>>(...params: DbValue[]): Promise<T[]>;
  run(...params: DbValue[]): Promise<StatementResult>;
}

export interface ActusDb {
  prepare(sql: string): Statement;
  exec(sql: string): Promise<void>;
  query<T = Record<string, unknown>>(sql: string, params?: DbValue[]): Promise<{ rows: T[]; rowCount: number }>;
}

const DEFAULT_DATABASE_URL = "postgresql://postgres:postgres@localhost:54322/postgres";

export function databaseUrl(): string {
  return process.env.DATABASE_URL || DEFAULT_DATABASE_URL;
}

let clientPromise: Promise<Client> | null = null;

// One shared connection per process (see header). Lazily connected on
// first use; a dropped connection is forgotten so the next call
// reconnects instead of reusing a dead client.
function getClient(): Promise<Client> {
  if (!clientPromise) {
    const connectionString = databaseUrl();
    clientPromise = (async () => {
      const c = new Client({
        connectionString,
        ssl: connectionString.includes("sslmode=require") ? { rejectUnauthorized: false } : undefined,
      });
      c.on("error", (err) => {
        console.error("[actus-db] connection error:", redactSecretText(err instanceof Error ? err.message : String(err)));
        if (clientPromise) clientPromise = null;
      });
      await c.connect();
      return c;
    })();
    clientPromise.catch(() => {
      clientPromise = null;
    });
  }
  return clientPromise;
}

/** Close the connection. Used by one-shot scripts (npm run seed); the server never calls this. */
export async function closeDb(): Promise<void> {
  if (clientPromise) {
    const p = clientPromise;
    clientPromise = null;
    const c = await p.catch(() => null);
    if (c) await c.end().catch(() => {});
  }
}

// Translate `?` placeholders to Postgres `$1, $2, ...`, skipping `?`
// characters inside single-quoted string literals.
function translatePlaceholders(sql: string): string {
  let out = "";
  let n = 0;
  let inString = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (inString) {
      out += ch;
      if (ch === "'") {
        if (sql[i + 1] === "'") {
          out += sql[i + 1];
          i++;
        } else {
          inString = false;
        }
      }
      continue;
    }
    if (ch === "'") {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "?") {
      n++;
      out += "$" + n;
      continue;
    }
    out += ch;
  }
  return out;
}

// `INSERT OR IGNORE INTO t (cols) VALUES (...)` has no Postgres spelling.
// The codebase only uses it for single-row inserts, so translate it to
// `INSERT INTO t (cols) VALUES (...) ON CONFLICT DO NOTHING`.
function translateInsertOrIgnore(sql: string): string {
  const m = /INSERT\s+OR\s+IGNORE\s+INTO\s+("[^"]+"|[A-Za-z_][\w.]*)\s*(\([^;]*?\))?\s*VALUES\s*(\((?:[^()]|\([^()]*\))*\))/i.exec(sql);
  if (!m) {
    throw new Error(
      "ActusDb: INSERT OR IGNORE statement could not be translated to Postgres, rewrite it with ON CONFLICT: " + sql
    );
  }
  const [, table, cols, values] = m;
  const rest = sql.slice(m.index! + m[0].length);
  return `INSERT INTO ${table} ${cols ?? ""} VALUES ${values} ON CONFLICT DO NOTHING${rest}`;
}

const PRAGMA_TABLE_INFO = /^\s*PRAGMA\s+table_info\(\s*"?([A-Za-z_][\w]*)"?\s*\)\s*;?\s*$/i;

function translateSql(sql: string): { text: string; pragmaTable?: string } {
  const pragma = PRAGMA_TABLE_INFO.exec(sql);
  if (pragma) {
    return {
      text: "SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position",
      pragmaTable: pragma[1],
    };
  }
  let text = sql;
  if (/INSERT\s+OR\s+IGNORE\s+INTO/i.test(text)) text = translateInsertOrIgnore(text);
  return { text: translatePlaceholders(text) };
}

async function runQuery<T = Record<string, unknown>>(
  sql: string,
  params: DbValue[]
): Promise<{ rows: T[]; rowCount: number }> {
  await ensureMigrated();
  const { text, pragmaTable } = translateSql(sql);
  const values = (pragmaTable ? [pragmaTable, ...params] : params).map((v) => (v === undefined ? null : v));
  const res = await (await getClient()).query(text, values);
  return { rows: (res.rows ?? []) as T[], rowCount: res.rowCount ?? 0 };
}

function toStatement(sql: string): Statement {
  return {
    async get<T = Record<string, unknown>>(...params: DbValue[]): Promise<T | undefined> {
      const { rows } = await runQuery<T>(sql, params);
      return rows[0];
    },
    async all<T = Record<string, unknown>>(...params: DbValue[]): Promise<T[]> {
      const { rows } = await runQuery<T>(sql, params);
      return rows;
    },
    async run(...params: DbValue[]): Promise<StatementResult> {
      const { rowCount } = await runQuery(sql, params);
      return { changes: rowCount };
    },
  };
}


async function execSql(sql: string): Promise<void> {
  await ensureMigrated();
  // BEGIN / COMMIT / ROLLBACK and multi-statement DDL all go through
  // the one shared connection, so transaction boundaries just work.
  // node-postgres sends multi-statement strings as one simple query.
  await (await getClient()).query(sql);
}

let migratedCheckDone = false;

async function ensureMigrated(): Promise<void> {
  if (migratedCheckDone) return;
  const { rows } = await (await getClient()).query(
    "SELECT to_regclass('public.meta') AS t"
  );
  if (!rows[0]?.t) {
    throw new Error(
      "Actus database is not set up yet (table meta is missing). Run the local Supabase stack and seed it first: " +
        "supabase start, then npm run db:migrate && npm run seed. See docs/local-supabase-setup.md."
    );
  }
  migratedCheckDone = true;
}

function createDb(): ActusDb {
  return {
    prepare(sql: string): Statement {
      return toStatement(sql);
    },
    async exec(sql: string): Promise<void> {
      await execSql(sql);
    },
    async query<T = Record<string, unknown>>(sql: string, params: DbValue[] = []): Promise<{ rows: T[]; rowCount: number }> {
      return runQuery<T>(sql, params);
    },
  };
}

export function getDb(): ActusDb {
  const g = globalThis as unknown as { __actusDb?: ActusDb };
  if (g.__actusDb) return g.__actusDb;
  const db = createDb();
  g.__actusDb = db;
  return db;
}

/**
 * Awaitable form of the migrated check, for scripts and tests. The
 * check also runs inside every query, so a misconfigured deploy fails
 * with the setup instructions instead of serving empty pages.
 */
export async function assertDbMigrated(): Promise<void> {
  await ensureMigrated();
}

/**
 * Process maps live in the process_maps table in the same Postgres
 * database now. Reseeds are non-destructive, so the old reason for a
 * separate maps file (surviving `npm run seed -- --force`) is gone.
 */
export function getMapsDb(): ActusDb {
  return getDb();
}
