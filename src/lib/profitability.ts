// Live project profitability (feature f22) — server mirror.
// The client computes the same numbers in src/app/erp/crm-app.js from the
// live in-memory state on every render; this file is the server-side copy
// used by the CSV export of the two computed reporting pages. Both sides
// read the same seed shapes, so the numbers must agree:
//
//   Revenue per job = sum of linked invoice Amounts.
//   Time cost = sum over the job's time entries of hours x the person's
//     Cost rate (users:users). A person with no rate uses the default.
//     Each time line also carries the entry's date, notes, and the
//     person's role from users:users, so the job panel can show the
//     breakdown line by line.
//   Expense cost = sum of linked expense Amounts.
//   Total cost = time cost + expense cost. Profit = revenue - total cost.
//   Margin = profit / revenue, or null when revenue is $0.
//
// Links are the Job relation column on invoices and expenses, written as
// markers like "@sb:projects:jobs:j1". Invoices and expenses with no job
// link are unattributed: they still count toward their client's revenue
// (invoices) but never toward a job's cost (expenses). A job's entity comes
// from its company; only the active entity's rows count.

export const PROFIT_DEFAULT_RATE = 60;

export type ProfitInvoiceLine = {
  id: string;
  title: string;
  amount: number;
  status: string;
};

export type ProfitTimeLine = {
  id: string;
  person: string;
  role: string;
  date: string;
  notes: string;
  hours: number;
  rate: number;
  cost: number;
};

export type ProfitExpenseLine = {
  id: string;
  title: string;
  amount: number;
};

export type ProfitJob = {
  id: string;
  title: string;
  companyId: string;
  companyName: string;
  status: string;
  revenue: number;
  timeHours: number;
  timeCost: number;
  expenseCost: number;
  totalCost: number;
  profit: number;
  margin: number | null;
  invoiceCount: number;
  /** A07: margin is only as good as its cost inputs. A default
   *  rate, an excluded draft/void document, or a duplicate row
   *  makes coverage incomplete and says why, instead of presenting
   *  an inflated margin as exact. */
  costCoverage: "complete" | "incomplete";
  costCoverageNotes: string[];
  duplicateRowsIgnored: number;
  invoices: ProfitInvoiceLine[];
  time: ProfitTimeLine[];
  expenses: ProfitExpenseLine[];
};

export type ProfitClient = {
  id: string;
  name: string;
  jobs: number;
  invoiceCount: number;
  revenue: number;
  cost: number;
  profit: number;
  margin: number | null;
};

export type ProfitUnattributed = {
  invoices: { count: number; amount: number };
  expenses: { count: number; amount: number };
};

/** A relation marker like "@sb:projects:jobs:j1" -> "j1", anything else -> null. */
export function jobIdFromMarker(marker: unknown): string | null {
  const m = String(marker || "");
  const prefix = "@sb:projects:jobs:";
  return m.startsWith(prefix) ? m.slice(prefix.length) : null;
}

/** A company marker like "@co:co1" -> "co1", anything else -> null. */
export function companyIdFromMarker(marker: unknown): string | null {
  const m = String(marker || "");
  const prefix = "@co:";
  return m.startsWith(prefix) ? m.slice(prefix.length) : null;
}

/**
 * Compute per-job profitability from raw seed rows.
 *
 * Row shapes (row[0] is the record id; column order matches seed.json):
 *   jobs:     [id, title, company, status, scheduled, ends, site, location, department]
 *   time:     [id, entry, job, person, hours, date, notes]
 *   expenses: [id, title, category, amount, date, entity, location, department, project, journalEntry, status, job]
 *   invoices: [id, invoice, company, salesOrder, amount, amountPaid, amountOwed, dueDate, status, location, department, project, journalEntry, job]
 *   users:    [id, name, role, lastActive, status, costRate, email]
 *
 * `visible` decides whether an expense row counts in this entity (the
 * client passes seedRowVisible; the CSV route passes its own entity
 * check). Invoices carry no Entity column, so an invoice counts when its
 * COMPANY belongs to the active entity. `companyEntity` maps a company
 * id to its entity tag. Jobs whose company belongs to another entity are
 * skipped.
 */
export function computeJobProfit(args: {
  jobs: unknown[][];
  time: unknown[][];
  expenses: unknown[][];
  invoices: unknown[][];
  users: unknown[][];
  companyName: (companyId: string) => string;
  companyEntity: (companyId: string) => string;
  activeEntity: string;
  visible: (row: unknown[], entityIndex: number) => boolean;
}): ProfitJob[] {
  const people = new Map<string, { rate: number; role: string; rateKnown: boolean }>();
  for (const u of args.users) {
    if (!u[1] || people.has(String(u[1]))) continue;
    const rate = Number(u[5]);
    people.set(String(u[1]), {
      // A missing, blank, or zero cost rate means no rate was set, so the
      // default applies; the client (profitRateFor) uses the same rule,
      // so the CSV export and the live numbers agree. rateKnown flags
      // the estimate so margin coverage can say so.
      rate: Number.isFinite(rate) && rate > 0 ? rate : PROFIT_DEFAULT_RATE,
      role: String(u[2] || ""),
      rateKnown: Number.isFinite(rate) && rate > 0,
    });
  }
  // A07 dedupe: approving or importing the same row twice must not
  // double its cost or revenue. Stable row ids are the identity;
  // the first copy counts and later copies are reported per job.
  const dedupe = (rows: unknown[][]) => {
    const seen = new Set<string>();
    const kept: unknown[][] = [];
    const duplicates: unknown[][] = [];
    for (const row of rows) {
      const id = String(row[0] ?? "");
      if (id && seen.has(id)) { duplicates.push(row); continue; }
      if (id) seen.add(id);
      kept.push(row);
    }
    return { kept, duplicates };
  };
  const duplicateCountByJob = new Map<string, number>();
  const noteDuplicates = (rows: unknown[][], jobIndex: number) => {
    for (const row of rows) {
      const jobId = jobIdFromMarker(row[jobIndex]);
      if (jobId) duplicateCountByJob.set(jobId, (duplicateCountByJob.get(jobId) || 0) + 1);
    }
  };
  const coverageNotesByJob = new Map<string, Set<string>>();
  const noteCoverage = (jobId: string, note: string) => {
    if (!coverageNotesByJob.has(jobId)) coverageNotesByJob.set(jobId, new Set());
    coverageNotesByJob.get(jobId)!.add(note);
  };
  const EXCLUDED_DOC = new Set(["draft", "void", "voided", "cancelled", "canceled", "rejected"]);

  const timeRows = dedupe(args.time);
  noteDuplicates(timeRows.duplicates, 2);
  const timeByJob = new Map<string, ProfitTimeLine[]>();
  for (const t of timeRows.kept) {
    const jobId = jobIdFromMarker(t[2]);
    if (!jobId) continue;
    const person = String(t[3] || "");
    const hours = Number(t[4]) || 0;
    const who = people.get(person) ?? { rate: PROFIT_DEFAULT_RATE, role: "", rateKnown: false };
    if (!who.rateKnown) {
      noteCoverage(jobId, `No cost rate recorded for ${person || "an unnamed person"}, so the $${PROFIT_DEFAULT_RATE} default rate was used.`);
    }
    if (!Number.isFinite(Number(t[4]))) {
      noteCoverage(jobId, "A time entry has unreadable hours and counted as zero.");
    }
    const line: ProfitTimeLine = {
      id: String(t[0]),
      person,
      role: who.role,
      date: String(t[5] || ""),
      notes: String(t[6] || ""),
      hours,
      rate: who.rate,
      cost: hours * who.rate,
    };
    const list = timeByJob.get(jobId) || [];
    list.push(line);
    timeByJob.set(jobId, list);
  }

  const expenseRows = dedupe(args.expenses);
  noteDuplicates(expenseRows.duplicates, 11);
  const expensesByJob = new Map<string, ProfitExpenseLine[]>();
  for (const e of expenseRows.kept) {
    if (!args.visible(e, 5)) continue; // Entity is column index 5.
    const jobId = jobIdFromMarker(e[11]);
    if (!jobId) continue;
    if (EXCLUDED_DOC.has(String(e[10] || "").trim().toLowerCase())) {
      noteCoverage(jobId, "A draft, void, or rejected expense was left out of job cost.");
      continue;
    }
    const line: ProfitExpenseLine = {
      id: String(e[0]),
      title: String(e[1] || ""),
      amount: Number(e[3]) || 0,
    };
    const list = expensesByJob.get(jobId) || [];
    list.push(line);
    expensesByJob.set(jobId, list);
  }

  const invoiceRows = dedupe(args.invoices);
  noteDuplicates(invoiceRows.duplicates, 13);
  const invoicesByJob = new Map<string, ProfitInvoiceLine[]>();
  for (const inv of invoiceRows.kept) {
    // Invoices have no Entity column: an invoice counts when its company
    // belongs to the active entity.
    const invCompanyId = companyIdFromMarker(inv[2]) || "";
    const jobId = jobIdFromMarker(inv[13]);
    if (!jobId) continue;
    // A job-linked invoice with no company cell still belongs to that
    // job; only a company in another entity excludes it.
    if (invCompanyId && args.companyEntity(invCompanyId) !== args.activeEntity) continue;
    if (EXCLUDED_DOC.has(String(inv[8] || "").trim().toLowerCase())) {
      noteCoverage(jobId, "A draft or void invoice was left out of job revenue.");
      continue;
    }
    const line: ProfitInvoiceLine = {
      id: String(inv[0]),
      title: String(inv[1] || ""),
      amount: Number(inv[4]) || 0,
      status: String(inv[8] || ""),
    };
    const list = invoicesByJob.get(jobId) || [];
    list.push(line);
    invoicesByJob.set(jobId, list);
  }

  const out: ProfitJob[] = [];
  for (const j of dedupe(args.jobs).kept) {
    const companyId = companyIdFromMarker(j[2]) || "";
    if (args.companyEntity(companyId) !== args.activeEntity) continue;
    const timeLines = timeByJob.get(String(j[0])) || [];
    const expenseLines = expensesByJob.get(String(j[0])) || [];
    const invoiceLines = invoicesByJob.get(String(j[0])) || [];
    const revenue = invoiceLines.reduce((s, l) => s + l.amount, 0);
    const timeHours = timeLines.reduce((s, l) => s + l.hours, 0);
    const timeCost = timeLines.reduce((s, l) => s + l.cost, 0);
    const expenseCost = expenseLines.reduce((s, l) => s + l.amount, 0);
    const totalCost = timeCost + expenseCost;
    const profit = revenue - totalCost;
    out.push({
      id: String(j[0]),
      title: String(j[1] || ""),
      companyId,
      companyName: args.companyName(companyId),
      status: String(j[3] || ""),
      revenue,
      timeHours,
      timeCost,
      expenseCost,
      totalCost,
      profit,
      margin: revenue > 0 ? profit / revenue : null,
      invoiceCount: invoiceLines.length,
      costCoverage: (coverageNotesByJob.get(String(j[0]))?.size || duplicateCountByJob.get(String(j[0])))
        ? "incomplete" : "complete",
      costCoverageNotes: [
        ...(coverageNotesByJob.get(String(j[0])) ?? []),
        ...(duplicateCountByJob.get(String(j[0]))
          ? [`${duplicateCountByJob.get(String(j[0]))} duplicate row${duplicateCountByJob.get(String(j[0])) === 1 ? " was" : "s were"} ignored so nothing counted twice.`]
          : []),
      ],
      duplicateRowsIgnored: duplicateCountByJob.get(String(j[0])) || 0,
      invoices: invoiceLines,
      time: timeLines,
      expenses: expenseLines,
    });
  }
  // Most profitable first: the report surfaces the best jobs at the top.
  out.sort((a, b) => b.profit - a.profit);
  return out;
}

/**
 * Compute the per-client rollup from the same inputs. A client's revenue is
 * every visible invoice for that company, including invoices with no job
 * link; its cost is the time plus expenses on that client's jobs only.
 * Unlinked expenses have no company, so they are not attributed anywhere.
 */
export function computeClientProfit(args: {
  jobs: ProfitJob[];
  invoices: unknown[][];
  companyName: (companyId: string) => string;
  companyEntity: (companyId: string) => string;
  activeEntity: string;
  companyVisible: (companyId: string) => boolean;
}): ProfitClient[] {
  const revenueByCompany = new Map<string, number>();
  const invoiceCountByCompany = new Map<string, number>();
  const seenInvoiceIds = new Set<string>();
  for (const inv of args.invoices) {
    const invId = String(inv[0] ?? "");
    if (invId && seenInvoiceIds.has(invId)) continue;
    if (invId) seenInvoiceIds.add(invId);
    if (["draft", "void", "voided", "cancelled", "canceled"].includes(String(inv[8] || "").trim().toLowerCase())) continue;
    const companyId = companyIdFromMarker(inv[2]) || "";
    if (!companyId) continue;
    if (args.companyEntity(companyId) !== args.activeEntity) continue;
    revenueByCompany.set(
      companyId,
      (revenueByCompany.get(companyId) || 0) + (Number(inv[4]) || 0),
    );
    invoiceCountByCompany.set(companyId, (invoiceCountByCompany.get(companyId) || 0) + 1);
  }

  const costByCompany = new Map<string, number>();
  const jobsByCompany = new Map<string, number>();
  for (const job of args.jobs) {
    costByCompany.set(
      job.companyId,
      (costByCompany.get(job.companyId) || 0) + job.totalCost,
    );
    jobsByCompany.set(job.companyId, (jobsByCompany.get(job.companyId) || 0) + 1);
  }

  const companyIds = new Set<string>([
    ...revenueByCompany.keys(),
    ...costByCompany.keys(),
  ]);
  const out: ProfitClient[] = [];
  for (const companyId of companyIds) {
    if (!args.companyVisible(companyId)) continue;
    const revenue = revenueByCompany.get(companyId) || 0;
    const cost = costByCompany.get(companyId) || 0;
    const profit = revenue - cost;
    out.push({
      id: companyId,
      name: args.companyName(companyId),
      jobs: jobsByCompany.get(companyId) || 0,
      invoiceCount: invoiceCountByCompany.get(companyId) || 0,
      revenue,
      cost,
      profit,
      margin: revenue > 0 ? profit / revenue : null,
    });
  }
  out.sort((a, b) => b.profit - a.profit);
  return out;
}

/** Invoices and expenses with no job link, in the active entity. */
export function computeUnattributed(args: {
  invoices: unknown[][];
  expenses: unknown[][];
  companyEntity: (companyId: string) => string;
  activeEntity: string;
  visible: (row: unknown[], entityIndex: number) => boolean;
}): ProfitUnattributed {
  const out: ProfitUnattributed = {
    invoices: { count: 0, amount: 0 },
    expenses: { count: 0, amount: 0 },
  };
  const seenInv = new Set<string>();
  for (const inv of args.invoices) {
    const invId = String(inv[0] ?? "");
    if (invId && seenInv.has(invId)) continue;
    if (invId) seenInv.add(invId);
    if (["draft", "void", "voided", "cancelled", "canceled"].includes(String(inv[8] || "").trim().toLowerCase())) continue;
    const companyId = companyIdFromMarker(inv[2]) || "";
    if (companyId && args.companyEntity(companyId) !== args.activeEntity) continue;
    if (jobIdFromMarker(inv[13])) continue;
    out.invoices.count += 1;
    out.invoices.amount += Number(inv[4]) || 0;
  }
  const seenExp = new Set<string>();
  for (const e of args.expenses) {
    const expId = String(e[0] ?? "");
    if (expId && seenExp.has(expId)) continue;
    if (expId) seenExp.add(expId);
    if (["draft", "void", "voided", "cancelled", "canceled", "rejected"].includes(String(e[10] || "").trim().toLowerCase())) continue;
    if (!args.visible(e, 5)) continue;
    if (jobIdFromMarker(e[11])) continue;
    out.expenses.count += 1;
    out.expenses.amount += Number(e[3]) || 0;
  }
  return out;
}
