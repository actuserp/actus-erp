// Sign-in for Actus, backed by Supabase Auth (Dec 9, 2026 migration).
//
// The old hand-rolled store is gone: no more scrypt hashes or random
// session tokens in a local SQLite file (data/actus-auth.db), and no
// Secure-less cookie. Credentials and sessions now live in Supabase
// Auth:
//
//   - Sign-in goes through Supabase Auth (signInWithPassword). The app
//     session is the Supabase session, carried in httpOnly cookies that
//     @supabase/ssr manages (sb-<project-ref>-auth-token and friends).
//   - getSessionUser(request) resolves the Supabase user from the
//     request cookies, then loads the matching users:users profile row
//     plus entity access from Postgres via getDb(). A Supabase user
//     with no matching profile row, or a non-Active status, is not a
//     session user.
//   - The users:users seed rows stay the profile source (id, name,
//     role, status, email cell). The link between a Supabase Auth user
//     and a profile row is the email address, and the Auth user's
//     metadata also carries actus_user_id.
//
// Env vars (all server-side, never exposed to the browser):
//   SUPABASE_URL, SUPABASE_ANON_KEY       - every Supabase call. Each
//     falls back to its NEXT_PUBLIC_ twin (NEXT_PUBLIC_SUPABASE_URL,
//     NEXT_PUBLIC_SUPABASE_ANON_KEY) when the bare name is unset, so
//     the four vars in .env.example are sufficient; a deploy that needs
//     a different server-side URL can still set the bare names, which win.
//   SUPABASE_SERVICE_ROLE_KEY             - admin calls only (setup,
//     status, admin password resets). Never sent to the browser, and
//     there is no NEXT_PUBLIC_ twin for it, ever.
//   ACTUS_BOOTSTRAP_SECRET                - first-run setup only: the
//     caller must present this secret or setup is refused.
//
// Passwords are never stored, hashed, or compared by this file any
// more. hashPassword / verifyPassword / setCredential and the whole
// local session store were removed with the old auth database; the
// only scrypt left is dummyVerify, a fixed dummy hash burned so an
// unknown email costs the same time as a wrong password.
//
// Brute-force friction lives in Postgres now (supabase/migrations/
// 0002_login_attempts.sql): a short delay on every failed login, a
// longer delay after 5 failures in 10 minutes. Delays are server-side
// sleeps, same policy shape as the old in-memory Map.

import { scryptSync, timingSafeEqual } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { getDb, type ActusDb } from "./db";
import { logAudit } from "./audit";

export const USERS_DB_KEY = "users:users";
export const ENTITY_ACCESS_DB_KEY = "users:entity-access";
export const DEFAULT_ADMIN_ID = "u1";
export const MIN_PASSWORD_LENGTH = 8;

/** Env var whose value a first-run setup request must present. */
export const BOOTSTRAP_SECRET_ENV = "ACTUS_BOOTSTRAP_SECRET";
/** Header a setup request may carry the bootstrap secret in. */
export const BOOTSTRAP_SECRET_HEADER = "x-actus-bootstrap-secret";

// ---------------------------------------------------------------------------
// Supabase clients
// ---------------------------------------------------------------------------

/** Supabase URL for server-side calls: SUPABASE_URL first, then the NEXT_PUBLIC_ twin. */
export function supabaseUrl(): string | undefined {
  return process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || undefined;
}

/** Supabase anon key for server-side calls: SUPABASE_ANON_KEY first, then the NEXT_PUBLIC_ twin. */
export function supabaseAnonKey(): string | undefined {
  return process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || undefined;
}

/**
 * Whether Supabase Auth is configured on this install. When it is,
 * identity comes from the session only: a caller-supplied actor name
 * is never trusted, and a Supabase user with no Active profile is
 * not signed in. When it is not (local development with no auth
 * setup), the older actor-name fallback stays available so local
 * tooling keeps working; middleware still gates the real app.
 */
export function supabaseAuthConfigured(): boolean {
  return Boolean(supabaseUrl() && supabaseAnonKey());
}

export function supabaseEnv(): { url: string; anonKey: string } {
  const url = supabaseUrl();
  const anonKey = supabaseAnonKey();
  if (!url || !anonKey) {
    throw new Error(
      "Supabase Auth is not configured: set SUPABASE_URL and SUPABASE_ANON_KEY (or NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY) in the server environment, then restart the app."
    );
  }
  return { url, anonKey };
}

/** Service-role client for admin calls (list/create/update Auth users). Server only. */
export function createServiceRoleClient(): SupabaseClient {
  const { url } = supabaseEnv();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceKey) {
    throw new Error(
      "SUPABASE_SERVICE_ROLE_KEY is not set in the server environment. Admin auth calls (first-run setup, setup status, admin password resets) need it."
    );
  }
  return createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
}

/**
 * Secure cookies on https, never on plain http localhost: a Secure
 * cookie set over http is silently dropped by the browser, which
 * would break local sign-in. Behind a proxy, x-forwarded-proto is
 * the signal; in production, always secure.
 */
export function shouldSecureCookie(request: Request): boolean {
  if (process.env.NODE_ENV === "production") return true;
  const url = new URL(request.url);
  if (url.protocol === "https:") return true;
  return request.headers.get("x-forwarded-proto") === "https";
}

function parseRequestCookies(request: Request): { name: string; value: string }[] {
  const header = request.headers.get("cookie");
  if (!header) return [];
  const out: { name: string; value: string }[] = [];
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    if (name) out.push({ name, value: part.slice(idx + 1).trim() });
  }
  return out;
}

function serializeSetCookie(name: string, value: string, options: CookieOptions, secure: boolean): string {
  let out = `${name}=${value}; Path=${options.path ?? "/"}`;
  if (options.maxAge !== undefined) out += `; Max-Age=${options.maxAge}`;
  if (options.domain) out += `; Domain=${options.domain}`;
  if (options.expires) out += `; Expires=${options.expires.toUTCString()}`;
  if (options.httpOnly ?? true) out += "; HttpOnly";
  if (secure) out += "; Secure";
  const sameSite = options.sameSite;
  if (typeof sameSite === "string") {
    out += `; SameSite=${sameSite.charAt(0).toUpperCase() + sameSite.slice(1)}`;
  } else if (sameSite === true) {
    out += "; SameSite=Strict";
  } else {
    out += "; SameSite=Lax";
  }
  return out;
}

export type RouteSupabaseClient = {
  supabase: SupabaseClient;
  /** Set-Cookie strings the client wrote (sign-in, refresh, sign-out). Forward them on the response. */
  setCookies: string[];
};

/**
 * A per-request Supabase client for route handlers, backed by the
 * request cookies. Cookie writes (sign-in, token refresh, sign-out)
 * are captured as Set-Cookie strings instead of being lost: the
 * caller must pass them to authJson as the setCookie argument.
 */
export function createRouteSupabaseClient(request: Request): RouteSupabaseClient {
  const { url, anonKey } = supabaseEnv();
  const secure = shouldSecureCookie(request);
  const setCookies: string[] = [];
  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll: () => parseRequestCookies(request),
      setAll: (cookiesToSet) => {
        for (const { name, value, options } of cookiesToSet) {
          setCookies.push(serializeSetCookie(name, value, options, secure));
        }
      },
    },
  });
  return { supabase, setCookies };
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

// ---------------------------------------------------------------------------
// Users + entity access (read from Postgres via getDb)
// ---------------------------------------------------------------------------

export type ActusUser = {
  id: string;
  name: string;
  role: string;
  status: string;
  email: string;
};

/** Column index of a label in users:users, -1 when the column is absent. */
export async function usersColIndex(db: ActusDb, label: string): Promise<number> {
  const row = await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(USERS_DB_KEY) as { cols: string } | undefined;
  if (!row) return -1;
  const cols = JSON.parse(row.cols) as [string, string?][];
  return cols.findIndex((c) => c[0] === label);
}

export async function getUserById(db: ActusDb, userId: string): Promise<ActusUser | null> {
  const emailIdx = await usersColIndex(db, "Email");
  const row = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ? AND id = ?").get(USERS_DB_KEY, userId)) as
    | { id: string; cells: string }
    | undefined;
  if (!row) return null;
  const cells = JSON.parse(row.cells) as unknown[];
  return {
    id: String(cells[0] ?? ""),
    name: String(cells[1] ?? ""),
    role: String(cells[2] ?? "").trim(),
    status: String(cells[4] ?? ""),
    email: emailIdx >= 0 ? String(cells[emailIdx + 1] ?? "") : "",
  };
}

export async function getUserByEmail(db: ActusDb, email: string): Promise<ActusUser | null> {
  const emailIdx = await usersColIndex(db, "Email");
  if (emailIdx < 0) return null;
  const wanted = normalizeEmail(email);
  const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?").all(USERS_DB_KEY)) as {
    id: string;
    cells: string;
  }[];
  for (const row of rows) {
    const cells = JSON.parse(row.cells) as unknown[];
    if (normalizeEmail(String(cells[emailIdx + 1] ?? "")) === wanted) return getUserById(db, row.id);
  }
  return null;
}

/**
 * Add the Email column to users:users on databases seeded before it
 * existed, and pad every row with a blank email. Idempotent: a database
 * that already has the column is untouched. Appended at the end so every
 * existing column keeps its index (Cost rate stays at index 5).
 * Fresh installs get the column from seed-data/seed.json instead.
 */
export async function ensureUsersEmailColumn(db: ActusDb): Promise<void> {
  const row = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(USERS_DB_KEY)) as { cols: string } | undefined;
  if (!row) return;
  const cols = JSON.parse(row.cols) as [string, string?][];
  if (cols.some((c) => c[0] === "Email")) return;
  cols.push(["Email"]);
  await db.exec("BEGIN");
  try {
    await db.prepare("UPDATE seed_dbs SET cols = ? WHERE key = ?").run(JSON.stringify(cols), USERS_DB_KEY);
    const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?").all(USERS_DB_KEY)) as {
      id: string;
      cells: string;
    }[];
    const upd = db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?");
    for (const r of rows) {
      const cells = JSON.parse(r.cells) as unknown[];
      while (cells.length < cols.length + 1) cells.push("");
      await upd.run(JSON.stringify(cells), USERS_DB_KEY, r.id);
    }
    await db.exec("COMMIT");
  } catch (err) {
    try {
      await db.exec("ROLLBACK");
    } catch {
      // Nothing to roll back.
    }
    throw err;
  }
}

/** Write the visible (non-secret) email cell on a users:users row. */
export async function setUserEmailCell(db: ActusDb, userId: string, email: string): Promise<void> {
  await ensureUsersEmailColumn(db);
  const emailIdx = await usersColIndex(db, "Email");
  if (emailIdx < 0) return;
  const row = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get(USERS_DB_KEY, userId)) as
    | { cells: string }
    | undefined;
  if (!row) return;
  const cells = JSON.parse(row.cells) as unknown[];
  while (cells.length < emailIdx + 2) cells.push("");
  cells[emailIdx + 1] = email;
  await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(JSON.stringify(cells), USERS_DB_KEY, userId);
}

export type EntityAccess = { entities: string[]; defaultEntity: string };

/** Allowed entities + default entity for a user, by name (entity-access rows are keyed by name). */
export async function getEntityAccess(db: ActusDb, userName: string): Promise<EntityAccess> {
  const rows = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ?").all(ENTITY_ACCESS_DB_KEY)) as {
    cells: string;
  }[];
  for (const row of rows) {
    const cells = JSON.parse(row.cells) as unknown[];
    if (String(cells[1] ?? "") !== userName) continue;
    const entities = String(cells[2] ?? "")
      .split(",")
      .map((e) => e.trim())
      .filter(Boolean);
    const requested = String(cells[3] ?? "").trim();
    return { entities, defaultEntity: entities.includes(requested) ? requested : entities[0] || "" };
  }
  return { entities: ["Entity 1"], defaultEntity: "Entity 1" };
}

// ---------------------------------------------------------------------------
// Supabase Auth admin lookups (service-role key)
// ---------------------------------------------------------------------------

export type SupabaseAuthUser = { id: string; email: string | null };

/** True when at least one Supabase Auth user exists (first-run gate for setup/status). */
export async function supabaseAuthUsersExist(): Promise<boolean> {
  const admin = createServiceRoleClient();
  const { data, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 1 });
  if (error) throw new Error("Could not list Supabase Auth users: " + error.message);
  return (data?.users?.length ?? 0) > 0;
}

/** The Supabase Auth user with this email, or null. Paginates the admin list. */
export async function findSupabaseUserByEmail(email: string): Promise<SupabaseAuthUser | null> {
  const wanted = normalizeEmail(email);
  const admin = createServiceRoleClient();
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 100 });
    if (error) throw new Error("Could not list Supabase Auth users: " + error.message);
    const users = data?.users ?? [];
    for (const u of users) {
      if (u.email && normalizeEmail(u.email) === wanted) return { id: u.id, email: u.email };
    }
    if (users.length < 100) return null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

export type SessionUser = {
  userId: string;
  name: string;
  role: string;
  entities: string[];
  defaultEntity: string;
  email: string;
};

/**
 * The signed-in user for this request, or null. Resolves the Supabase
 * user from the request cookies (validating the token with Supabase
 * Auth), then loads the matching users:users profile row. A Supabase
 * user with no profile row, or a non-Active status, is not a session
 * user. Pass setCookies to capture refreshed session cookies and
 * forward them on the response.
 */
export async function getSessionUser(request: Request, setCookies?: string[]): Promise<SessionUser | null> {
  let routeClient: RouteSupabaseClient;
  try {
    routeClient = createRouteSupabaseClient(request);
  } catch {
    return null;
  }
  const { data, error } = await routeClient.supabase.auth.getUser();
  if (setCookies) setCookies.push(...routeClient.setCookies);
  if (error || !data.user || !data.user.email) return null;
  const db = getDb();
  const user = await getUserByEmail(db, data.user.email);
  if (!user || user.status !== "Active") return null;
  const access = await getEntityAccess(db, user.name);
  return {
    userId: user.id,
    name: user.name,
    role: user.role,
    entities: access.entities,
    defaultEntity: access.defaultEntity,
    email: user.email,
  };
}

/**
 * The signed-in user for a server component render, or null. Reads
 * the request cookies through next/headers and validates them the
 * same way getSessionUser does for route handlers. The next/headers
 * import is dynamic so this module stays importable from plain Node
 * (tests import it without a request scope). A signed-out caller
 * gets null, never an error.
 */
export async function getSessionUserFromHeaders(): Promise<SessionUser | null> {
  try {
    const { headers } = await import("next/headers");
    const h = await headers();
    const req = new Request("http://localhost/", { headers: Object.fromEntries(h.entries()) });
    return getSessionUser(req);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Audit (delegates to src/lib/audit.ts logAudit)
//
// Best-effort by design: an audit failure never fails the auth call.
// ---------------------------------------------------------------------------

export async function logAuthAudit(
  db: ActusDb,
  userId: string,
  userName: string,
  detail: string,
  actor?: string
): Promise<void> {
  await logAudit(db, {
    action: "edited",
    dbKey: USERS_DB_KEY,
    dbLabel: "Users",
    rowId: userId,
    title: userName,
    actor: actor ?? userName,
    detail,
  });
}

// ---------------------------------------------------------------------------
// Brute-force friction (Postgres login_attempts table, migration 0002)
// A short delay on every failed login so password guessing is slow,
// plus a dummy hash check when the email is unknown so a missing
// email costs the same time as a wrong password. After 5 failures
// inside 10 minutes the delay grows to 5 seconds. Delays are
// server-side sleeps. When the table is missing (migration 0002 not
// applied yet) the calls warn and fall back to the base delay instead
// of failing the login.
// ---------------------------------------------------------------------------

const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_FAILURE_LIMIT = 5;
const BASE_FAILURE_DELAY_MS = 500;
const LOCKED_FAILURE_DELAY_MS = 5000;

const SCRYPT_OPTS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
// Fixed dummy salt/hash (module load, same as the old code): verifying
// against this costs the same as a real check, so an unknown email
// takes as long as a wrong password.
const DUMMY_SALT = Buffer.from("00000000000000000000000000000000", "hex");
const DUMMY_HASH = scryptSync("actus-dummy-password-that-is-never-a-real-password", DUMMY_SALT, 64, SCRYPT_OPTS).toString("hex");

export async function failureDelayMs(email: string): Promise<number> {
  try {
    const db = getDb();
    const row = (await db
      .prepare("SELECT attempts, window_start FROM login_attempts WHERE email = ?")
      .get(normalizeEmail(email))) as { attempts: number; window_start: string | Date } | undefined;
    if (!row) return BASE_FAILURE_DELAY_MS;
    // node-postgres returns timestamptz as a Date; be liberal here.
    const start = row.window_start instanceof Date ? row.window_start.getTime() : Date.parse(row.window_start);
    if (Date.now() - start > LOGIN_WINDOW_MS) return BASE_FAILURE_DELAY_MS;
    return row.attempts >= LOGIN_FAILURE_LIMIT ? LOCKED_FAILURE_DELAY_MS : BASE_FAILURE_DELAY_MS;
  } catch (err) {
    console.warn("[auth] login_attempts lookup failed, using base delay:", err instanceof Error ? err.message : String(err));
    return BASE_FAILURE_DELAY_MS;
  }
}

export async function recordLoginFailure(email: string): Promise<void> {
  try {
    const db = getDb();
    await db
      .prepare(
        `INSERT INTO login_attempts (email, attempts, window_start) VALUES (?, 1, now())
         ON CONFLICT (email) DO UPDATE SET
           attempts = CASE WHEN login_attempts.window_start < now() - interval '10 minutes' THEN 1 ELSE login_attempts.attempts + 1 END,
           window_start = CASE WHEN login_attempts.window_start < now() - interval '10 minutes' THEN now() ELSE login_attempts.window_start END`
      )
      .run(normalizeEmail(email));
  } catch (err) {
    console.warn("[auth] recordLoginFailure failed:", err instanceof Error ? err.message : String(err));
  }
}

export async function clearLoginFailures(email: string): Promise<void> {
  try {
    const db = getDb();
    await db.prepare("DELETE FROM login_attempts WHERE email = ?").run(normalizeEmail(email));
  } catch (err) {
    console.warn("[auth] clearLoginFailures failed:", err instanceof Error ? err.message : String(err));
  }
}

/** Verify against the dummy hash: same cost as a real check, no user. */
export function dummyVerify(password: string): boolean {
  try {
    const attempt = scryptSync(password, DUMMY_SALT, 64, SCRYPT_OPTS);
    const expected = Buffer.from(DUMMY_HASH, "hex");
    return attempt.length === expected.length && timingSafeEqual(attempt, expected);
  } catch {
    return false;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// First-run setup gate
// ---------------------------------------------------------------------------

/** True when the presented bootstrap secret matches ACTUS_BOOTSTRAP_SECRET. */
export function isValidBootstrapSecret(presented: string | null | undefined): boolean {
  const expected = process.env[BOOTSTRAP_SECRET_ENV];
  if (!expected || !presented) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function bootstrapSecretConfigured(): boolean {
  return Boolean(process.env[BOOTSTRAP_SECRET_ENV]);
}

// ---------------------------------------------------------------------------
// JSON responses with optional Set-Cookie headers
// ---------------------------------------------------------------------------

export function authJson(body: unknown, status = 200, setCookie?: string | string[]): Response {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (setCookie) {
    const cookies = Array.isArray(setCookie) ? setCookie : [setCookie];
    for (const c of cookies) headers.append("Set-Cookie", c);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

/** The public session payload: the shape GET /api/auth/session returns. */
export async function sessionPayload(db: ActusDb, user: ActusUser): Promise<SessionUser> {
  const access = await getEntityAccess(db, user.name);
  return {
    userId: user.id,
    name: user.name,
    role: user.role,
    entities: access.entities,
    defaultEntity: access.defaultEntity,
    email: user.email,
  };
}
