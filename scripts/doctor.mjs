// Actus doctor (Dec 12, 2026).
//
// One command that checks an Actus install end to end and writes one
// plain language report file the owner can read or send for help:
//
//   npm run doctor
//
// Steps, in order: version against the latest green build on GitHub,
// pending database migrations (applied, idempotent), the same health
// checks as the /health page, a data repair preview (dry run only by
// default), anchor verification against scripts/doctor-expectations.json,
// and error collection (log tail, failed automation runs, environment
// sanity, database connection, port 3000).
//
// Guardrails:
//   - The report never contains keys, passwords, tokens, or environment
//     values. Environment variables are reported by name only, and every
//     line that reaches the report passes through redactSecrets.
//   - The doctor never reseeds and never writes to data/ or any .env
//     file. It reads .env.local and .env the way Next.js does, so the
//     checks see the same configuration the server sees, and that read
//     is the only contact it has with those files.
//   - A default run changes nothing beyond applying pending migrations.
//     The real data repair runs only with the explicit --repair flag or
//     an interactive yes at the prompt. The Actus icon launcher passes
//     --no-prompt, so an icon launch can never block on a question and
//     can never repair data on its own.
//   - A failing step is captured in the report. It never crashes the run
//     and never stops the later steps.
//   - Exit code 0 means all good. Exit code 1 means the verdict lists
//     items needing attention. Exit code 2 means the doctor itself
//     could not run (bad arguments, or the report could not be written).
//
// Usage:
//   npm run doctor
//   npm run doctor -- --repair          also apply the data repair
//   npm run doctor -- --no-prompt       never ask about the repair
//   npm run doctor -- --out <path>      write the report to <path>
//   npm run doctor -- --expectations <path>
//   npm run doctor -- --skip-migrations check only, apply nothing
//   npm run doctor -- --prelaunch       before first launch: skip only
//                                       the server listener check
//   npm run doctor -- --port <number>   server port to probe (3000)

import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import readline from "node:readline";
import { register } from "node:module";
import { fileURLToPath } from "node:url";
import {
  checkDatabaseTarget,
  environmentLabel,
  loadEnvFiles as loadSharedEnvFiles,
  parseEnvFile,
  resolveDatabaseTarget,
  targetLine,
} from "./env-loader.mjs";
import { ensureLocalWidgetSecret } from "./local-secret.mjs";

export { parseEnvFile };

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.join(scriptDir, "..");
export const GITHUB_REPO = "actuserp/actus-erp";

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

export function parseArgs(argv) {
  const opts = {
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
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--repair") opts.repair = true;
    else if (arg === "--no-prompt") opts.noPrompt = true;
    else if (arg === "--skip-migrations") opts.skipMigrations = true;
    else if (arg === "--prelaunch") opts.prelaunch = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--out") opts.out = String(argv[++i] || "");
    else if (arg === "--expectations") opts.expectations = String(argv[++i] || "");
    else if (arg === "--port") opts.port = Number(argv[++i]) || 3000;
    else if (arg === "--env-label") opts.envLabel = String(argv[++i] || "");
    else if (arg === "--expected-target") opts.expectedTarget = String(argv[++i] || "");
    else if (arg === "--rehearsal-kind") opts.rehearsalKind = String(argv[++i] || "");
    else throw new Error("Unknown argument: " + arg + ". Run npm run doctor -- --help.");
  }
  if (opts.out === "" && argv.includes("--out")) throw new Error("--out needs a file path.");
  if (opts.expectations === "" && argv.includes("--expectations")) {
    throw new Error("--expectations needs a file path.");
  }
  for (const [flag, value] of [
    ["--env-label", opts.envLabel],
    ["--expected-target", opts.expectedTarget],
    ["--rehearsal-kind", opts.rehearsalKind],
  ]) {
    if (value === "" && argv.includes(flag)) throw new Error(flag + " needs a value.");
  }
  if (
    opts.rehearsalKind &&
    !["internal-rehearsal", "stranger-self-hosted"].includes(opts.rehearsalKind)
  ) {
    throw new Error(
      "--rehearsal-kind must be internal-rehearsal or stranger-self-hosted. " +
        "An internal rehearsal is not a stranger proof, and the report says which one ran."
    );
  }
  return opts;
}

export const HELP_TEXT = [
  "Actus doctor: checks this install and writes one report file.",
  "",
  "  npm run doctor",
  "  npm run doctor -- --repair          also apply the data repair",
  "  npm run doctor -- --no-prompt       never ask about the repair",
  "  npm run doctor -- --out <path>      write the report to <path>",
  "  npm run doctor -- --expectations <path>",
  "  npm run doctor -- --skip-migrations check only, apply nothing",
  "  npm run doctor -- --prelaunch       before first launch: skip only the server listener check",
  "  npm run doctor -- --port <number>   server port to probe (3000)",
  "  npm run doctor -- --env-label <label>          name this environment in the report",
  "  npm run doctor -- --expected-target <host/db>  refuse before connecting on a wrong target",
  "  npm run doctor -- --rehearsal-kind <kind>      internal-rehearsal or stranger-self-hosted",
  "",
  "A default run applies pending migrations and changes nothing else.",
  "The report is actus-report-YYYY-MM-DD-HHmm.md in the install folder,",
  "with the repair preview beside it as JSON.",
].join("\n");

// ---------------------------------------------------------------------------
// Secret redaction. Every string that reaches the report or the console
// passes through here. Environment values are collected so an exact value
// can never survive into output, and common secret shapes are scrubbed
// even when they came from a log file the doctor did not configure.
// ---------------------------------------------------------------------------

const SENSITIVE_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|AUTH|CREDENTIAL|PRIVATE|BEARER|SESSION|COOKIE|DATABASE_URL|DSN)/i;

export function collectSecretValues(env) {
  const values = new Set();
  const commonWords = new Set([
    "missing", "present", "true", "false", "yes", "no", "none", "null",
    "undefined", "development", "production", "localhost",
  ]);
  for (const [name, raw] of Object.entries(env || {})) {
    if (raw == null) continue;
    // npm and the shell add many unrelated variables to the process
    // environment. Only a sensitive name, or a value that carries
    // credentials in a URL, counts as a secret worth scrubbing.
    // Collecting every long value redacted ordinary report words.
    if (!SENSITIVE_NAME.test(name) && !/:\/\/[^/\s:@]+:[^/\s@]+@/.test(String(raw))) {
      continue;
    }
    const value = String(raw).trim();
    if (value.length < 8) continue;
    if (commonWords.has(value.toLowerCase())) continue;
    if (/^[0-9.]+$/.test(value)) continue;
    values.add(value);
    // Also scrub the password inside a connection string on its own.
    try {
      const url = new URL(value);
      if (url.password) values.add(decodeURIComponent(url.password));
    } catch {
      // Not a URL. The whole value is already collected.
    }
  }
  return [...values].sort((a, b) => b.length - a.length);
}

export function redactSecrets(text, env) {
  let out = String(text ?? "");
  for (const value of collectSecretValues(env)) {
    if (value) out = out.split(value).join("[redacted]");
  }
  out = out
    // Connection strings and URLs with credentials.
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+:[^/\s@]+@/gi, "$1[redacted]@")
    // Authorization headers and bearer tokens.
    .replace(/(authorization\s*:\s*(?:bearer|basic)\s+)\S+/gi, "$1[redacted]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g, "Bearer [redacted]")
    // JSON Web Tokens and common API key shapes.
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/\b(?:sk|pk|rk|whsec|gsk)_[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    // NAME=value and NAME: value pairs with a sensitive environment
    // style name. Uppercase only, so plain report sentences such as
    // "Service role key: missing" stay readable.
    .replace(
      /([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|AUTH|CREDENTIAL|PRIVATE|SESSION|COOKIE)[A-Z0-9_]*\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/g,
      "$1[redacted]"
    );
  return out;
}

// ---------------------------------------------------------------------------
// Environment files. Next.js loads .env.local over .env, and the real
// process environment wins over both. The doctor mirrors that so its
// checks see the server configuration. Files are read only. Names of
// loaded variables can be reported; values never are.
// ---------------------------------------------------------------------------

/** Shared loader (audit F11): same files, same precedence as migrate and seed. */
export function loadEnvFiles(root, env) {
  return loadSharedEnvFiles(root, env).loaded;
}

// Required and optional variable names, mirroring src/lib/health.ts.
// Names only. A value is never read for display anywhere in this file.
export const REQUIRED_ENV_GROUPS = [
  { label: "Supabase URL", names: ["SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL"] },
  { label: "Supabase anon key", names: ["SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY"] },
  { label: "Service role key", names: ["SUPABASE_SERVICE_ROLE_KEY"] },
  { label: "Widget signing key", names: ["ACTUS_WIDGET_SIGNING_SECRET"] },
];
export const OPTIONAL_ENV = [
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

export function envVarIsSet(env, name) {
  const raw = env ? env[name] : undefined;
  if (!raw || !String(raw).trim()) return false;
  const value = String(raw).trim();
  if (value.startsWith("paste-")) return false;
  if (value === "generate-a-long-random-secret") return false;
  return true;
}

/**
 * Dedicated widget signing key check (audit F47). Mirrors
 * widgetSigningKeyProblem in src/lib/widgets.ts: no fallback to
 * another service key, no shared development secret, at least 32
 * characters. Names the fix; never prints the value.
 */
export function widgetSigningCheck(env) {
  const raw = String((env && env.ACTUS_WIDGET_SIGNING_SECRET) || "").trim();
  const fix =
    "Run the Doctor or start.bat once and it generates and saves one to .env.local for you, then restart Actus. " +
    "Hosted installs set ACTUS_WIDGET_SIGNING_SECRET in the deploy environment instead. See docs/widgets.md.";
  if (!raw) {
    return { ok: false, line: "Widget signing key: missing (ACTUS_WIDGET_SIGNING_SECRET). Widget packages cannot be signed or verified. " + fix };
  }
  if (raw === "actus-widget-dev-secret" || raw === "generate-a-long-random-secret" || raw.startsWith("paste-")) {
    return { ok: false, line: "Widget signing key: placeholder value (ACTUS_WIDGET_SIGNING_SECRET). " + fix };
  }
  if (raw.length < 32) {
    return { ok: false, line: `Widget signing key: too short (${raw.length} characters; use at least 32). ` + fix };
  }
  return { ok: true, line: "Widget signing key: set (ACTUS_WIDGET_SIGNING_SECRET)" };
}

export function envSanity(env) {
  const lines = [];
  const missing = [];
  for (const group of REQUIRED_ENV_GROUPS) {
    const setNames = group.names.filter((name) => envVarIsSet(env, name));
    if (setNames.length === 0) {
      missing.push(group.label + " (" + group.names.join(" or ") + ")");
      lines.push(group.label + ": missing (" + group.names.join(" or ") + ")");
    } else {
      lines.push(group.label + ": set (" + setNames.join(", ") + ")");
    }
  }
  // Widget signing key strength (audit F47): present is not
  // enough. A placeholder, the old shared development value, or a
  // short key counts as missing, with the fix named.
  const widgetKey = widgetSigningCheck(env);
  if (!widgetKey.ok && !missing.some((m) => m.includes("ACTUS_WIDGET_SIGNING_SECRET"))) {
    missing.push("Widget signing key (ACTUS_WIDGET_SIGNING_SECRET)");
  }
  lines.push(widgetKey.line);
  const optionalSet = OPTIONAL_ENV.filter((name) => envVarIsSet(env, name));
  const optionalMissing = OPTIONAL_ENV.filter((name) => !envVarIsSet(env, name));
  lines.push("Optional variables set: " + (optionalSet.join(", ") || "none"));
  lines.push("Optional variables not set: " + (optionalMissing.join(", ") || "none"));
  return { lines, missing, optionalSet, optionalMissing };
}

// ---------------------------------------------------------------------------
// Version check. Installed commit comes from src/lib/version.json, which
// the launcher writes after every install. The comparison target is the
// newest commit on GitHub main whose continuous integration check named
// "check" completed with success, the same rule the launcher installs by.
// GitHub being unreachable is reported as unknown. It never fails the run.
// ---------------------------------------------------------------------------

export function shortSha(sha) {
  return String(sha || "").trim().slice(0, 7);
}

export function compareVersions(installed, latestGreen) {
  const have = shortSha(installed);
  const want = shortSha(latestGreen);
  if (!have || have === "dev") {
    return {
      status: "attention",
      detail:
        "Installed commit is unknown (src/lib/version.json has no real commit). " +
        (want ? "Latest green build on GitHub main is " + want + "." : ""),
    };
  }
  if (!want) {
    return {
      status: "unknown",
      detail: "Installed commit is " + have + ". The latest green build could not be confirmed.",
    };
  }
  if (have === want) {
    return { status: "pass", detail: "Installed commit " + have + " is the latest green build on GitHub main." };
  }
  return {
    status: "attention",
    detail:
      "Installed commit is " + have + ". Latest green build on GitHub main is " + want +
      ". Double-click the Actus icon to install it.",
  };
}

async function githubJson(fetchImpl, url) {
  const res = await fetchImpl(url, {
    headers: { "User-Agent": "actus-doctor", Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error("GitHub answered HTTP " + res.status);
  return res.json();
}

export async function latestGreenMain(fetchImpl, repo = GITHUB_REPO) {
  const commits = await githubJson(
    fetchImpl,
    "https://api.github.com/repos/" + repo + "/commits?sha=main&per_page=10"
  );
  if (!Array.isArray(commits) || commits.length === 0) throw new Error("GitHub returned no commits");
  for (const commit of commits) {
    const sha = String(commit.sha || "");
    if (!sha) continue;
    const checks = await githubJson(
      fetchImpl,
      "https://api.github.com/repos/" + repo + "/commits/" + sha + "/check-runs"
    );
    const check = (checks.check_runs || []).find((run) => run.name === "check");
    if (check && check.status === "completed" && check.conclusion === "success") {
      return { sha, checked: commits.indexOf(commit) + 1 };
    }
  }
  return { sha: "", checked: commits.length };
}

export function readInstalledVersion(root) {
  try {
    // The Actus icon launcher writes version.json with PowerShell
    // Out-File, which prepends a UTF-8 byte order mark. Strip it or
    // JSON.parse fails and the doctor reports the commit unknown
    // while the version pill shows it correctly.
    const parsed = JSON.parse(
      fs.readFileSync(path.join(root, "src", "lib", "version.json"), "utf8").replace(/^\uFEFF/, "")
    );
    return {
      version: String(parsed.version || ""),
      commit: String(parsed.commit || ""),
      buildDate: String(parsed.buildDate || parsed.date || ""),
    };
  } catch {
    return { version: "", commit: "", buildDate: "" };
  }
}

// ---------------------------------------------------------------------------
// Migrations. Pending means a file in supabase/migrations that neither
// the app history table nor the Supabase command line history records,
// the same reconciliation scripts/db-migrate.mjs uses when it applies.
// ---------------------------------------------------------------------------

export function pendingMigrations(files, applied) {
  const appliedSet = new Set(applied || []);
  return (files || []).filter((file) => !appliedSet.has(file));
}

export function listMigrationFileNames(root) {
  const dir = path.join(root, "supabase", "migrations");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
}

// ---------------------------------------------------------------------------
// Anchor verification. Actual values are read through the app data layer
// by readAnchors below. Comparison is a pure function so fixtures can
// prove the flagging rules: structural balance is a hard check, totals
// and counts that move with time and use are attention items, and stale
// expectations are named as stale instead of compared blindly.
// ---------------------------------------------------------------------------

export function money(value) {
  const n = Number(value) || 0;
  const sign = n < 0 ? "-$" : "$";
  return sign + Math.abs(n).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function closeMoney(a, b) {
  return Math.abs((Number(a) || 0) - (Number(b) || 0)) < 0.01;
}

export function expectationsStale(expectations, now) {
  const reasons = [];
  const currentPeriod =
    now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0");
  if (expectations.period && expectations.period !== currentPeriod) {
    reasons.push(
      "expectations are for " + expectations.period + " and the current month is " + currentPeriod
    );
  }
  if (expectations.updatedAt) {
    const updated = new Date(expectations.updatedAt + "T00:00:00");
    if (!Number.isNaN(updated.getTime())) {
      const ageDays = Math.floor((now.getTime() - updated.getTime()) / 86400000);
      if (ageDays > 45) reasons.push("expectations were last updated " + ageDays + " days ago");
    }
  }
  return reasons;
}

export function compareAnchors(actual, expectations, now = new Date()) {
  const rows = [];
  const stale = expectationsStale(expectations, now);
  const periodStale = Boolean(
    expectations.period &&
      expectations.period !==
        now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0")
  );
  const add = (label, expected, actualText, status, note) => {
    rows.push({ label, expected, actual: actualText, status, note: note || "" });
  };
  const moving = (label, expected, actualValue, matches, format) => {
    add(
      label,
      format(expected),
      format(actualValue),
      matches ? "pass" : "attention",
      matches ? "" : "Differs from expectations. Counts and totals move with time and use, so a human should judge this one."
    );
  };

  const tb = actual.trialBalance || {};
  const tbExpected = expectations.trialBalance || {};
  add(
    "Trial balance balanced (structural)",
    "debits equal credits",
    "debits " + money(tb.debits) + ", credits " + money(tb.credits),
    tb.balanced ? "pass" : "fail",
    tb.balanced ? "" : "The books do not balance. This is a hard failure."
  );
  moving(
    "Trial balance total",
    tbExpected.debits,
    tb.debits,
    closeMoney(tb.debits, tbExpected.debits) && closeMoney(tb.credits, tbExpected.credits),
    money
  );

  const pl = actual.profitAndLoss || {};
  const plExpected = expectations.profitAndLoss || {};
  if (periodStale) {
    add(
      "Profit and loss, current month",
      "income " + money(plExpected.income) + ", expenses " + money(plExpected.expenses) +
        ", net " + money(plExpected.net) + " (for " + expectations.period + ")",
      "income " + money(pl.income) + ", expenses " + money(pl.expenses) + ", net " + money(pl.net),
      "attention",
      "Expectations are stale for the current month, so these numbers were not compared as a pass or a mismatch."
    );
  } else {
    moving("Profit and loss income", plExpected.income, pl.income, closeMoney(pl.income, plExpected.income), money);
    moving("Profit and loss expenses", plExpected.expenses, pl.expenses, closeMoney(pl.expenses, plExpected.expenses), money);
    moving("Profit and loss net", plExpected.net, pl.net, closeMoney(pl.net, plExpected.net), money);
  }

  const bs = actual.balanceSheet || {};
  const bsExpected = expectations.balanceSheet || {};
  add(
    "Balance sheet balanced (structural)",
    "assets equal liabilities plus equity",
    "assets " + money(bs.assets) + ", liabilities " + money(bs.liabilities) +
      ", equity " + money(bs.equity),
    bs.balanced ? "pass" : "fail",
    bs.balanced ? "" : "The balance sheet does not balance. This is a hard failure."
  );
  if (periodStale) {
    add(
      "Balance sheet total",
      money(bsExpected.assets) + " (for " + expectations.period + ")",
      money(bs.assets),
      "attention",
      "Expectations are stale for the current month, so the total was not compared as a pass or a mismatch."
    );
  } else {
    moving(
      "Balance sheet total",
      bsExpected.assets,
      bs.assets,
      closeMoney(bs.assets, bsExpected.assets) &&
        closeMoney(bs.liabilities, bsExpected.liabilities) &&
        closeMoney(bs.equity, bsExpected.equity),
      money
    );
  }

  const ap = actual.apAging || {};
  const apExpected = expectations.apAging || {};
  moving(
    "Accounts payable aging",
    apExpected,
    ap,
    Number(ap.bills) === Number(apExpected.bills) && closeMoney(ap.total, apExpected.total),
    (v) => Number(v.bills || 0) + " bills, " + money(v.total)
  );

  const pipeline = actual.pipeline || {};
  const pipelineExpected = expectations.pipeline || {};
  moving(
    "Pipeline",
    pipelineExpected,
    pipeline,
    Number(pipeline.open) === Number(pipelineExpected.open) &&
      closeMoney(pipeline.value, pipelineExpected.value) &&
      String(pipeline.winRate) === String(pipelineExpected.winRate),
    (v) => Number(v.open || 0) + " open, " + money(v.value) + ", win rate " + String(v.winRate || "")
  );

  const crm = actual.demoCrm || {};
  const crmExpected = expectations.demoCrm || {};
  for (const [key, label] of [["deals", "Demo deals"], ["contacts", "Demo contacts"], ["companies", "Demo companies"]]) {
    moving(label, crmExpected[key], crm[key], Number(crm[key]) === Number(crmExpected[key]), (v) => String(Number(v) || 0));
  }

  const feeds = actual.bankFeeds || {};
  const feedsExpected = expectations.bankFeeds || {};
  for (const [key, label] of [["demo", "Bank feed rows, Demo"], ["mbp", "Bank feed rows, Murphy Bed Plans"], ["bpic", "Bank feed rows, Business Process Improvement Consultant"]]) {
    moving(label, feedsExpected[key], feeds[key], Number(feeds[key]) === Number(feedsExpected[key]), (v) => String(Number(v) || 0));
  }
  const untaggedExpected = Number(feedsExpected.untagged ?? 0);
  add(
    "Bank feed rows with no entity",
    String(untaggedExpected),
    String(Number(feeds.untagged) || 0),
    Number(feeds.untagged) === untaggedExpected ? "pass" : "attention",
    Number(feeds.untagged) === untaggedExpected
      ? ""
      : "Untagged bank feed rows show in every entity. The data repair preview covers tagging them when one Plaid connection exists. A fresh public seed ships nine untagged sample rows, so that install expects nine here."
  );

  const status = rows.some((row) => row.status === "fail")
    ? "fail"
    : rows.some((row) => row.status === "attention")
      ? "attention"
      : "pass";
  return { rows, status, stale };
}

// ---------------------------------------------------------------------------
// Report rendering. Pure, so fixtures can prove the shape, the verdict
// line, and that redaction holds for every field.
// ---------------------------------------------------------------------------

export function reportStamp(now) {
  const pad = (n) => String(n).padStart(2, "0");
  return (
    now.getFullYear() + "-" + pad(now.getMonth() + 1) + "-" + pad(now.getDate()) +
    "-" + pad(now.getHours()) + pad(now.getMinutes())
  );
}

export function reportFileName(now) {
  return "actus-report-" + reportStamp(now) + ".md";
}

export function previewFileName(now) {
  return "actus-repair-preview-" + reportStamp(now) + ".json";
}

export function attentionItems(steps) {
  const items = [];
  for (const step of steps) {
    if (step.status === "fail" || step.status === "attention") {
      items.push(step.label + ": " + step.detail);
    }
    for (const item of step.items || []) items.push(item);
  }
  return items;
}

export function verdictFor(steps) {
  const items = attentionItems(steps);
  return { ok: items.length === 0, items };
}

export function exitCodeFor(steps) {
  return verdictFor(steps).ok ? 0 : 1;
}

const STATUS_WORD = {
  pass: "Pass",
  fail: "Fail",
  attention: "Attention",
  unknown: "Unknown",
  skipped: "Skipped",
};

export function renderReport(result) {
  const env = result.env || {};
  const clean = (text) => redactSecrets(text, env);
  const verdict = verdictFor(result.steps);
  const lines = [];
  lines.push("# Actus doctor report");
  lines.push("");
  lines.push("Generated: " + result.generatedAt);
  lines.push("Install folder: " + clean(result.root));
  if (result.environment) {
    // C03: the report names the environment and which proof this
    // run was. Label and target are scrubbed and redacted already;
    // clean() is the second line of defence.
    lines.push("Environment: " + clean(result.environment.label));
    lines.push("Rehearsal kind: " + clean(result.environment.kindLabel));
    lines.push("Database target: " + clean(result.environment.target));
  }
  if (result.installed && result.installed.commit) {
    lines.push(
      "Installed version: " + clean(result.installed.version || "unknown") +
        ", commit " + clean(result.installed.commit) +
        (result.installed.buildDate ? ", built " + clean(result.installed.buildDate) : "")
    );
  }
  lines.push("");
  if (verdict.ok) {
    lines.push("Verdict: all good.");
  } else {
    lines.push("Verdict: items needing attention:");
    for (const item of verdict.items) lines.push("* " + clean(item));
  }
  lines.push("");
  lines.push("## Steps");
  lines.push("");
  for (const step of result.steps) {
    lines.push("### " + step.label + ": " + (STATUS_WORD[step.status] || step.status));
    lines.push("");
    lines.push(clean(step.detail));
    for (const line of step.lines || []) lines.push(clean(line));
    if (step.table && step.table.length) {
      lines.push("");
      lines.push("| Check | Expected | Actual | Result |");
      lines.push("| --- | --- | --- | --- |");
      for (const row of step.table) {
        const cell = (value) => clean(value).replace(/\|/g, "/");
        lines.push(
          "| " + cell(row.label) + " | " + cell(row.expected) + " | " + cell(row.actual) +
            " | " + (STATUS_WORD[row.status] || row.status) + " |"
        );
        if (row.note) lines.push("| Note | " + cell(row.note) + " |  |  |");
      }
    }
    if (step.codeBlock) {
      lines.push("");
      lines.push("```text");
      lines.push(clean(step.codeBlock));
      lines.push("```");
    }
    lines.push("");
  }
  lines.push("## What the doctor changed");
  lines.push("");
  lines.push(clean(result.changedSummary));
  lines.push("");
  lines.push("## Sending this report for help");
  lines.push("");
  lines.push(
    "Send this file, plus the repair preview JSON file named in the data repair step, " +
      "to Muse in the main chat. The report contains no keys, passwords, tokens, or " +
      "environment values. Environment variables are listed by name only."
  );
  lines.push("");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Error collection helpers.
// ---------------------------------------------------------------------------

export function tailLines(text, count = 40) {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines.slice(-count);
}

export function extractErrorLines(lines) {
  return (lines || []).filter((line) =>
    /\b(error|failed|failure|exception|unhandled|econnrefused|enotfound|etimedout)\b/i.test(line) ||
    /\s5\d\d\s/.test(line) ||
    /HTTP 5\d\d/.test(line)
  );
}

export function findLogFile(root, env) {
  const candidates = [];
  if (env && env.ACTUS_LOG_FILE) candidates.push(env.ACTUS_LOG_FILE);
  candidates.push(
    path.join(root, "actus-server.log"),
    path.join(root, "server.log"),
    path.join(root, "logs", "actus.log"),
    path.join(root, "logs", "server.log")
  );
  const tempDir = (env && (env.TEMP || env.TMP)) || "";
  if (tempDir) candidates.push(path.join(tempDir, "actus-launcher.log"));
  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // Keep looking. A missing log file is a finding, not a crash.
    }
  }
  return "";
}

export function probePort(port, host = "127.0.0.1", timeoutMs = 2000) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (listening) => {
      socket.destroy();
      resolve(listening);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

// The real repair decision, kept pure so fixtures can prove every path.
// A real repair needs the explicit flag, or an interactive yes answer.
// Anything else, including a changed preview on its own, stays a preview.
export function decideRepair({ flag, interactive, answer, previewChanged }) {
  if (!previewChanged) return { apply: false, reason: "nothing to repair" };
  if (flag) return { apply: true, reason: "explicit --repair flag" };
  if (interactive && /^(y|yes)$/i.test(String(answer || "").trim())) {
    return { apply: true, reason: "interactive yes at the prompt" };
  }
  return { apply: false, reason: "preview only" };
}

// ---------------------------------------------------------------------------
// Real step implementations. The app modules are TypeScript with
// extensionless relative imports, the same shape scripts/seed.mjs loads,
// so the doctor registers the same resolve hook and imports the app's
// own health, data repair, accounting, and journal repair code. Reading
// anchors through the app data layer keeps the doctor honest: it reports
// the numbers the app itself computes.
// ---------------------------------------------------------------------------

let appModulesPromise = null;
function loadAppModules() {
  if (!appModulesPromise) {
    const hook = `import path from "node:path";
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
    register(`data:text/javascript,${encodeURIComponent(hook)}`);
    appModulesPromise = (async () => {
      const [db, health, dataRepair, accounting, journalRepair, migrate] = await Promise.all([
        import("../src/lib/db.ts"),
        import("../src/lib/health.ts"),
        import("../src/lib/data-repair.ts"),
        import("../src/lib/accounting.ts"),
        import("../src/lib/journal-repair.ts"),
        import("./db-migrate.mjs"),
      ]);
      return { db, health, dataRepair, accounting, journalRepair, migrate };
    })();
  }
  return appModulesPromise;
}

function errorDetail(err) {
  if (!err) return "unknown error";
  if (err instanceof AggregateError) {
    const parts = (err.errors || []).map((e) => (e && e.message) || String(e)).filter(Boolean);
    return (err.code ? err.code + ": " : "") + (parts.join("; ") || "connection failed");
  }
  return (err.code ? err.code + ": " : "") + (err.message || String(err));
}

async function seedRows(db, key) {
  const rows = await db
    .prepare("SELECT cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC")
    .all(key);
  return rows.map((row) => {
    try {
      return JSON.parse(row.cells);
    } catch {
      return [];
    }
  });
}

export function resolveDemoTag(entityRows, expectations) {
  for (const row of entityRows || []) {
    const tag = String(row[1] || "");
    const legalName = String(row[2] || "");
    const status = String(row[8] || "");
    if (tag && (legalName === "Demo Company" || status === "Demo")) return tag;
  }
  const tags = (entityRows || []).map((row) => String(row[1] || "")).filter(Boolean);
  if (tags.includes("Entity 1")) return "Entity 1";
  if (expectations && expectations.entityTags && tags.includes(expectations.entityTags.demo)) {
    return expectations.entityTags.demo;
  }
  return tags[0] || "Entity 1";
}

export async function readAnchors(db, modules, expectations, now = new Date()) {
  const { accounting, journalRepair, dataRepair } = modules;
  const entityRows = await seedRows(db, "users:entities");
  const demoTag = resolveDemoTag(entityRows, expectations);
  const period =
    now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0");

  const coa = await seedRows(db, "accounting:chart-of-accounts");
  const entries = await seedRows(db, "accounting:journal-entries");
  const journalLines = await seedRows(db, "accounting:journal-lines");
  const sources = journalRepair.collectEntrySources({
    invoices: await seedRows(db, "accounting:invoices-and-payments"),
    payments: await seedRows(db, "accounting:payments"),
    expenses: await seedRows(db, "accounting:expenses-and-receipts"),
    billPayments: await seedRows(db, "accounting:bill-payments"),
    bankTransactions: await seedRows(db, "accounting:bank-transactions"),
    payRuns: await seedRows(db, "hr:payroll"),
  });
  const entities = entityRows.map((row) => ({
    id: String(row[0] || ""),
    tag: String(row[1] || ""),
    legalName: String(row[2] || ""),
    status: String(row[8] || ""),
  }));
  const repaired = journalRepair.repairBooks(entries, journalLines, sources, coa, {
    entities,
    activeEntity: demoTag,
  });
  const entriesById = new Map(repaired.entries.map((entry) => [entry[0], entry]));
  const tb = accounting.trialBalance(repaired.coa, repaired.lines, entriesById, demoTag);
  const pl = accounting.profitAndLoss(repaired.coa, repaired.lines, entriesById, period, demoTag);
  const bs = accounting.balanceSheet(repaired.coa, repaired.lines, entriesById, period, demoTag);

  const bills = await seedRows(db, "accounting:vendor-bills");
  const billPayments = await seedRows(db, "accounting:bill-payments");
  const entryEntity = new Map(repaired.entries.map((entry) => [entry[0], accounting.entityOfEntry(entry)]));
  const ap = accounting.apAging(
    bills.map((row) => ({
      id: String(row[0] || ""),
      vendor: String(row[2] || ""),
      dueDate: String(row[4] || ""),
      amount: Number(row[5]) || 0,
      amountOwed: Number(row[7]) || 0,
      entity: String(row[14] || "") || entryEntity.get(String(row[13] || "")) || demoTag,
    })),
    billPayments.map((row) => ({
      billId: String(row[2] || "").split(":").pop(),
      amount: Number(row[3]) || 0,
    })),
    now.toISOString().slice(0, 10),
    demoTag
  );

  const crmRows = await db.prepare("SELECT db, data FROM crm_records").all();
  const demoCrm = { deals: 0, contacts: 0, companies: 0 };
  const demoDeals = [];
  for (const row of crmRows) {
    let record = {};
    try {
      record = JSON.parse(row.data);
    } catch {
      continue;
    }
    if (String(record.entity || "") !== demoTag) continue;
    if (row.db === "deals") {
      demoCrm.deals += 1;
      demoDeals.push(record);
    } else if (row.db === "contacts") demoCrm.contacts += 1;
    else if (row.db === "companies") demoCrm.companies += 1;
  }
  const pipeline = dataRepair.pipelineStats(demoDeals);

  const bankFeeds = { demo: 0, mbp: 0, bpic: 0, untagged: 0, byEntity: {} };
  const tagFor = (key) => {
    if (key === "demo") return demoTag;
    return expectations && expectations.entityTags ? expectations.entityTags[key] : "";
  };
  try {
    const feedRows = await db
      .prepare("SELECT entity, COUNT(*) AS c FROM bank_feed_txns GROUP BY entity")
      .all();
    for (const row of feedRows) {
      const tag = row.entity == null ? "" : String(row.entity);
      const count = Number(row.c) || 0;
      bankFeeds.byEntity[tag || "(no entity)"] = count;
      if (!tag) bankFeeds.untagged += count;
      for (const key of ["demo", "mbp", "bpic"]) {
        if (tag && tag === tagFor(key)) bankFeeds[key] += count;
      }
    }
  } catch {
    // The entity column arrives with migration 0012. Before it, every
    // row is untagged by definition.
    const total = await db.prepare("SELECT COUNT(*) AS c FROM bank_feed_txns").get();
    bankFeeds.untagged = Number(total && total.c) || 0;
    bankFeeds.byEntity["(no entity column yet)"] = bankFeeds.untagged;
  }

  return {
    demoTag,
    period,
    trialBalance: { debits: tb.debits, credits: tb.credits, balanced: tb.balanced },
    profitAndLoss: { income: pl.incomeTotal, expenses: pl.expenseTotal, net: pl.net },
    balanceSheet: {
      assets: bs.assetTotal,
      liabilities: bs.liabilityTotal,
      equity: bs.equityTotal,
      balanced: bs.balanced,
    },
    apAging: { bills: ap.billCount, total: ap.grand },
    pipeline: { open: pipeline.open, value: pipeline.value, winRate: pipeline.winRate },
    demoCrm,
    bankFeeds,
  };
}

// ---------------------------------------------------------------------------
// Orchestration. Each step returns { id, label, status, detail, lines,
// items, table, codeBlock }. A step that throws becomes a failed step
// with the error as its detail, and the run continues. Tests inject step
// functions and repair functions through deps; production uses the real
// implementations below.
// ---------------------------------------------------------------------------

async function runStep(id, label, fn, env) {
  try {
    const step = await fn();
    return { id, label, lines: [], items: [], ...step };
  } catch (err) {
    return {
      id,
      label,
      status: "fail",
      detail: "This step could not complete: " + redactSecrets(errorDetail(err), env),
      lines: [],
      items: [],
    };
  }
}

export async function runDoctor(opts = {}, deps = {}) {
  const root = deps.root || DEFAULT_ROOT;
  const env = deps.env || process.env;
  const now = deps.now || new Date();
  const fetchImpl = deps.fetchImpl || fetch;
  const log = deps.log || ((line) => console.log(redactSecrets(line, env)));
  const installed = deps.installed || readInstalledVersion(root);
  let expectations = deps.expectations || null;
  let expectationsError = null;
  if (!expectations) {
    try {
      expectations = JSON.parse(
        fs.readFileSync(
          opts.expectations
            ? path.resolve(opts.expectations)
            : path.join(root, "scripts", "doctor-expectations.json"),
          "utf8"
        )
      );
    } catch (err) {
      // A missing or broken expectations file fails the anchor step in
      // the report. It never stops the other steps.
      expectationsError = err;
      expectations = {};
    }
  }
  const reportPath = opts.out
    ? path.resolve(opts.out)
    : path.join(root, reportFileName(now));
  const previewPath = path.join(path.dirname(reportPath), previewFileName(now));

  let modules = deps.modules || null;
  const getModules = async () => {
    if (!modules) modules = await loadAppModules();
    return modules;
  };
  let dbHandle = deps.db || null;
  const getDbHandle = async () => {
    if (!dbHandle) dbHandle = (await getModules()).db.getDb();
    return dbHandle;
  };

  const steps = [];
  const changed = [];
  let preview = null;

  // C03: label the environment and, when an expected target was
  // named, refuse every database step before connecting if the
  // resolved database is a different one. A stranger run against a
  // hosted install is also refused: hosted is not self-hosted.
  let resolvedTargetUrl = env.DATABASE_URL || "";
  let targetResolveError = "";
  try {
    resolvedTargetUrl = resolveDatabaseTarget({ env }).url;
  } catch (err) {
    targetResolveError = errorDetail(err);
  }
  const environment = environmentLabel(env, {
    kind: opts.rehearsalKind,
    label: opts.envLabel,
    databaseUrl: resolvedTargetUrl,
  });
  let targetRefusal = "";
  if (opts.expectedTarget) {
    if (targetResolveError) {
      targetRefusal = "Refusing: " + targetResolveError;
    } else {
      const check = checkDatabaseTarget({
        databaseUrl: resolvedTargetUrl,
        expectedTarget: opts.expectedTarget,
      });
      if (!check.ok) targetRefusal = check.reason;
    }
  }
  if (!targetRefusal && environment.kind === "stranger-self-hosted" && environment.hosted) {
    targetRefusal =
      "Refusing: this install is labelled hosted (ACTUS_HOSTED=1), so it cannot count " +
      "as a stranger self-hosted deploy. Nothing was connected to and nothing was written.";
  }
  const refuseStep = (what) => ({
    status: "fail",
    detail: targetRefusal + " " + what + " did not run.",
    items: [targetRefusal],
  });

  // a. Version check.
  steps.push(
    await runStep("version", "Version", async () => {
      if (deps.versionStep) return deps.versionStep();
      let latest = "";
      let note = "";
      try {
        const green = await latestGreenMain(fetchImpl);
        latest = green.sha;
        if (!latest) {
          note =
            "No green build was found among the last " + green.checked +
            " commits on GitHub main, so the installed version could not be compared.";
        }
      } catch (err) {
        return {
          status: "unknown",
          detail:
            "Installed commit is " + (shortSha(installed.commit) || "unknown") +
            ". GitHub could not be reached (" + errorDetail(err) +
            "), so whether a newer green build exists is unknown. This does not fail the run.",
        };
      }
      const compared = compareVersions(installed.commit, latest);
      return { status: compared.status, detail: compared.detail + (note ? " " + note : "") };
    }, env)
  );

  // b. Migrations.
  steps.push(
    await runStep("migrations", "Database migrations", async () => {
      if (targetRefusal) return refuseStep("Migrations");
      if (deps.migrationsStep) return deps.migrationsStep();
      const files = listMigrationFileNames(root);
      if (opts.skipMigrations) {
        return {
          status: "skipped",
          detail:
            "Migrations were skipped because the skip flag was passed. " +
            files.length + " migration files are present. Nothing was applied.",
        };
      }
      // Audit F11: resolve the explicit target through the shared
      // loader before connecting. A deployment setup with no
      // DATABASE_URL fails this step here instead of migrating the
      // local default, and the report names the redacted host and
      // database that were written to.
      const target = resolveDatabaseTarget({ env });
      const mods = await getModules();
      const db = await getDbHandle();
      const readApplied = async () => {
        const applied = new Set();
        try {
          const rows = await db.prepare("SELECT filename FROM schema_migrations").all();
          for (const row of rows) applied.add(String(row.filename));
        } catch {
          // No history table yet. Everything counts as pending, and
          // the migration runner creates the table.
        }
        try {
          const rows = await db
            .prepare("SELECT version FROM supabase_migrations.schema_migrations")
            .all();
          for (const row of rows) {
            const matches = files.filter((name) => name.startsWith(String(row.version) + "_"));
            if (matches.length === 1) applied.add(matches[0]);
          }
        } catch {
          // No Supabase command line history on a plain Postgres install.
        }
        return applied;
      };
      const before = await readApplied();
      const pending = pendingMigrations(files, [...before]);
      const appliedNow = await mods.migrate.runMigrations();
      if (appliedNow.length) changed.push("applied migrations: " + appliedNow.join(", "));
      // Audit F44: report the actual applied count read back from
      // both history tables, never an assumed total. Anything still
      // pending after the run is a failure naming the files.
      const after = await readApplied();
      const appliedCount = files.filter((name) => after.has(name)).length;
      const stillPending = pendingMigrations(files, [...after]);
      const targetText = " " + targetLine(target);
      if (stillPending.length) {
        return {
          status: "fail",
          detail:
            appliedCount + " of " + files.length + " migrations are applied. Still pending: " +
            stillPending.join(", ") + "." + targetText,
          items: ["Migrations: " + stillPending.length + " still pending: " + stillPending.join(", ") + "."],
        };
      }
      return {
        status: "pass",
        detail: (appliedNow.length
          ? "Applied " + appliedNow.length + " pending migration" +
            (appliedNow.length === 1 ? "" : "s") + ": " + appliedNow.join(", ") +
            ". " + appliedCount + " of " + files.length + " migrations are now applied."
          : "No migrations were pending. " + appliedCount + " of " + files.length +
            " migrations were already applied" +
            (pending.length ? " once both history tables were counted" : "") + ".") + targetText,
      };
    }, env)
  );

  // c. Health checks, the same six checks as the /health page, run
  // directly so no sign-in is needed. The server probe only reports
  // whether the app is answering; the checks run either way.
  steps.push(
    await runStep("health", "Health checks", async () => {
      if (targetRefusal) return refuseStep("Health checks");
      if (deps.healthStep) return deps.healthStep();
      const port = opts.port || 3000;
      // Audit F44: before first launch there is no server yet, and
      // that alone used to fail the run. --prelaunch skips only the
      // listener check; every other check, anchors included, still
      // runs and still fails the run. After launch, a stopped server
      // is a failure and a running one passes.
      const probe = deps.probePort || probePort;
      const listening = opts.prelaunch ? null : await probe(port);
      let serverLine;
      if (opts.prelaunch) {
        serverLine =
          "Prelaunch mode: the server listener check on port " + port +
          " was skipped, because the app has not launched yet. Every other check still ran.";
      } else if (listening) {
        try {
          const res = await fetchImpl("http://127.0.0.1:" + port + "/", {
            signal: AbortSignal.timeout(3000),
          });
          serverLine = "The server is answering on port " + port + " (HTTP " + res.status + ").";
        } catch {
          serverLine =
            "Something is listening on port " + port +
            " but it did not answer an HTTP request. The checks below ran directly against the database.";
        }
      } else {
        serverLine =
          "The server is not answering on port " + port +
          ". The checks below ran directly against the database, the same checks the health page runs.";
      }
      const mods = await getModules();
      const report = await mods.health.runHealthChecks({ env });
      const lines = [serverLine];
      for (const check of report.checks) {
        lines.push(
          "* " + check.label + ": " + (check.status === "pass" ? "Pass" : "Fail") +
            ". " + check.detail
        );
      }
      const failed = report.checks.filter((check) => check.status !== "pass");
      const serverDown = !opts.prelaunch && !listening;
      const items = [];
      if (failed.length) {
        items.push(
          "Health: " + failed.length + " of " + report.checks.length +
            " checks failed: " + failed.map((check) => check.label).join(", ") + "."
        );
      }
      if (serverDown) items.push("Server: the app is not answering on port " + port + ".");
      return {
        status: failed.length || serverDown ? "fail" : "pass",
        detail: failed.length
          ? failed.length + " of " + report.checks.length + " health checks failed: " +
            failed.map((check) => check.label).join(", ") + "."
          : serverDown
            ? "All " + report.checks.length +
              " health checks passed, and the server is not answering on port " + port + "."
            : "All " + report.checks.length + " health checks passed." +
              (opts.prelaunch ? " The server listener check was skipped in prelaunch mode." : ""),
        lines,
        items,
      };
    }, env)
  );

  // d. Data repair preview. Dry run first, always. The real repair needs
  // the flag or an interactive yes, decided by decideRepair.
  steps.push(
    await runStep("repair", "Data repair preview", async () => {
      // Preview is a dry run by default; on a wrong target even the
      // preview does not run, so nothing can be overwritten there.
      if (targetRefusal) return refuseStep("The data repair preview");
      const mods = deps.repairPreview ? null : await getModules();
      const db = deps.repairPreview ? null : await getDbHandle();
      const today =
        now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0") +
        "-" + String(now.getDate()).padStart(2, "0");
      const previewFn =
        deps.repairPreview ||
        (() => mods.dataRepair.applyDataRepair(db, { actor: "Actus doctor", dryRun: true, today }));
      const realFn =
        deps.repairReal ||
        (() => mods.dataRepair.applyDataRepair(db, { actor: "Actus doctor", dryRun: false, today }));
      preview = await previewFn();

      const interactive = Boolean(deps.interactive ?? (process.stdin.isTTY && !opts.noPrompt));
      let answer = deps.promptAnswer;
      if (preview.changed && !opts.repair && interactive && answer === undefined) {
        answer = deps.prompt
          ? await deps.prompt(preview)
          : await askYesNo(
              "The repair preview found changes: " + preview.summary +
                "\nApply the real repair now? Type yes to apply, anything else to skip: "
            );
      }
      const decision = decideRepair({
        flag: Boolean(opts.repair),
        interactive,
        answer,
        previewChanged: Boolean(preview.changed),
      });
      if (decision.apply) {
        const applied = await realFn();
        changed.push("applied the data repair (" + decision.reason + "): " + applied.summary);
        return {
          status: "pass",
          detail:
            "Preview found changes and the real repair was applied (" + decision.reason + "). " +
            applied.summary + " The preview JSON is saved beside this report.",
          lines: ["Preview summary: " + preview.summary],
        };
      }
      if (preview.changed) {
        return {
          status: "attention",
          detail:
            "The preview found changes and nothing was applied. " + preview.summary +
            " To apply them, run npm run doctor -- --repair. " +
            "The preview JSON is saved beside this report as " + path.basename(previewPath) + ".",
        };
      }
      return {
        status: "pass",
        detail: "Nothing to repair. " + preview.summary +
          " The preview JSON is saved beside this report as " + path.basename(previewPath) + ".",
      };
    }, env)
  );

  // e. Anchor verification.
  steps.push(
    await runStep("anchors", "Anchor verification", async () => {
      if (targetRefusal) return refuseStep("Anchor verification");
      if (expectationsError) {
        throw new Error(
          "The expectations file could not be read: " + errorDetail(expectationsError)
        );
      }
      let actual;
      if (deps.anchors) {
        actual = deps.anchors;
      } else {
        const mods = await getModules();
        const db = await getDbHandle();
        actual = await readAnchors(db, mods, expectations, now);
      }
      const compared = compareAnchors(actual, expectations, now);
      const lines = [];
      if (actual.demoTag) {
        lines.push(
          "Books and counts were read for the Demo entity (" + actual.demoTag +
            "), current month " + (actual.period || "") + "."
        );
      }
      if (actual.bankFeeds && actual.bankFeeds.byEntity) {
        const parts = Object.entries(actual.bankFeeds.byEntity).map(
          ([tag, count]) => tag + ": " + count
        );
        lines.push("Bank feed rows by entity: " + (parts.join(", ") || "none") + ".");
      }
      if (compared.stale.length) {
        lines.push(
          "Expectations note: " + compared.stale.join("; ") +
            ". Update scripts/doctor-expectations.json in the delivery process when anchors move on purpose."
        );
      }
      const flagged = compared.rows.filter((row) => row.status !== "pass");
      return {
        status: compared.status,
        detail:
          compared.status === "pass"
            ? "Every anchor matches expectations, and both structural balances hold."
            : flagged.length + " anchor" + (flagged.length === 1 ? "" : "s") +
              " flagged in the table below. Structural balance failures are hard failures. " +
              "Total and count mismatches are attention items, because those numbers move with time and use.",
        lines,
        table: compared.rows,
      };
    }, env)
  );

  // f. Error collection.
  steps.push(
    await runStep("errors", "Error collection", async () => {
      if (targetRefusal) return refuseStep("Error collection");
      if (deps.errorsStep) return deps.errorsStep();
      const lines = [];
      const items = [];
      const sanity = envSanity(env);
      lines.push("Environment variables, names only:");
      for (const line of sanity.lines) lines.push("* " + line);
      if (sanity.missing.length) {
        items.push("Environment: required variables missing: " + sanity.missing.join(", ") + ".");
      }

      let dbLine = "Database connection: not checked.";
      try {
        const db = await getDbHandle();
        const started = Date.now();
        await db.prepare("SELECT 1 AS ok").get();
        dbLine = "Database connection: Postgres answered in " + (Date.now() - started) + " milliseconds.";
      } catch (err) {
        dbLine = "Database connection: failed. " + errorDetail(err);
        items.push("Database: the connection failed during error collection.");
      }
      lines.push(dbLine);

      const port = opts.port || 3000;
      if (opts.prelaunch) {
        lines.push("Port " + port + ": not probed in prelaunch mode.");
      } else {
        const listening = await (deps.probePort || probePort)(port);
        lines.push(
          "Port " + port + ": " + (listening ? "listening." : "nothing is listening.")
        );
      }

      const logFile = findLogFile(root, env);
      let codeBlock = "";
      if (logFile) {
        const tail = tailLines(fs.readFileSync(logFile, "utf8"), 40);
        const errorLines = extractErrorLines(tail);
        lines.push(
          "Server log: " + logFile + ". Last " + tail.length + " lines are below. " +
            errorLines.length + " of them look like errors."
        );
        codeBlock = tail.join("\n");
        const serverErrors = errorLines.filter((line) => /\s5\d\d\s|HTTP 5\d\d/.test(line));
        if (serverErrors.length) {
          items.push(
            "Server log: " + serverErrors.length +
              " recent lines show a server error response. See the log tail in the report."
          );
        }
      } else {
        lines.push(
          "Server log: no log file was found in the install folder, so there is no log tail to include. " +
            "Set ACTUS_LOG_FILE to point the doctor at one."
        );
      }

      let failedRuns = [];
      try {
        const db = await getDbHandle();
        failedRuns = await db
          .prepare(
            "SELECT rule_name, status, detail, created_at FROM automation_runs " +
              "WHERE status IN ('failed', 'error') ORDER BY created_at DESC LIMIT 10"
          )
          .all();
      } catch {
        failedRuns = [];
      }
      if (failedRuns.length) {
        lines.push("Recent failed automation runs:");
        for (const run of failedRuns) {
          lines.push(
            "* " + run.created_at + " " + run.rule_name + " (" + run.status + ")" +
              (run.detail ? ": " + run.detail : "")
          );
        }
        items.push("Automation: " + failedRuns.length + " recent failed runs are listed in the report.");
      } else {
        lines.push(
          "Failed requests: Actus does not record failed HTTP requests, and no failed automation runs are recorded."
        );
      }

      return {
        status: items.length ? "attention" : "pass",
        detail: items.length
          ? "Error collection found items listed below."
          : "No recent errors were found. Environment, database, port, log, and automation details are below.",
        lines,
        items,
        codeBlock,
      };
    }, env)
  );

  for (const step of steps) {
    log(
      (STATUS_WORD[step.status] || step.status).toUpperCase() + "  " +
        step.label + ": " + step.detail
    );
  }

  // g. One report file, with the repair preview JSON beside it.
  const changedSummary = changed.length
    ? "The doctor changed the following: " + changed.join("; ") +
      ". Nothing else was changed. The doctor never reseeds and never writes to data/ or any .env file."
    : "The doctor changed nothing beyond any migrations listed above. " +
      "The data repair ran as a preview only. The doctor never reseeds and never writes to data/ or any .env file.";
  const result = {
    root,
    env,
    environment,
    installed,
    generatedAt: now.toISOString(),
    steps,
    changedSummary,
  };
  const reportText = renderReport(result);
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  if (preview !== null) {
    fs.writeFileSync(
      previewPath,
      redactSecrets(JSON.stringify(preview, null, 2), env) + "\n",
      "utf8"
    );
  }
  fs.writeFileSync(reportPath, reportText, "utf8");

  const verdict = verdictFor(steps);
  log(
    verdict.ok
      ? "Verdict: all good."
      : "Verdict: items needing attention: " + verdict.items.join(" ")
  );
  log("Report written to " + reportPath);
  if (preview !== null) log("Repair preview written to " + previewPath);

  if (!deps.db && modules && modules.db && modules.db.closeDb) {
    await modules.db.closeDb().catch(() => {});
  }
  return {
    steps,
    environment,
    verdict,
    exitCode: verdict.ok ? 0 : 1,
    reportPath,
    previewPath: preview !== null ? previewPath : "",
    reportText,
  };
}

function askYesNo(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(errorDetail(err));
    process.exit(2);
  }
  if (opts.help) {
    console.log(HELP_TEXT);
    return;
  }
  const root = DEFAULT_ROOT;
  // The app modules read seed-data/ and supabase/migrations relative to
  // the working directory, the same convention the server and the seed
  // script use. Run from the install folder wherever npm was invoked.
  process.chdir(root);
  loadEnvFiles(root, process.env);
  // Local installs generate and persist the widget signing key
  // once instead of failing health; the value is never printed.
  try {
    const secret = ensureLocalWidgetSecret(root, process.env);
    if (secret.status === "generated") {
      console.log("Widget signing key: generated and saved to .env.local (value not shown). Restart Actus to use it.");
    }
  } catch { /* env sanity below names the fix */ }
  try {
    const result = await runDoctor(opts, { root });
    process.exit(result.exitCode);
  } catch (err) {
    console.error(
      "Actus doctor could not finish: " + redactSecrets(errorDetail(err), process.env)
    );
    process.exit(2);
  }
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}
