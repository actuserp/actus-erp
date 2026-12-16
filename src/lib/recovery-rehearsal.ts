// Backup recovery rehearsal (Batch A P0, Dec 14, 2026).
//
// A backup that has never been restored is a hope, not a recovery
// plan. The rehearsal restores a backup into a blank project (never
// the live database), then verifies: table counts, journal totals
// balance, attachment links resolve to files copied into the blank
// project's storage, identities that must be recreated in Supabase
// Auth, and keys that must be re-entered because backups deliberately
// never carry them. Recovery time is recorded on the rehearsal row.

import type { ActusDb } from "./db";
import { backupCounts, currentCounts, exportBackup, type BackupData } from "./backup";
import {
  compareBackupToRestored,
  environmentLabel,
  type BackupComparison,
  type EnvironmentLabel,
} from "./self-hosted-rehearsal";

export type RehearsalReport = {
  /** C03: which proof this was. Internal is not a stranger proof. */
  environment: EnvironmentLabel;
  /** Counts, checksums, permissions, and books, backup vs restored. */
  comparison: BackupComparison | null;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  status: "passed" | "failed";
  countsMatch: boolean;
  backupCounts: ReturnType<typeof backupCounts>;
  restoredCounts: ReturnType<typeof backupCounts> | null;
  journalDebit: number;
  journalCredit: number;
  journalBalanced: boolean;
  attachmentLinks: string[];
  missingAttachments: string[];
  identities: string[];
  keysToReenter: string[];
  problems: string[];
};

function cellsOf(row: Record<string, unknown>): unknown[] {
  const cells = row.cells;
  if (Array.isArray(cells)) return cells;
  if (typeof cells === "string") {
    try {
      const parsed = JSON.parse(cells) as unknown;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/** Attachment file names referenced anywhere in the backup. */
export function attachmentLinksInBackup(data: BackupData): string[] {
  const names = new Set<string>();
  const scan = (value: unknown) => {
    if (typeof value === "string") {
      for (const m of value.matchAll(/\/api\/uploads\/([A-Za-z0-9._-]+)/g)) names.add(m[1]);
    } else if (Array.isArray(value)) {
      value.forEach(scan);
    } else if (value && typeof value === "object") {
      Object.values(value as Record<string, unknown>).forEach(scan);
    }
  };
  scan(data.tables);
  return [...names].sort();
}

/** User identities in the backup; Supabase Auth accounts are recreated, not restored. */
export function identitiesInBackup(data: BackupData): string[] {
  const rows = (data.tables.seed_rows || []).filter((r) => r.db_key === "users:users");
  const dbs = (data.tables.seed_dbs || []).find((r) => r.key === "users:users");
  const cols = dbs && Array.isArray(dbs.cols) ? (dbs.cols as [string, string?][]) : [];
  const emailIdx = cols.findIndex((c) => c[0] === "Email");
  return rows
    .map((r) => {
      const cells = cellsOf(r);
      const email = emailIdx >= 0 ? String(cells[emailIdx + 1] ?? "") : "";
      return email || String(cells[1] ?? "");
    })
    .filter(Boolean)
    .sort();
}

export function journalTotalsInBackup(data: BackupData): { debit: number; credit: number } {
  let debit = 0;
  let credit = 0;
  for (const row of data.tables.seed_rows || []) {
    if (row.db_key !== "accounting:journal-lines") continue;
    const cells = cellsOf(row);
    debit += Number(cells[4]) || 0;
    credit += Number(cells[5]) || 0;
  }
  return { debit: Math.round(debit * 100) / 100, credit: Math.round(credit * 100) / 100 };
}

export const KEYS_TO_REENTER = [
  "AI provider API keys (backups never carry them)",
  "Supabase Auth passwords: invite each identity or reset passwords in the blank project",
  "Plaid, SimpleFIN, social, and Stripe connection secrets for the blank project",
  "ACTUS_BOOTSTRAP_SECRET and encryption keys for the blank project environment",
  "ACTUS_WIDGET_SIGNING_SECRET: set the same dedicated widget signing key, or widget packages in the backup will not verify",
];

/**
 * Verify a restored blank project against the backup it came from.
 * `availableAttachments` is the file list copied into the blank
 * project's storage; pass null when storage was not copied yet and
 * every link is reported as unverified instead of missing.
 */
export async function verifyRehearsal(
  restoredDb: ActusDb,
  data: BackupData,
  availableAttachments: string[] | null,
  startedAt: Date,
  opts: { kind?: string; label?: string; databaseUrl?: string } = {}
): Promise<RehearsalReport> {
  const problems: string[] = [];
  const expected = backupCounts(data);
  let restored: ReturnType<typeof backupCounts> | null = null;
  try {
    restored = await currentCounts(restoredDb);
  } catch (err) {
    problems.push("Could not read restored counts: " + (err instanceof Error ? err.message : String(err)));
  }
  const countsMatch =
    restored !== null &&
    restored.databases === expected.databases &&
    restored.seedRows === expected.seedRows &&
    restored.crmRecords === expected.crmRecords &&
    restored.widgetPackages === expected.widgetPackages &&
    restored.widgetInstalls === expected.widgetInstalls &&
    restored.widgetData === expected.widgetData &&
    restored.totalRows === expected.totalRows;
  if (restored && !countsMatch) {
    problems.push(
      `Restored counts differ from the backup (databases ${restored.databases}/${expected.databases}, ` +
        `rows ${restored.seedRows}/${expected.seedRows}, CRM ${restored.crmRecords}/${expected.crmRecords}, ` +
        `widgets ${restored.widgetInstalls}/${expected.widgetInstalls} installs, ` +
        `total ${restored.totalRows}/${expected.totalRows}).`
    );
  }
  const totals = journalTotalsInBackup(data);
  const journalBalanced = Math.abs(totals.debit - totals.credit) < 0.005;
  if (!journalBalanced) {
    problems.push(`Journal lines do not balance: debits ${totals.debit} vs credits ${totals.credit}.`);
  }
  const links = attachmentLinksInBackup(data);
  const missing =
    availableAttachments === null ? [] : links.filter((name) => !availableAttachments.includes(name));
  if (availableAttachments === null && links.length) {
    problems.push(
      `${links.length} attachment link(s) were not verified: copy the uploads into the blank project storage and rerun with the file list.`
    );
  }
  if (missing.length) problems.push(`Missing attachment files in the blank project: ${missing.join(", ")}`);
  // C03: counts alone can hide a swapped row. Export the restored
  // blank project and compare checksums, permissions, and books.
  let comparison: BackupComparison | null = null;
  try {
    comparison = compareBackupToRestored(data, await exportBackup(restoredDb));
    for (const problem of comparison.problems) {
      if (!problems.includes(problem)) problems.push(problem);
    }
  } catch (err) {
    problems.push(
      "Could not compare the restored project with the backup: " +
        (err instanceof Error ? err.message : String(err))
    );
  }
  const finishedAt = new Date();
  return {
    environment: environmentLabel({}, opts),
    comparison,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt.getTime() - startedAt.getTime(),
    status: problems.length ? "failed" : "passed",
    countsMatch,
    backupCounts: expected,
    restoredCounts: restored,
    journalDebit: totals.debit,
    journalCredit: totals.credit,
    journalBalanced,
    attachmentLinks: links,
    missingAttachments: missing,
    identities: identitiesInBackup(data),
    keysToReenter: KEYS_TO_REENTER,
    problems,
  };
}

export async function recordRehearsal(db: ActusDb, report: RehearsalReport): Promise<void> {
  try {
    await db
      .prepare(
        "INSERT INTO recovery_rehearsals (id, started_at, finished_at, duration_ms, status, detail) VALUES (?, ?, ?, ?, ?, ?)"
      )
      .run(
        "rehearsal-" + report.startedAt.replace(/[^0-9]/g, "").slice(0, 14),
        report.startedAt,
        report.finishedAt,
        report.durationMs,
        report.status,
        JSON.stringify(report)
      );
  } catch {
    // A blank project that predates migration 0020 has no table yet;
    // the printed report is still the record.
  }
}
