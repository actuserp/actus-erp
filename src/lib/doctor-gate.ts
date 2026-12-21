// Doctor repair gate (A priority 02, Dec 20, 2026).
//
// The preview token already binds a repair run to the exact planned
// writes (src/lib/data-repair.ts hashes the plan). Two bindings were
// missing: a short named hash a human can read back in the confirm
// dialog and in a report, and a recorded fresh backup, so a repair
// is never the first thing that happens to an install with no way
// back. This module is the pure decision; the data-repair route
// enforces it and the Health page and payroll repair button show it.

import { createHash } from "node:crypto";

/** A recorded backup older than this does not satisfy the gate. */
export const DOCTOR_BACKUP_MAX_AGE_DAYS = 7;

export type LatestBackupLike = { name: string; when: string } | null | undefined;

export type DoctorBackupGate = {
  required: true;
  satisfied: boolean;
  maxAgeDays: number;
  latestBackup: { name: string; when: string } | null;
  reason: string;
};

/** Short human-readable name for one exact preview, e.g. doctor-1a2b3c4d5e6f. */
export function doctorPreviewHash(previewToken: string): string {
  return "doctor-" + String(previewToken || "").slice(0, 12);
}

/** Named hash for a conversion-restore preview (changeset plus plan lines). */
export function doctorRestoreHash(changesetId: string, lines: string[]): string {
  const digest = createHash("sha256")
    .update(JSON.stringify({ changesetId, lines: [...lines].sort() }))
    .digest("hex");
  return "doctor-restore-" + digest.slice(0, 12);
}

function ageDays(when: string, today: string): number | null {
  const a = Date.parse(when + "T00:00:00Z");
  const b = Date.parse(today + "T00:00:00Z");
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86400000);
}

/**
 * Whether the recorded latest backup satisfies the repair gate.
 * No backup, an unparseable date, a future date, or a backup older
 * than DOCTOR_BACKUP_MAX_AGE_DAYS all refuse: the admin downloads a
 * fresh backup first (Backups page records it), then re-previews.
 */
export function evaluateDoctorBackupGate(
  latest: LatestBackupLike,
  today: string
): DoctorBackupGate {
  const base = { required: true as const, maxAgeDays: DOCTOR_BACKUP_MAX_AGE_DAYS };
  if (!latest || !latest.when) {
    return {
      ...base,
      satisfied: false,
      latestBackup: null,
      reason:
        "No backup is recorded for this install. Download a backup from the Backups page first, then refresh the Doctor preview.",
    };
  }
  const age = ageDays(latest.when, today);
  const named = { name: latest.name || "backup", when: latest.when };
  if (age === null || age < 0) {
    return {
      ...base,
      satisfied: false,
      latestBackup: named,
      reason: `The latest recorded backup date (${latest.when}) cannot be verified. Download a fresh backup, then refresh the Doctor preview.`,
    };
  }
  if (age > DOCTOR_BACKUP_MAX_AGE_DAYS) {
    return {
      ...base,
      satisfied: false,
      latestBackup: named,
      reason: `The latest recorded backup (${named.name}, ${latest.when}) is ${age} days old, over the ${DOCTOR_BACKUP_MAX_AGE_DAYS} day limit. Download a fresh backup, then refresh the Doctor preview.`,
    };
  }
  return {
    ...base,
    satisfied: true,
    latestBackup: named,
    reason: `Backup ${named.name} recorded ${latest.when} (${age === 0 ? "today" : age + " day(s) ago"}).`,
  };
}

/**
 * The full apply decision for one Doctor mutation. The caller must
 * send back the named preview hash it confirmed and confirm the
 * named backup; anything else is a stale or unconfirmed preview.
 */
export function doctorApplyRefusal(input: {
  previewToken?: unknown;
  previewHash?: unknown;
  backupConfirmed?: unknown;
  gate: DoctorBackupGate;
}): string | null {
  if (typeof input.previewToken !== "string" || !input.previewToken) {
    return "The repair preview changed since it was confirmed. Review the new preview before confirming again.";
  }
  if (input.previewHash !== doctorPreviewHash(input.previewToken)) {
    return "The repair preview hash does not match the preview that was confirmed. Refresh the preview and confirm the named hash.";
  }
  if (!input.gate.satisfied) return input.gate.reason;
  if (input.backupConfirmed !== true) {
    return "Confirm the named backup in the repair dialog before running Doctor repair.";
  }
  return null;
}
