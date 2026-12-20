// Period close (Batch A P0, Dec 14, 2026).
//
// Closing a period locks journal writes dated inside it for one
// business. Every journal write path asks assertPeriodOpen first:
// the shared posting helper, expense posting, Stripe payment
// posting, bank-feed posting (through the helper), and the generic
// seed-row routes when they touch journal entries or lines.
// Corrections to a posted entry go through a linked reversal dated
// in an open period. Reopening needs an admin, a reason, and leaves
// an audit entry naming who reopened it and why.

import { withDbTransaction, type ActusDb } from "./db";
import { logAudit } from "./audit";

export type PeriodClose = {
  id: string;
  entity: string;
  periodStart: string;
  periodEnd: string;
  status: "closed" | "reopened";
  closedBy: string;
  closedAt: string;
  reopenedBy: string;
  reopenedAt: string;
  reopenReason: string;
};

export class PeriodClosedError extends Error {
  status = 409;
  constructor(entity: string, date: string) {
    super(
      `That period is closed for this business, so a journal entry dated ${date} cannot be posted. ` +
        "Post a reversal or correction in an open period, or ask an admin to reopen the period."
    );
    this.name = "PeriodClosedError";
    void entity;
  }
}

function isMissingTable(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  return e?.code === "42P01" || /relation .* does not exist|no such table/i.test(e?.message ?? "");
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function assertIsoDate(date: string, label: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || "");
  if (!m) throw new Error(`${label} must be a date like 2026-12-31.`);
  // A real calendar date, not just the shape: 2026-02-30 and
  // 2026-13-01 would otherwise slip past the period lock, which
  // compares date strings.
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) {
    throw new Error(`${label} must be a real calendar date like 2026-12-31.`);
  }
  return date;
}

export function isIsoDate(date: string): boolean {
  try {
    assertIsoDate(date, "Date");
    return true;
  } catch {
    return false;
  }
}

type Row = Record<string, unknown>;
function fromRow(r: Row): PeriodClose {
  return {
    id: String(r.id ?? ""),
    entity: String(r.entity ?? ""),
    periodStart: String(r.period_start ?? ""),
    periodEnd: String(r.period_end ?? ""),
    status: r.status === "reopened" ? "reopened" : "closed",
    closedBy: String(r.closed_by ?? ""),
    closedAt: String(r.closed_at ?? ""),
    reopenedBy: String(r.reopened_by ?? ""),
    reopenedAt: String(r.reopened_at ?? ""),
    reopenReason: String(r.reopen_reason ?? ""),
  };
}

export async function listPeriodCloses(db: ActusDb, entity: string): Promise<PeriodClose[]> {
  try {
    const rows = (await db
      .prepare("SELECT * FROM period_closes WHERE entity = ? ORDER BY period_start ASC")
      .all(entity)) as Row[];
    return rows.map(fromRow);
  } catch (err) {
    if (isMissingTable(err)) return [];
    throw err;
  }
}

/** The closed period covering `date` for this business, or null. */
export async function closedPeriodFor(db: ActusDb, entity: string, date: string): Promise<PeriodClose | null> {
  if (!ISO_DATE.test(date)) return null;
  try {
    const row = (await db
      .prepare(
        "SELECT * FROM period_closes WHERE entity = ? AND status = 'closed' AND period_start <= ? AND period_end >= ? ORDER BY period_start DESC LIMIT 1"
      )
      .get(entity, date, date)) as Row | undefined;
    return row ? fromRow(row) : null;
  } catch (err) {
    if (isMissingTable(err)) return null;
    throw err;
  }
}

export async function assertPeriodOpen(db: ActusDb, entity: string, date: string): Promise<void> {
  // A malformed date must never read as an open period: the lock
  // compares ISO strings, so "2026-2-3" would slip past a closed
  // February. Refuse it here, at the shared boundary.
  assertIsoDate(date, "Journal entry date");
  if (!entity?.trim()) throw new Error("A journal entry needs a business before its period can be checked.");
  const closed = await closedPeriodFor(db, entity, date);
  if (closed) throw new PeriodClosedError(entity, date);
}

/**
 * Serialize period close, reopen, and journal posting for one
 * business across processes (audit F10). The advisory transaction
 * lock is taken before any period row is read and held until the
 * surrounding transaction commits, so a posting either commits
 * entirely before a close lands or waits, re-reads the period under
 * the lock, and is refused with no rows written. It can never commit
 * into a period that closed while it was in flight. Call only inside
 * a transaction; outside one the lock would release at statement end.
 */
export async function lockPeriodBusiness(db: ActusDb, entity: string): Promise<void> {
  await db.prepare("SELECT pg_advisory_xact_lock(hashtext(?))").get("actus-period:" + entity);
}

export async function closePeriod(
  db: ActusDb,
  input: { entity: string; periodStart: string; periodEnd: string; actor: string }
): Promise<PeriodClose> {
  assertIsoDate(input.periodStart, "Period start");
  assertIsoDate(input.periodEnd, "Period end");
  if (input.periodEnd < input.periodStart) throw new Error("Period end must be on or after period start.");
  return withDbTransaction(db, (tx) => closePeriodInTx(tx, input));
}

async function closePeriodInTx(
  db: ActusDb,
  input: { entity: string; periodStart: string; periodEnd: string; actor: string }
): Promise<PeriodClose> {
  await lockPeriodBusiness(db, input.entity);
  const existing = await closedPeriodFor(db, input.entity, input.periodStart);
  if (existing && existing.periodStart === input.periodStart && existing.periodEnd === input.periodEnd) {
    return existing;
  }
  // Overlapping closes make reopen ambiguous: reopening one row
  // would leave the overlap still locked with no clear owner.
  // Exact re-close above is the idempotent retry; anything else
  // that overlaps a closed period is refused by name.
  const closes = await listPeriodCloses(db, input.entity);
  const overlap = closes.find((c) =>
    c.status === "closed" && c.periodStart <= input.periodEnd && input.periodStart <= c.periodEnd);
  if (overlap) {
    throw new Error(
      `That period overlaps the closed period ${overlap.periodStart} to ${overlap.periodEnd} for this business. ` +
      "Reopen that period first, or close a period that does not overlap it."
    );
  }
  const id = "pc-" + input.entity.replace(/[^A-Za-z0-9]+/g, "-").toLowerCase() + "-" + input.periodStart + "-" + input.periodEnd;
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO period_closes (id, entity, period_start, period_end, status, closed_by, closed_at, reopened_by, reopened_at, reopen_reason)
       VALUES (?, ?, ?, ?, 'closed', ?, ?, '', '', '')
       ON CONFLICT (id) DO UPDATE SET status = 'closed', closed_by = excluded.closed_by, closed_at = excluded.closed_at`
    )
    .run(id, input.entity, input.periodStart, input.periodEnd, input.actor, now);
  await logAudit(db, {
    action: "event",
    dbKey: "accounting:journal-entries",
    dbLabel: "Journal entries",
    rowId: id,
    title: `Closed the period ${input.periodStart} to ${input.periodEnd}`,
    actor: input.actor,
    entity: input.entity,
    detail: `Closed the period ${input.periodStart} to ${input.periodEnd}. Journal writes dated in this period are locked for this business.`,
  });
  const rows = await listPeriodCloses(db, input.entity);
  return rows.find((r) => r.id === id) as PeriodClose;
}

export async function reopenPeriod(
  db: ActusDb,
  input: { entity: string; periodStart: string; periodEnd: string; actor: string; reason: string }
): Promise<PeriodClose> {
  const reason = input.reason.trim();
  if (!reason) throw new Error("Reopening a closed period needs a reason for the audit trail.");
  return withDbTransaction(db, (tx) => reopenPeriodInTx(tx, { ...input, reason }));
}

async function reopenPeriodInTx(
  db: ActusDb,
  input: { entity: string; periodStart: string; periodEnd: string; actor: string; reason: string }
): Promise<PeriodClose> {
  const reason = input.reason;
  await lockPeriodBusiness(db, input.entity);
  const rows = await listPeriodCloses(db, input.entity);
  const target = rows.find(
    (r) => r.periodStart === input.periodStart && r.periodEnd === input.periodEnd && r.status === "closed"
  );
  if (!target) throw new Error("That period is not closed for this business.");
  const now = new Date().toISOString();
  await db
    .prepare(
      "UPDATE period_closes SET status = 'reopened', reopened_by = ?, reopened_at = ?, reopen_reason = ? WHERE id = ?"
    )
    .run(input.actor, now, reason, target.id);
  await logAudit(db, {
    action: "event",
    dbKey: "accounting:journal-entries",
    dbLabel: "Journal entries",
    rowId: target.id,
    title: `Reopened the period ${target.periodStart} to ${target.periodEnd}`,
    actor: input.actor,
    entity: input.entity,
    detail: `Reopened the period ${target.periodStart} to ${target.periodEnd}. Reason: ${reason}`,
  });
  return { ...target, status: "reopened", reopenedBy: input.actor, reopenedAt: now, reopenReason: reason };
}
