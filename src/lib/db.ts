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
//   - A unit of work that must commit or roll back together runs
//     through db.withTransaction(callback): a client is checked out
//     of the pool for that unit alone, the callback receives a handle
//     bound to that client, and the client is released in a finally
//     block. Two overlapping units therefore never share a
//     transaction, so one request cannot commit or roll back another
//     request's writes (audit F06). A nested withTransaction, on the
//     transaction handle or on the root handle inside the callback,
//     passes the same client through instead of checking out a
//     second one. AsyncLocalStorage carries the transaction handle
//     into helpers that call getDb() themselves; it is entered by
//     withTransaction around the callback, never by exec("BEGIN"),
//     because a store set inside exec does not propagate back to the
//     caller's async context.
//   - Legacy call sites that still drive exec("BEGIN") / COMMIT by
//     hand keep the old shared connection, so their transaction
//     boundaries keep working until they migrate to withTransaction.
//     Ledger, period-close, payroll-adjacent, seed-row, and tab
//     writes migrated in audit Batch 3. New code must use
//     withTransaction, never a hand-driven BEGIN.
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

import { AsyncLocalStorage } from "node:async_hooks";
import { Client, Pool, types as pgTypes, type PoolClient } from "pg";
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
  /**
   * Run one unit of work on a checked-out pool client: BEGIN, the
   * callback with a handle bound to that client, COMMIT on success,
   * ROLLBACK on any throw, and the client released in finally either
   * way. Nested calls pass the same client through.
   */
  withTransaction<T>(fn: (tx: ActusDb) => Promise<T>): Promise<T>;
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

let pool: Pool | null = null;

// Pool for withTransaction checkouts. One client per unit of work, so
// overlapping requests hold separate transactions. The pool is lazy:
// importing this module never opens a connection.
function getPool(): Pool {
  if (!pool) {
    const connectionString = databaseUrl();
    pool = new Pool({
      connectionString,
      max: 10,
      ssl: connectionString.includes("sslmode=require") ? { rejectUnauthorized: false } : undefined,
    });
    pool.on("error", (err) => {
      console.error("[actus-db] pool error:", redactSecretText(err instanceof Error ? err.message : String(err)));
    });
  }
  return pool;
}

/** Pool checkout counts, for health checks and transaction tests. */
export function getDbPoolStats(): { total: number; idle: number; waiting: number } {
  if (!pool) return { total: 0, idle: 0, waiting: 0 };
  return { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount };
}

// The transaction handle for the unit of work running in this async
// context, if any. Root-handle queries route to it, so a helper that
// calls getDb() inside a withTransaction callback joins that unit
// instead of writing on the shared connection beside it.
const txContext = new AsyncLocalStorage<ActusDb>();

/** Close the connections. Used by one-shot scripts (npm run seed); the server never calls this. */
export async function closeDb(): Promise<void> {
  if (pool) {
    const p = pool;
    pool = null;
    await p.end().catch(() => {});
  }
  if (clientPromise) {
    const p = clientPromise;
    clientPromise = null;
    const c = await p.catch(() => null);
    if (c) await c.end().catch(() => {});
  }
  migratedCheckDone = false;
  migratedCheckPromise = null;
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

type Queryable = Pick<Client, "query"> | Pick<PoolClient, "query">;

async function runQuery<T = Record<string, unknown>>(
  sql: string,
  params: DbValue[],
  bound?: Queryable
): Promise<{ rows: T[]; rowCount: number }> {
  await ensureMigrated();
  const { text, pragmaTable } = translateSql(sql);
  const values = (pragmaTable ? [pragmaTable, ...params] : params).map((v) => (v === undefined ? null : v));
  const client = bound ?? (await getClient());
  const res = await client.query(text, values);
  return { rows: (res.rows ?? []) as T[], rowCount: res.rowCount ?? 0 };
}

function toStatement(sql: string, bound?: Queryable): Statement {
  return {
    async get<T = Record<string, unknown>>(...params: DbValue[]): Promise<T | undefined> {
      const { rows } = await runQuery<T>(sql, params, bound);
      return rows[0];
    },
    async all<T = Record<string, unknown>>(...params: DbValue[]): Promise<T[]> {
      const { rows } = await runQuery<T>(sql, params, bound);
      return rows;
    },
    async run(...params: DbValue[]): Promise<StatementResult> {
      const { rowCount } = await runQuery(sql, params, bound);
      return { changes: rowCount };
    },
  };
}

async function execSql(sql: string, bound?: Queryable): Promise<void> {
  await ensureMigrated();
  // On a transaction handle this runs on the checked-out client. On
  // the root handle, legacy BEGIN / COMMIT / ROLLBACK and
  // multi-statement DDL go through the one shared connection, so
  // hand-driven transaction boundaries keep working until those
  // call sites migrate to withTransaction. node-postgres sends
  // multi-statement strings as one simple query.
  const client = bound ?? (await getClient());
  await client.query(sql);
}

let migratedCheckDone = false;
let migratedCheckPromise: Promise<void> | null = null;

async function ensureMigrated(): Promise<void> {
  if (migratedCheckDone) return;
  if (!migratedCheckPromise) {
    migratedCheckPromise = (async () => {
      const { rows } = await (await getClient()).query("SELECT to_regclass('public.meta') AS t");
      if (!rows[0]?.t) {
        throw new Error(
          "Actus database is not set up yet (table meta is missing). Run the local Supabase stack and seed it first: " +
            "supabase start, then npm run db:migrate && npm run seed. See docs/local-supabase-setup.md."
        );
      }
      migratedCheckDone = true;
    })();
    migratedCheckPromise.catch(() => {
      migratedCheckPromise = null;
    });
  }
  return migratedCheckPromise;
}

function createDb(bound?: PoolClient): ActusDb {
  const db: ActusDb = {
    prepare(sql: string): Statement {
      // Root handle inside a transaction callback: route to the
      // checked-out client for that unit of work.
      const tx = bound ? undefined : txContext.getStore();
      if (tx) return tx.prepare(sql);
      return toStatement(sql, bound);
    },
    async exec(sql: string): Promise<void> {
      const tx = bound ? undefined : txContext.getStore();
      if (tx) return tx.exec(sql);
      await execSql(sql, bound);
    },
    async query<T = Record<string, unknown>>(sql: string, params: DbValue[] = []): Promise<{ rows: T[]; rowCount: number }> {
      const tx = bound ? undefined : txContext.getStore();
      if (tx) return tx.query<T>(sql, params);
      return runQuery<T>(sql, params, bound);
    },
    async withTransaction<T>(fn: (tx: ActusDb) => Promise<T>): Promise<T> {
      // Nested unit: pass the same checked-out client through. An
      // inner throw propagates to the outer unit, which rolls back
      // the whole thing; there is no partial inner commit.
      if (bound) return fn(db);
      const ambient = txContext.getStore();
      if (ambient) return fn(ambient);
      await ensureMigrated();
      const client = await getPool().connect();
      const tx = createDb(client);
      let released = false;
      const release = (destroy?: Error) => {
        if (released) return;
        released = true;
        client.release(destroy);
      };
      try {
        await client.query("BEGIN");
        const result = await txContext.run(tx, () => fn(tx));
        const committed = await client.query("COMMIT");
        if (committed.command === "ROLLBACK") throw new Error("Transaction was rolled back before commit.");
        return result;
      } catch (err) {
        try {
          await client.query("ROLLBACK");
        } catch {
          // A client that cannot roll back is destroyed, not pooled.
          release(err instanceof Error ? err : new Error(String(err)));
        }
        throw err;
      } finally {
        release();
      }
    },
  };
  return db;
}

/**
 * withTransaction for a handle that may be a test double without the
 * method: fall back to hand-driven BEGIN / COMMIT on that handle so
 * the unit still commits or rolls back as one.
 */
export async function withDbTransaction<T>(db: ActusDb, fn: (tx: ActusDb) => Promise<T>): Promise<T> {
  if (typeof db.withTransaction === "function") return db.withTransaction(fn);
  await db.exec("BEGIN");
  try {
    const result = await fn(db);
    await db.exec("COMMIT");
    return result;
  } catch (err) {
    try {
      await db.exec("ROLLBACK");
    } catch {
      // Nothing to roll back.
    }
    throw err;
  }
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
