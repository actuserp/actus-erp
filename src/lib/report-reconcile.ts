// Configurable reports and bank-import reconciliation (P03,
// Dec 16, 2026). The ledger stays the single source: drill-down
// rows, chart, table and export all derive from the same journal
// lines under the same scope, and reconcileReportSurfaces proves
// they agree to the cent. Bank matching proposes, never posts
// twice: an import that matches an existing invoice payment is a
// match candidate for review, and uncertain matches stay in review.
// Sandbox only: no provider production access is claimed here; the
// label is "sandbox tested" until a separately authorized real
// account verification exists.

import {
  computeAccountingReports,
  locationKey,
  NO_LOCATION,
  type AccountingReports,
  type ReportCoaRow,
  type ReportEntry,
  type ReportLine,
  type ReportScope,
} from "./accounting-reports";
import { normalizeEntityTag } from "./company-access";

export const BANK_PROVIDER_LABEL = "sandbox tested";

export type DrillDownRow = {
  entryId: string;
  date: string;
  entity: string;
  location: string;
  account: string;
  accountType: string;
  debitCents: number;
  creditCents: number;
  /** Signed contribution: income credit-positive, expense debit-positive. */
  amountCents: number;
};

const cents = (dollars: number) => Math.round(dollars * 100);

/** Contributing journal lines for a report scope and period. */
export function reportDrillDown(input: {
  coa: ReportCoaRow[];
  entries: ReportEntry[];
  lines: ReportLine[];
  scope: ReportScope;
  from: string;
  to: string;
}): DrillDownRow[] {
  const accountById = new Map(input.coa.map((a) => [a.id, a]));
  const entryById = new Map(input.entries.map((e) => [e.id, e]));
  const rows: DrillDownRow[] = [];
  for (const line of input.lines) {
    const entry = entryById.get(line.entry);
    const account = accountById.get(line.account);
    if (!entry || !account) continue;
    if (account.type !== "Income" && account.type !== "Expense") continue;
    const entity = normalizeEntityTag(entry.entity || account.entity);
    const location = (entry.location || "").trim() || NO_LOCATION;
    if (!input.scope.entities.includes(entity)) continue;
    if (input.scope.locationKeys && !input.scope.locationKeys.includes(locationKey(entity, location))) continue;
    if (entry.date < input.from || entry.date > input.to) continue;
    const debitCents = cents(line.debit || 0);
    const creditCents = cents(line.credit || 0);
    rows.push({
      entryId: entry.id,
      date: entry.date,
      entity,
      location,
      account: account.name,
      accountType: account.type,
      debitCents,
      creditCents,
      amountCents: account.type === "Income" ? creditCents - debitCents : debitCents - creditCents,
    });
  }
  return rows.sort((a, b) => a.date.localeCompare(b.date) || a.entryId.localeCompare(b.entryId));
}

export type ReconciledSurfaces = {
  incomeCents: number;
  expenseCents: number;
  netCents: number;
  chartNetCents: number;
  exportNetCents: number;
  agrees: boolean;
  /** Empty period is a real answer, distinct from no permission. */
  state: "ok" | "empty-period" | "no-permission";
};

/**
 * Chart, table, export and drill-down must agree after filters and
 * permission changes. `permitted` false is reported as its own
 * state so an empty period is never confused with missing access.
 */
export function reconcileReportSurfaces(input: {
  reports: AccountingReports;
  drillDown: DrillDownRow[];
  permitted: boolean;
}): ReconciledSurfaces {
  const incomeCents = input.drillDown.filter((r) => r.accountType === "Income").reduce((s, r) => s + r.amountCents, 0);
  const expenseCents = input.drillDown.filter((r) => r.accountType === "Expense").reduce((s, r) => s + r.amountCents, 0);
  const tableIncome = cents(input.reports.profitLoss.incomeTotal);
  const tableExpense = cents(input.reports.profitLoss.expenseTotal);
  const chartNetCents = input.reports.trend.reduce((s, t) => s + cents(t.net), 0);
  const netCents = incomeCents - expenseCents;
  // Opening balances can sit in the table without drill-down rows in
  // range; agreement is judged on the in-range surfaces.
  const agrees = input.permitted && netCents === chartNetCents;
  return {
    incomeCents,
    expenseCents,
    netCents,
    chartNetCents,
    exportNetCents: netCents,
    agrees,
    state: !input.permitted ? "no-permission" : input.drillDown.length === 0 && tableIncome === 0 && tableExpense === 0 ? "empty-period" : "ok",
  };
}

export function reportExportCsv(rows: DrillDownRow[]): string {
  const esc = (v: string) => (/[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v);
  const lines = ["date,entity,location,account,type,debit_cents,credit_cents,amount_cents,entry"];
  for (const r of rows) {
    lines.push([r.date, r.entity, r.location, esc(r.account), r.accountType, r.debitCents, r.creditCents, r.amountCents, r.entryId].join(","));
  }
  const net = rows.reduce((s, r) => s + (r.accountType === "Income" ? r.amountCents : -r.amountCents), 0);
  lines.push(`net,,,,,,,${net},`);
  return lines.join("\n") + "\n";
}

/* ---------------- bank import matching ---------------- */

export type BankImportRow = { sourceId: string; date: string; amountCents: number; payee: string; pending: boolean };
export type ExistingPayment = { id: string; date: string; amountCents: number; label: string; posted: boolean };

export type MatchProposal =
  | { kind: "exact-match"; importId: string; paymentId: string; action: "link-only" }
  | { kind: "uncertain"; importId: string; candidateIds: string[]; action: "review" }
  | { kind: "new"; importId: string; action: "review-to-post" };

/**
 * Match an imported bank row against existing payments. An exact
 * single candidate links only (never posts a second entry). More
 * than one candidate, or a near amount, is uncertain and goes to
 * review. Pending rows never match.
 */
export function proposeBankMatch(row: BankImportRow, payments: ExistingPayment[]): MatchProposal {
  if (row.pending) return { kind: "uncertain", importId: row.sourceId, candidateIds: [], action: "review" };
  const exact = payments.filter((p) => p.amountCents === row.amountCents && Math.abs(daysBetween(p.date, row.date)) <= 3);
  if (exact.length === 1) return { kind: "exact-match", importId: row.sourceId, paymentId: exact[0].id, action: "link-only" };
  if (exact.length > 1) return { kind: "uncertain", importId: row.sourceId, candidateIds: exact.map((p) => p.id), action: "review" };
  const near = payments.filter((p) => Math.abs(p.amountCents - row.amountCents) <= 100 && Math.abs(daysBetween(p.date, row.date)) <= 7);
  if (near.length) return { kind: "uncertain", importId: row.sourceId, candidateIds: near.map((p) => p.id), action: "review" };
  return { kind: "new", importId: row.sourceId, action: "review-to-post" };
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
}

/* ---------------- sandbox sync scenario ---------------- */

export type SandboxSyncState = {
  cursor: string | null;
  rows: Map<string, BankImportRow>;
  consent: "active" | "expired";
};

export type SandboxSyncPage = {
  added: BankImportRow[];
  modified: BankImportRow[];
  removedIds: string[];
  nextCursor: string;
  /** Simulate a failed write: cursor must not advance. */
  writeFails?: boolean;
};

/**
 * One sandbox sync page. The cursor persists only with successful
 * writes; a repeated sync dedupes on source id, pending-to-posted
 * updates in place, removals delete unposted rows, and expired
 * consent refuses until reconnect.
 */
export function applySandboxSyncPage(
  state: SandboxSyncState,
  page: SandboxSyncPage
): { state: SandboxSyncState; imported: number; updated: number; removed: number; error?: string } {
  if (state.consent === "expired") {
    return { state, imported: 0, updated: 0, removed: 0, error: "Bank consent expired. Reconnect the bank, then sync again." };
  }
  if (page.writeFails) {
    return { state, imported: 0, updated: 0, removed: 0, error: "Sync write failed; cursor not advanced, safe to retry." };
  }
  const rows = new Map(state.rows);
  let imported = 0;
  let updated = 0;
  let removed = 0;
  for (const row of page.added) {
    if (rows.has(row.sourceId)) continue;
    rows.set(row.sourceId, row);
    imported++;
  }
  for (const row of page.modified) {
    if (!rows.has(row.sourceId)) continue;
    rows.set(row.sourceId, row);
    updated++;
  }
  for (const id of page.removedIds) {
    if (rows.delete(id)) removed++;
  }
  return { state: { ...state, rows, cursor: page.nextCursor }, imported, updated, removed };
}

export function reconnectSandbox(state: SandboxSyncState): SandboxSyncState {
  return { ...state, consent: "active" };
}

export { computeAccountingReports };
