// Approved hours to a reviewed payroll file (P04, Dec 16, 2026).
// Sandbox / test-double only: this builds a frozen, reviewed batch
// and a provider-compatible test export. It never submits funds,
// never writes a live NACHA file, and blocks release when deduction
// rules are unspecified or the export format is unvalidated.
// Preparer and approver are separate people; released batches lock
// and corrections are explicit adjustment batches. The owner,
// accountant or payroll provider remains responsible for filing.

import { createHash } from "node:crypto";

export type TimeRow = {
  id: string;
  employeeId: string;
  entity: string;
  date: string;
  hours: number;
  rateCentsPerHour: number | null;
  status: "approved" | "unapproved" | "correction";
  /** Ambiguous pay rule (overtime, split rate) needs human review. */
  ambiguous?: boolean;
};

export type ClassifiedHours = {
  payable: TimeRow[];
  unapproved: TimeRow[];
  duplicates: TimeRow[];
  missingRate: TimeRow[];
  corrections: TimeRow[];
  outOfPeriod: TimeRow[];
  ambiguous: TimeRow[];
  wrongScope: TimeRow[];
};

export function classifyHours(
  rows: TimeRow[],
  input: { entity: string; periodStart: string; periodEnd: string }
): ClassifiedHours {
  const out: ClassifiedHours = {
    payable: [], unapproved: [], duplicates: [], missingRate: [],
    corrections: [], outOfPeriod: [], ambiguous: [], wrongScope: [],
  };
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.entity !== input.entity) { out.wrongScope.push(row); continue; }
    if (row.date < input.periodStart || row.date > input.periodEnd) { out.outOfPeriod.push(row); continue; }
    if (row.status === "correction") { out.corrections.push(row); continue; }
    if (row.status !== "approved") { out.unapproved.push(row); continue; }
    const key = `${row.employeeId}|${row.date}|${row.hours}`;
    if (seen.has(key)) { out.duplicates.push(row); continue; }
    seen.add(key);
    if (row.rateCentsPerHour == null || row.rateCentsPerHour <= 0) { out.missingRate.push(row); continue; }
    if (row.ambiguous) { out.ambiguous.push(row); continue; }
    out.payable.push(row);
  }
  return out;
}

export type PayrollBatch = {
  batchId: string;
  entity: string;
  periodStart: string;
  periodEnd: string;
  revision: number;
  /** Hash of the frozen payable rows; any change is a new revision. */
  frozenHash: string;
  lines: { employeeId: string; hours: number; grossCents: number }[];
  grossCents: number;
  preparerKey: string;
  approverKey: string;
  status: "draft" | "approved" | "released" | "quarantined";
  kind: "regular" | "adjustment";
  adjustsBatchId: string;
  deductionsSpecified: boolean;
  formatValidated: boolean;
  audit: { at: string; actorKey: string; action: string }[];
};

export class PayrollBatchError extends Error {
  status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.name = "PayrollBatchError";
    this.status = status;
  }
}

function frozenHash(rows: TimeRow[]): string {
  const canonical = rows
    .map((r) => `${r.id}|${r.employeeId}|${r.date}|${r.hours}|${r.rateCentsPerHour}`)
    .sort()
    .join("\n");
  return createHash("sha256").update(canonical).digest("hex").slice(0, 24);
}

/**
 * Freeze approved hours into a batch. The batch id is deterministic
 * from entity, period and frozen rows, so a retry returns the same
 * batch instead of issuing a duplicate.
 */
export function freezePayrollBatch(input: {
  entity: string;
  periodStart: string;
  periodEnd: string;
  payable: TimeRow[];
  preparerKey: string;
  deductionsSpecified: boolean;
  formatValidated: boolean;
  kind?: "regular" | "adjustment";
  adjustsBatchId?: string;
  now?: Date;
}): PayrollBatch {
  if (!input.preparerKey.trim()) throw new PayrollBatchError("A preparer is required.", 400);
  const byEmployee = new Map<string, { hours: number; grossCents: number }>();
  for (const row of input.payable) {
    const gross = Math.round(row.hours * (row.rateCentsPerHour ?? 0));
    const cur = byEmployee.get(row.employeeId) ?? { hours: 0, grossCents: 0 };
    cur.hours += row.hours;
    cur.grossCents += gross;
    byEmployee.set(row.employeeId, cur);
  }
  const lines = [...byEmployee.entries()]
    .map(([employeeId, v]) => ({ employeeId, hours: v.hours, grossCents: v.grossCents }))
    .sort((a, b) => a.employeeId.localeCompare(b.employeeId));
  const hash = frozenHash(input.payable);
  const batchId =
    "pay-" + createHash("sha256")
      .update(`${input.entity}|${input.periodStart}|${input.periodEnd}|${input.kind ?? "regular"}|${input.adjustsBatchId ?? ""}|${hash}`)
      .digest("hex").slice(0, 16);
  return {
    batchId,
    entity: input.entity,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    revision: 1,
    frozenHash: hash,
    lines,
    grossCents: lines.reduce((s, l) => s + l.grossCents, 0),
    preparerKey: input.preparerKey,
    approverKey: "",
    status: "draft",
    kind: input.kind ?? "regular",
    adjustsBatchId: input.adjustsBatchId ?? "",
    deductionsSpecified: input.deductionsSpecified,
    formatValidated: input.formatValidated,
    audit: [{ at: (input.now ?? new Date()).toISOString(), actorKey: input.preparerKey, action: "froze batch" }],
  };
}

export function approvePayrollBatch(batch: PayrollBatch, approverKey: string, now = new Date()): PayrollBatch {
  if (batch.status !== "draft") throw new PayrollBatchError(`Batch is ${batch.status}; only a draft can be approved.`);
  if (!approverKey.trim()) throw new PayrollBatchError("An approver is required.", 400);
  if (approverKey === batch.preparerKey) {
    throw new PayrollBatchError("The approver must be a different person from the preparer.", 403);
  }
  return {
    ...batch,
    status: "approved",
    approverKey,
    audit: [...batch.audit, { at: now.toISOString(), actorKey: approverKey, action: "approved batch" }],
  };
}

/** Why release is blocked, or null. Missing deductions or an
 *  unvalidated format block release; funds are never submitted. */
export function payrollReleaseBlocker(batch: PayrollBatch): string | null {
  if (batch.status === "released") return "This batch is already released and locked. Corrections need an adjustment batch.";
  if (batch.status === "quarantined") return "This batch is quarantined. Review it before any release.";
  if (batch.status !== "approved") return "The batch must be approved by a second person before release.";
  if (!batch.deductionsSpecified) return "Deduction rules are not specified, so net pay cannot be reviewed. Release is blocked.";
  if (!batch.formatValidated) return "The export format has not been validated with the payroll provider. Release is blocked.";
  if (batch.grossCents <= 0) return "The batch has no payable gross amount.";
  return null;
}

export function releasePayrollBatch(batch: PayrollBatch, actorKey: string, now = new Date()): PayrollBatch {
  const blocker = payrollReleaseBlocker(batch);
  if (blocker) throw new PayrollBatchError(blocker);
  return {
    ...batch,
    status: "released",
    audit: [...batch.audit, { at: now.toISOString(), actorKey, action: "released test export (no funds submitted)" }],
  };
}

/** Corrections after release: a new adjustment batch, never an edit. */
export function adjustmentBatch(
  released: PayrollBatch,
  input: { payable: TimeRow[]; preparerKey: string; deductionsSpecified: boolean; formatValidated: boolean; now?: Date }
): PayrollBatch {
  if (released.status !== "released") throw new PayrollBatchError("Only a released batch gets an adjustment batch.");
  return freezePayrollBatch({
    entity: released.entity,
    periodStart: released.periodStart,
    periodEnd: released.periodEnd,
    payable: input.payable,
    preparerKey: input.preparerKey,
    deductionsSpecified: input.deductionsSpecified,
    formatValidated: input.formatValidated,
    kind: "adjustment",
    adjustsBatchId: released.batchId,
    now: input.now,
  });
}

export function maskAccount(value: string): string {
  const digits = value.replace(/\D/g, "");
  return digits.length <= 4 ? "****" : "****" + digits.slice(-4);
}

/**
 * Employee-scoped stub. Only the employee themself, the preparer or
 * the approver may read it; account identifiers are masked.
 */
export function payrollStub(
  batch: PayrollBatch,
  input: { employeeId: string; viewerKey: string; accountNumber?: string }
): { batchId: string; employeeId: string; hours: number; grossCents: number; account: string; filingResponsibility: string } {
  const allowed = [input.employeeId, batch.preparerKey, batch.approverKey].filter(Boolean);
  if (!allowed.includes(input.viewerKey)) {
    throw new PayrollBatchError("You do not have access to this pay stub.", 403);
  }
  const line = batch.lines.find((l) => l.employeeId === input.employeeId);
  if (!line) throw new PayrollBatchError("No pay line for this employee in this batch.", 404);
  return {
    batchId: batch.batchId,
    employeeId: line.employeeId,
    hours: line.hours,
    grossCents: line.grossCents,
    account: maskAccount(input.accountNumber ?? ""),
    filingResponsibility: "The business owner, accountant or payroll provider is responsible for payroll filing. Actus does not file or submit funds.",
  };
}

/** Provider-compatible test export; totals must match the batch. */
export function payrollTestExportCsv(batch: PayrollBatch): string {
  const lines = ["batch_id,entity,period_start,period_end,employee_id,hours,gross_cents"];
  for (const l of batch.lines) {
    lines.push([batch.batchId, batch.entity, batch.periodStart, batch.periodEnd, l.employeeId, l.hours, l.grossCents].join(","));
  }
  lines.push(`${batch.batchId},${batch.entity},${batch.periodStart},${batch.periodEnd},TOTAL,,${batch.grossCents}`);
  return lines.join("\n") + "\n";
}

export function quarantineBatch(batch: PayrollBatch, actorKey: string, now = new Date()): PayrollBatch {
  return {
    ...batch,
    status: "quarantined",
    audit: [...batch.audit, { at: now.toISOString(), actorKey, action: "quarantined export; download links revoked" }],
  };
}

// A-plan 28 guards (Dec 20, 2026): journal reconciliation and a
// masked-export proof. Filing and settlement stay with the owner,
// accountant, or payroll provider.

/** Approved hours, export total, and journal debit must agree to
 * the cent before a batch is called reconciled. */
export function payrollJournalReconcile(input: {
  batch: PayrollBatch;
  journalDebitCents: number;
  exportTotalCents: number;
}) {
  const differences: string[] = [];
  if (input.journalDebitCents !== input.batch.grossCents) {
    differences.push(`journal debit ${input.journalDebitCents} does not match batch gross ${input.batch.grossCents}`);
  }
  if (input.exportTotalCents !== input.batch.grossCents) {
    differences.push(`export total ${input.exportTotalCents} does not match batch gross ${input.batch.grossCents}`);
  }
  const lineTotal = input.batch.lines.reduce((s, l) => s + l.grossCents, 0);
  if (lineTotal !== input.batch.grossCents) differences.push("batch lines do not add to the batch gross");
  return { reconciled: differences.length === 0, differences, grossCents: input.batch.grossCents };
}

/** A payroll export is safe to share only when no full account
 * number appears anywhere in it. */
export function payrollExportMaskingCheck(csv: string, accountNumbers: string[]) {
  const leaked = accountNumbers.filter((n) => {
    const digits = n.replace(/\D/g, "");
    return digits.length > 4 && csv.replace(/\D/g, "").includes(digits);
  });
  return { ok: leaked.length === 0, leakedCount: leaked.length };
}
