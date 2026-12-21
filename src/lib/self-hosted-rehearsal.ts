// C03: independent self-hosted path.
//
// Two different proofs are easy to confuse, so every rehearsal
// carries an explicit label:
//   - "internal-rehearsal": the maintainer (or CI) ran the steps on
//     synthetic data and throwaway accounts. It proves the steps can
//     work. It does not prove a stranger can follow the docs.
//   - "stranger-self-hosted": a person with fresh GitHub, Vercel,
//     and Supabase accounts followed docs/deploy.md only, with no
//     maintainer help and no pre-existing data.
// A report that does not say which one it was must not be read as
// the stronger claim.
//
// This module is the pure core: environment labelling with secret
// redaction, wrong-target refusal, and backup comparison by counts,
// checksums, permissions, and books. Scripts (doctor, seed,
// recovery rehearsal, stranger checklist) share the same rules
// through scripts/env-loader.mjs.

import { createHash } from "node:crypto";
import { backupCounts, validateBackup, type BackupData } from "./backup";

export type RehearsalKind = "internal-rehearsal" | "stranger-self-hosted";

export const REHEARSAL_KINDS: RehearsalKind[] = [
  "internal-rehearsal",
  "stranger-self-hosted",
];

export function isRehearsalKind(value: unknown): value is RehearsalKind {
  return value === "internal-rehearsal" || value === "stranger-self-hosted";
}

/** Human label that can never be mistaken for the other proof. */
export function rehearsalKindLabel(kind: RehearsalKind): string {
  return kind === "stranger-self-hosted"
    ? "Stranger self-hosted deploy (fresh accounts, docs only)"
    : "Internal rehearsal (maintainer or CI, synthetic data; not a stranger proof)";
}

/**
 * Host and database name only, for example
 * "db.example.supabase.co:5432/postgres". Never credentials, never
 * the query string. Returns "" for an unparseable or non-Postgres
 * URL so callers refuse instead of guessing.
 */
export function databaseTargetKey(url: string | null | undefined): string {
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

export type EnvironmentLabel = {
  kind: RehearsalKind;
  kindLabel: string;
  /** Operator supplied label, scrubbed; defaults to the kind. */
  label: string;
  /** Redacted database target, host and database name only. */
  target: string;
  hosted: boolean;
};

const SECRET_SHAPE =
  /(postgres(?:ql)?):\/\/[^\s]+|\b(?:sk|pk|rk|whsec|gsk)_[A-Za-z0-9_-]{8,}\b|\bsk-[A-Za-z0-9_-]{8,}\b|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;

/** Scrub anything secret-shaped out of a free-text label. */
export function scrubLabel(text: unknown): string {
  return String(text ?? "")
    .replace(SECRET_SHAPE, "[redacted]")
    .replace(/([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|AUTH)[A-Z0-9_]*\s*[=:]\s*)\S+/g, "$1[redacted]")
    .trim()
    .slice(0, 120);
}

/**
 * Label one environment for a report. Reads names and the database
 * host only; no environment value other than the label and the
 * redacted target can reach the result.
 */
export function environmentLabel(
  env: Record<string, string | undefined>,
  opts: { kind?: string; label?: string; databaseUrl?: string } = {}
): EnvironmentLabel {
  const rawKind = opts.kind || env.ACTUS_REHEARSAL_KIND || "";
  const kind: RehearsalKind = isRehearsalKind(rawKind) ? rawKind : "internal-rehearsal";
  const label = scrubLabel(opts.label || env.ACTUS_ENV_LABEL || "") || kind;
  return {
    kind,
    kindLabel: rehearsalKindLabel(kind),
    label,
    target: databaseTargetKey(opts.databaseUrl ?? env.DATABASE_URL) || "(no database target)",
    hosted: String(env.ACTUS_HOSTED || "").trim() === "1",
  };
}

export type TargetCheck =
  | { ok: true; target: string }
  | { ok: false; target: string; reason: string };

/**
 * Wrong-target refusal. A write command may proceed only when the
 * resolved target is a real Postgres target, matches the expected
 * target when one was named, and is not the live database when a
 * separate live URL was named (rehearsals and restores). Comparison
 * is by host, port, and database name, so a different password or
 * query string cannot disguise the same database.
 */
export function checkDatabaseTarget(opts: {
  databaseUrl?: string | null;
  expectedTarget?: string | null;
  liveDatabaseUrl?: string | null;
}): TargetCheck {
  const target = databaseTargetKey(opts.databaseUrl);
  if (!target) {
    return {
      ok: false,
      target: "(unparseable database URL)",
      reason:
        "Refusing: the database target is missing or is not a Postgres URL. " +
        "Nothing was connected to and nothing was written.",
    };
  }
  const expected = String(opts.expectedTarget || "").trim().toLowerCase();
  if (expected && expected !== target) {
    return {
      ok: false,
      target,
      reason:
        `Refusing: wrong target. Expected ${expected} but the resolved database is ${target}. ` +
        "Nothing was connected to and nothing was written.",
    };
  }
  const live = databaseTargetKey(opts.liveDatabaseUrl);
  if (live && live === target) {
    return {
      ok: false,
      target,
      reason:
        `Refusing: the target ${target} is the live database. ` +
        "A rehearsal or restore never runs against the live database. Nothing was written.",
    };
  }
  return { ok: true, target };
}

/* ------------------------------------------------------------------ */
/* Backup comparison: counts, checksums, permissions, books            */
/* ------------------------------------------------------------------ */

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return "{" + entries.map(([k, v]) => JSON.stringify(k) + ":" + canonical(v)).join(",") + "}";
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Per-table and overall checksums over canonical, order-stable rows. */
export function backupChecksums(data: BackupData): {
  overall: string;
  perTable: Record<string, string>;
} {
  const perTable: Record<string, string> = {};
  for (const [table, rows] of Object.entries(data.tables).sort(([a], [b]) => a.localeCompare(b))) {
    const sorted = [...rows].map(canonical).sort();
    perTable[table] = sha256(sorted.join("\n"));
  }
  return { overall: sha256(canonical(perTable)), perTable };
}

function cellsOf(row: Record<string, unknown>): unknown[] {
  if (Array.isArray(row.cells)) return row.cells;
  if (typeof row.cells === "string") {
    try {
      const parsed = JSON.parse(row.cells) as unknown;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

export type PermissionsSummary = {
  users: number;
  entities: string[];
  locationGrants: number;
  checksum: string;
};

/** Who can see what, reduced to counts plus a checksum. No secrets:
 *  backup export already scrubs credential cells. */
export function permissionsSummary(data: BackupData): PermissionsSummary {
  const seedRows = data.tables.seed_rows ?? [];
  const users = seedRows.filter((r) => r.db_key === "users:users");
  const entities = seedRows
    .filter((r) => r.db_key === "users:entities")
    .map((r) => String(cellsOf(r)[1] ?? ""))
    .filter(Boolean)
    .sort();
  const grants = data.tables.location_access_grants ?? [];
  const material = {
    users: users.map((r) => canonical(r)).sort(),
    entities,
    grants: grants.map((r) => canonical(r)).sort(),
  };
  return {
    users: users.length,
    entities,
    locationGrants: grants.length,
    checksum: sha256(canonical(material)),
  };
}

export type BooksSummary = {
  journalDebit: number;
  journalCredit: number;
  journalBalanced: boolean;
  invoices: number;
  invoiceTotal: number;
  payments: number;
  paymentTotal: number;
};

const money = (n: number) => Math.round(n * 100) / 100;

/** The books in one backup: journal balance plus invoice/payment totals. */
export function booksSummary(data: BackupData): BooksSummary {
  let debit = 0;
  let credit = 0;
  let invoices = 0;
  let invoiceTotal = 0;
  let payments = 0;
  let paymentTotal = 0;
  for (const row of data.tables.seed_rows ?? []) {
    const cells = cellsOf(row);
    if (row.db_key === "accounting:journal-lines") {
      debit += Number(cells[4]) || 0;
      credit += Number(cells[5]) || 0;
    } else if (row.db_key === "accounting:invoices-and-payments") {
      invoices += 1;
      invoiceTotal += Number(cells[4]) || 0;
    } else if (row.db_key === "accounting:payments") {
      payments += 1;
      paymentTotal += Number(cells[3]) || 0;
    }
  }
  return {
    journalDebit: money(debit),
    journalCredit: money(credit),
    journalBalanced: Math.abs(debit - credit) < 0.005,
    invoices,
    invoiceTotal: money(invoiceTotal),
    payments,
    paymentTotal: money(paymentTotal),
  };
}

export type BackupComparison = {
  ok: boolean;
  countsMatch: boolean;
  checksumMatch: boolean;
  mismatchedTables: string[];
  permissionsMatch: boolean;
  booksMatch: boolean;
  backup: {
    counts: ReturnType<typeof backupCounts>;
    checksum: string;
    permissions: PermissionsSummary;
    books: BooksSummary;
  };
  restored: {
    counts: ReturnType<typeof backupCounts>;
    checksum: string;
    permissions: PermissionsSummary;
    books: BooksSummary;
  };
  problems: string[];
};

/**
 * Compare a backup with the export of the database it was restored
 * into (an empty target, for a rehearsal). Counts alone can hide a
 * swapped row, so checksums, permissions, and books must match too.
 */
export function compareBackupToRestored(backup: BackupData, restored: BackupData): BackupComparison {
  const problems: string[] = [];
  const bCounts = backupCounts(backup);
  const rCounts = backupCounts(restored);
  const countsMatch = canonical(bCounts) === canonical(rCounts);
  if (!countsMatch) problems.push("Restored counts differ from the backup counts.");

  const bSums = backupChecksums(backup);
  const rSums = backupChecksums(restored);
  const tables = new Set([...Object.keys(bSums.perTable), ...Object.keys(rSums.perTable)]);
  const mismatchedTables = [...tables].filter((t) => bSums.perTable[t] !== rSums.perTable[t]).sort();
  const checksumMatch = mismatchedTables.length === 0 && bSums.overall === rSums.overall;
  if (!checksumMatch) {
    problems.push("Restored checksums differ from the backup in tables: " + mismatchedTables.join(", ") + ".");
  }

  const bPerm = permissionsSummary(backup);
  const rPerm = permissionsSummary(restored);
  const permissionsMatch = canonical(bPerm) === canonical(rPerm);
  if (!permissionsMatch) {
    problems.push(
      `Restored permissions differ (users ${rPerm.users}/${bPerm.users}, ` +
        `entities ${rPerm.entities.join(",") || "none"}/${bPerm.entities.join(",") || "none"}, ` +
        `location grants ${rPerm.locationGrants}/${bPerm.locationGrants}).`
    );
  }

  const bBooks = booksSummary(backup);
  const rBooks = booksSummary(restored);
  const booksMatch = canonical(bBooks) === canonical(rBooks);
  if (!booksMatch) problems.push("Restored books differ from the backup books.");
  if (!rBooks.journalBalanced) {
    problems.push(`Restored journal lines do not balance: debits ${rBooks.journalDebit} vs credits ${rBooks.journalCredit}.`);
  }

  return {
    ok: problems.length === 0,
    countsMatch,
    checksumMatch,
    mismatchedTables,
    permissionsMatch,
    booksMatch,
    backup: { counts: bCounts, checksum: bSums.overall, permissions: bPerm, books: bBooks },
    restored: { counts: rCounts, checksum: rSums.overall, permissions: rPerm, books: rBooks },
    problems,
  };
}

/**
 * Upgrade path for a prior-version backup fixture: a backup taken
 * before newer tables existed validates with those tables read as
 * empty, and its existing rows are preserved exactly. This never
 * reseeds and never drops a row; restoreWarnings names any newer
 * data a restore onto a current install would remove.
 */
export function upgradePriorBackupFixture(data: unknown):
  | { ok: true; data: BackupData; preservedRows: number }
  | { ok: false; errors: string[] } {
  const checked = validateBackup(data);
  if (!checked.ok) return checked;
  return { ok: true, data: checked.data, preservedRows: backupCounts(checked.data).totalRows };
}

// A-plan 19 guards (Dec 20, 2026): a flat allowlisted release package
// a second operator can verify before installing. Private seed data,
// environment files, dependencies, and build output never ship.

export const RELEASE_PACKAGE_FORBIDDEN = [
  /(^|\/)seed-data-private(\/|$)/,
  /(^|\/)\.env($|\.)/,
  /(^|\/)node_modules(\/|$)/,
  /(^|\/)\.next(\/|$)/,
  /(^|\/)\.git(\/|$)/,
  /\.(pem|key|p12)$/i,
] as const;

export function verifyReleasePackage(entries: { path: string; size: number; sha256: string }[]) {
  const errors: string[] = [];
  const paths = entries.map((e) => e.path.replace(/\\/g, "/").replace(/^\.\//, ""));
  if (entries.length === 0) errors.push("package is empty");
  if (new Set(paths).size !== paths.length) errors.push("duplicate paths in package");
  for (const [i, entry] of entries.entries()) {
    const p = paths[i];
    if (!p || p.startsWith("/") || p.split("/").includes("..")) errors.push(`unsafe path: ${entry.path}`);
    if (RELEASE_PACKAGE_FORBIDDEN.some((re) => re.test(p)) && !p.endsWith(".env.example")) {
      errors.push(`forbidden path in release package: ${p}`);
    }
    if (!Number.isSafeInteger(entry.size) || entry.size < 0) errors.push(`bad size: ${p}`);
    if (!/^[0-9a-f]{64}$/i.test(entry.sha256)) errors.push(`bad checksum: ${p}`);
  }
  for (const required of ["package.json", "package-lock.json", "src/lib/version.json"]) {
    if (!paths.includes(required)) errors.push(`missing required file: ${required}`);
  }
  const digest = createHash("sha256")
    .update(entries.map((e, i) => `${paths[i]}|${e.size}|${e.sha256.toLowerCase()}`).sort().join("\n"))
    .digest("hex");
  return { ok: errors.length === 0, errors, digest, files: entries.length, privateSeedPaths: paths.filter((p) => p.includes("seed-data-private")).length };
}

/** A fresh self-hosted install starts blank; samples are opt-in and
 * no platform endpoint is required for local use. */
export function firstInstallDecision(input: {
  sampleDataOptIn: boolean; platformEndpoint?: string; ownerCreated: boolean;
}) {
  return {
    startsBlank: !input.sampleDataOptIn,
    sampleDataLoaded: input.sampleDataOptIn === true,
    platformRequired: false,
    readyForOwnerSetup: !input.ownerCreated,
    diagnostic: input.platformEndpoint
      ? "platform endpoint configured by the operator, local use does not depend on it"
      : "no platform dependency",
  };
}
