// Shared environment loading for the setup commands (audit F11).
//
// db:migrate, seed, and the doctor must all write to the database the
// deployment setup named. Before this module, only the doctor read
// .env.local, so a hosted deploy that put its DATABASE_URL in
// .env.local (docs/deploy.md step 3) migrated and seeded the local
// default database instead, silently. Now every setup command loads
// the same files the same way Next.js does: .env.local over .env,
// and the real process environment over both. An explicit
// --database-url override beats everything.
//
// The target is printed before any write, host and database name
// only, never credentials. When the setup looks like a deployment
// (ACTUS_DEPLOYMENT=1, a --deployment flag, or a hosted Supabase URL
// in the env files) but no DATABASE_URL is set anywhere, the command
// aborts before connecting instead of falling back to the local
// default: writing a deployment seed into a local database, or the
// reverse, is the failure this prevents. A plain local checkout with
// no env files keeps the local Supabase default.

import fs from "node:fs";
import path from "node:path";

export const DEFAULT_DATABASE_URL =
  "postgresql://postgres:postgres@localhost:54322/postgres";

export function parseEnvFile(text) {
  const vars = {};
  for (const line of String(text).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
    if (!match) continue;
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    vars[match[1]] = value;
  }
  return vars;
}

/**
 * Load .env then .env.local into env, without overwriting anything
 * already set in the real process environment. Returns the sorted
 * names that came from files. Values are never printed by callers.
 */
export function loadEnvFiles(root, env) {
  const fromFiles = {};
  const sources = {};
  for (const name of [".env", ".env.local"]) {
    const file = path.join(root, name);
    try {
      if (fs.existsSync(file)) {
        const parsed = parseEnvFile(fs.readFileSync(file, "utf8"));
        for (const [key, value] of Object.entries(parsed)) {
          fromFiles[key] = value;
          sources[key] = name;
        }
      }
    } catch {
      // An unreadable environment file reads as missing configuration.
      // It never stops a setup command on its own; the target check
      // below decides whether that is fatal.
    }
  }
  const loaded = [];
  for (const [name, value] of Object.entries(fromFiles)) {
    if (env[name] === undefined) {
      env[name] = value;
      loaded.push(name);
    }
  }
  return { loaded: loaded.sort(), sources, fromFiles };
}

function isPlaceholder(value) {
  const v = String(value || "").trim();
  return (
    v === "" ||
    v.startsWith("paste-") ||
    /PROJECT-REF|your[-_ ]|<[^>]+>/.test(v)
  );
}

function hostedSupabaseUrl(env) {
  for (const name of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL"]) {
    const raw = String(env[name] || "").trim();
    if (!raw || isPlaceholder(raw)) continue;
    try {
      const host = new URL(raw).hostname;
      if (host && host !== "localhost" && host !== "127.0.0.1") return true;
    } catch {
      // Not a URL. The health checks report it; it is not a target.
    }
  }
  return false;
}

/** Host and database name only. Never credentials, never the query. */
export function describeDatabaseTarget(url) {
  try {
    const u = new URL(url);
    const db = decodeURIComponent(u.pathname.replace(/^\//, "")) || "(no database)";
    return u.hostname + (u.port ? ":" + u.port : "") + "/" + db;
  } catch {
    return "(unparseable database URL)";
  }
}

/**
 * Resolve the one database a setup command may write to.
 *
 * Precedence: explicit override, then process environment, then
 * .env.local, then .env, then the local default. `env` must already
 * have loadEnvFiles applied; `sources` says which file a value came
 * from so the printed target can name it.
 *
 * Throws before any connection when a deployment target is required
 * but missing or still a placeholder, or when the chosen value is
 * not a Postgres URL.
 */
export function resolveDatabaseTarget({
  env = process.env,
  sources = {},
  override = "",
  deployment = false,
  requireExplicit = false,
} = {}) {
  const isDeployment =
    deployment ||
    requireExplicit ||
    String(env.ACTUS_DEPLOYMENT || "").trim() === "1" ||
    hostedSupabaseUrl(env);
  let url = "";
  let source = "";
  if (override && String(override).trim()) {
    url = String(override).trim();
    source = "--database-url override";
  } else if (env.DATABASE_URL !== undefined && String(env.DATABASE_URL).trim() !== "") {
    url = String(env.DATABASE_URL).trim();
    source = sources.DATABASE_URL || "process environment";
  }
  if (!url) {
    if (isDeployment) {
      throw new Error(
        "No DATABASE_URL is set, and this setup targets a deployment " +
          "(a hosted Supabase URL, ACTUS_DEPLOYMENT=1, or an explicit-target flag). " +
          "Refusing to fall back to the local default database. " +
          "Set DATABASE_URL in .env.local or pass --database-url, then run again. " +
          "Nothing was connected to and nothing was written."
      );
    }
    return {
      url: DEFAULT_DATABASE_URL,
      source: "local default",
      target: describeDatabaseTarget(DEFAULT_DATABASE_URL),
      explicit: false,
      deployment: false,
    };
  }
  if (isPlaceholder(url)) {
    throw new Error(
      "DATABASE_URL from " + source + " is still a placeholder. " +
        "Fill in the real connection string, then run again. " +
        "Nothing was connected to and nothing was written."
    );
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(
      "DATABASE_URL from " + source + " is not a valid URL. " +
        "Nothing was connected to and nothing was written."
    );
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(
      "DATABASE_URL from " + source + " is not a Postgres URL (" +
        parsed.protocol + "). Nothing was connected to and nothing was written."
    );
  }
  return {
    url,
    source,
    target: describeDatabaseTarget(url),
    explicit: true,
    deployment: isDeployment,
  };
}

/** One redacted line naming the target, printed before any write. */
export function targetLine(resolved, verb = "Target database") {
  return verb + ": " + resolved.target + " (from " + resolved.source + ").";
}

/* ------------------------------------------------------------------ */
/* C03: rehearsal labels and wrong-target refusal.                     */
/*                                                                     */
/* An internal rehearsal (maintainer or CI, synthetic data) is not a   */
/* stranger proof. Every rehearsal and doctor report names which one   */
/* it was, and a write command that was told its expected target       */
/* refuses, before connecting, when the resolved database is a         */
/* different one or is the live database. Mirrors                      */
/* src/lib/self-hosted-rehearsal.ts; keep the two in step.             */
/* ------------------------------------------------------------------ */

export const REHEARSAL_KINDS = ["internal-rehearsal", "stranger-self-hosted"];

export function rehearsalKindLabel(kind) {
  return kind === "stranger-self-hosted"
    ? "Stranger self-hosted deploy (fresh accounts, docs only)"
    : "Internal rehearsal (maintainer or CI, synthetic data; not a stranger proof)";
}

/** Host, port, and database name only. "" when not a Postgres URL. */
export function databaseTargetKey(url) {
  try {
    const u = new URL(String(url || ""));
    if (u.protocol !== "postgres:" && u.protocol !== "postgresql:") return "";
    const db = decodeURIComponent(u.pathname.replace(/^\//, ""));
    if (!u.hostname || !db) return "";
    return u.hostname.toLowerCase() + (u.port ? ":" + u.port : "") + "/" + db;
  } catch {
    return "";
  }
}

export function scrubLabel(text) {
  return String(text ?? "")
    .replace(
      /(postgres(?:ql)?):\/\/[^\s]+|\b(?:sk|pk|rk|whsec|gsk)_[A-Za-z0-9_-]{8,}\b|\bsk-[A-Za-z0-9_-]{8,}\b|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
      "[redacted]"
    )
    .replace(/([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|AUTH)[A-Z0-9_]*\s*[=:]\s*)\S+/g, "$1[redacted]")
    .trim()
    .slice(0, 120);
}

/**
 * Label one environment for a report. No environment value other
 * than the scrubbed label and the redacted target can reach the
 * result, so a secret pasted into a label cannot leak into a report.
 */
export function environmentLabel(env = {}, opts = {}) {
  const rawKind = opts.kind || env.ACTUS_REHEARSAL_KIND || "";
  const kind = REHEARSAL_KINDS.includes(rawKind) ? rawKind : "internal-rehearsal";
  const label = scrubLabel(opts.label || env.ACTUS_ENV_LABEL || "") || kind;
  return {
    kind,
    kindLabel: rehearsalKindLabel(kind),
    label,
    target: databaseTargetKey(opts.databaseUrl ?? env.DATABASE_URL) || "(no database target)",
    hosted: String(env.ACTUS_HOSTED || "").trim() === "1",
  };
}

/**
 * Wrong-target refusal, checked before any connection. Comparison
 * is by host, port, and database name, so a different password or
 * query string cannot disguise the same database.
 */
export function checkDatabaseTarget({ databaseUrl, expectedTarget, liveDatabaseUrl } = {}) {
  const target = databaseTargetKey(databaseUrl);
  if (!target) {
    return {
      ok: false,
      target: "(unparseable database URL)",
      reason:
        "Refusing: the database target is missing or is not a Postgres URL. " +
        "Nothing was connected to and nothing was written.",
    };
  }
  const expected = String(expectedTarget || "").trim().toLowerCase();
  if (expected && expected !== target) {
    return {
      ok: false,
      target,
      reason:
        "Refusing: wrong target. Expected " + expected + " but the resolved database is " +
        target + ". Nothing was connected to and nothing was written.",
    };
  }
  const live = databaseTargetKey(liveDatabaseUrl);
  if (live && live === target) {
    return {
      ok: false,
      target,
      reason:
        "Refusing: the target " + target + " is the live database. " +
        "A rehearsal or restore never runs against the live database. Nothing was written.",
    };
  }
  return { ok: true, target };
}
