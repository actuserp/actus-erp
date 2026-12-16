// Employee expense reports (module 24, rank 24).
//
// The approval chain reuses the existing approval workflow engine
// (src/lib/automation.ts): each stage is a row in
// workflows:approval-workflows, and creating one Pending (or flipping one
// to Approved/Rejected) through handleAutomationEvent routes it exactly
// like any other approval request: a task "Approve: ..." for the approver
// plus a notification, and a decision notice for the requester.
//
// Chain: Draft -> submit -> Submitted (manager approval Pending)
//   -> manager approves -> Manager approved (finance approval Pending)
//   -> finance approves -> Finance approved -> posted -> Posted.
// A rejection at either stage sets the report Rejected and posts nothing.
//
// Posting follows the seeded expense pattern (see the ex1..ex4 rows and
// their je17..je20 entries): one journal entry per report, a debit line
// per expense line to the line category's expense account, and a single
// credit to Business checking (code 1000) for the report total. Accounts
// are resolved BY CODE in the active entity's chart, never by hardcoded
// id: Entity 2's chart copies carry ids like "ac27-ent2", so a hardcoded
// Entity 1 id would post to the wrong entity's books. Every expense line
// also gets a row in accounting:expenses-and-receipts (Status Filed)
// linked to the new journal entry, exactly like the seeded expenses.
//
// Posting is all-or-nothing. planPosting validates every line and
// resolves every account BEFORE anything is written, and the header,
// journal lines, expenses-and-receipts rows and report status update
// then go in ONE Postgres transaction, so a failure leaves nothing
// behind. A negative line is rejected outright at submit and at finance
// approval (adjustments are not negative lines; a corrected report is
// the path). A report that already has a journal entry never posts
// again, and the finance approval request flips to Approved only AFTER
// the posting succeeds, so a failed approval leaves the request Pending
// and a retry posts exactly once.
//
// Mileage lines price distance at the configurable per-mile rate in
// hr:expense-settings ("Mileage rate per mile (USD)", default $0.67).
// Submitting recomputes each mileage line's amount (distance x rate,
// rounded to cents) and the report total from its lines, so the posted
// amounts are always the priced ones.

import { getDb, withDbTransaction } from "@/lib/db";
import { jsonResponse, localToday } from "@/lib/crm-server";
import { accountIdByCode, DEFAULT_ENTITY } from "@/lib/accounting";
import { handleAutomationEvent } from "@/lib/automation";
import {
  colIndex,
  insertSeedRow,
  nextSeedId,
  readSeedTable,
  updateSeedCell,
} from "@/lib/automation/store";
import { allocateJournalIds, withJournalLock } from "@/lib/journal-posting";
import { assertPeriodOpen, lockPeriodBusiness } from "@/lib/period-close";

export const dynamic = "force-dynamic";

const REPORTS_KEY = "hr:expense-reports";
const LINES_KEY = "hr:expense-lines";
const SETTINGS_KEY = "hr:expense-settings";
const APPROVALS_KEY = "workflows:approval-workflows";
const EXPENSES_KEY = "accounting:expenses-and-receipts";
const ENTRIES_KEY = "accounting:journal-entries";
const JOURNAL_LINES_KEY = "accounting:journal-lines";
const COA_KEY = "accounting:chart-of-accounts";

// Expense account code per line category. The seed posts vehicle costs
// (fuel, ex2) to Travel and meals (5800) too, so every report category
// shares that account today; split one out here if the chart gains a
// dedicated vehicle or lodging account.
const CATEGORY_ACCOUNT_CODE: Record<string, string> = {
  travel: "5800",
  meals: "5800",
  lodging: "5800",
  mileage: "5800",
};

const CASH_ACCOUNT_CODE = "1000"; // Business checking, per the seeded expense pattern

export type ExpenseStatus =
  | "Draft"
  | "Submitted"
  | "Manager approved"
  | "Finance approved"
  | "Posted"
  | "Rejected"
  | ""; // a freshly added row has a blank status; that is a Draft

function roundCents(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** The per-mile mileage rate, from hr:expense-settings (default $0.67). */
async function mileageRate(db: ReturnType<typeof getDb>): Promise<number> {
  const table = await readSeedTable(db, SETTINGS_KEY);
  if (table) {
    const iSetting = colIndex(table.cols, "Setting");
    const iValue = colIndex(table.cols, "Value");
    for (const row of table.rows) {
      if (String(row.cells[iSetting + 1] ?? "") === "Mileage rate per mile (USD)") {
        const rate = Number(row.cells[iValue + 1]);
        if (Number.isFinite(rate) && rate > 0) return rate;
      }
    }
  }
  return 0.67;
}

async function reportNumber(db: ReturnType<typeof getDb>, reportId: string): Promise<string | null> {
  const table = await readSeedTable(db, REPORTS_KEY);
  if (!table) return null;
  const row = table.rows.find((r) => r.id === reportId);
  return row ? String(row.cells[1] ?? "") : null;
}

async function reportLines(db: ReturnType<typeof getDb>, reportId: string) {
  const table = await readSeedTable(db, LINES_KEY);
  if (!table) return [];
  const iReport = colIndex(table.cols, "Report");
  const needle = "@sb:" + REPORTS_KEY + ":" + reportId;
  return table.rows.filter((r) => String(r.cells[iReport + 1] ?? "") === needle);
}

/** Recompute mileage amounts and the report total from its lines. */
async function recomputeTotals(db: ReturnType<typeof getDb>, reportId: string): Promise<{ total: number; rate: number }> {
  const rate = await mileageRate(db);
  const table = await readSeedTable(db, LINES_KEY);
  let total = 0;
  if (table) {
    const iCategory = colIndex(table.cols, "Category");
    const iAmount = colIndex(table.cols, "Amount");
    const iDistance = colIndex(table.cols, "Distance");
    for (const line of await reportLines(db, reportId)) {
      let amount = Number(line.cells[iAmount + 1]) || 0;
      if (String(line.cells[iCategory + 1] ?? "").toLowerCase() === "mileage") {
        const distance = Number(line.cells[iDistance + 1]) || 0;
        if (distance > 0) {
          amount = roundCents(distance * rate);
          await updateSeedCell(db, LINES_KEY, line.id, "Amount", amount);
        }
      }
      total += amount;
    }
  }
  total = roundCents(total);
  await updateSeedCell(db, REPORTS_KEY, reportId, "Total", total);
  return { total, rate };
}

function approvalRequestText(reportNum: string, total: number, stage: "manager" | "finance"): string {
  return "Expense report " + reportNum + " ($" + total.toFixed(2) + ") - " + stage + " approval";
}

/** The open (Pending) approval request for one report and stage, if any. */
async function openApproval(
  db: ReturnType<typeof getDb>,
  reportNum: string,
  stage: "manager" | "finance"
) {
  const table = await readSeedTable(db, APPROVALS_KEY);
  if (!table) return null;
  const iRequest = colIndex(table.cols, "Request");
  const iStatus = colIndex(table.cols, "Status");
  return (
    table.rows.find(
      (r) =>
        String(r.cells[iStatus + 1] ?? "") === "Pending" &&
        String(r.cells[iRequest + 1] ?? "").startsWith("Expense report " + reportNum) &&
        String(r.cells[iRequest + 1] ?? "").includes(stage + " approval")
    ) ?? null
  );
}

/** Create a Pending approval request and route it through the engine
 *  (approval task for the approver + notification), exactly as the
 *  seed-rows create route does for a Pending request row. */
async function createApproval(
  db: ReturnType<typeof getDb>,
  reportNum: string,
  total: number,
  stage: "manager" | "finance",
  approver: string
) {
  const table = await readSeedTable(db, APPROVALS_KEY);
  if (!table) throw new Error("Approval workflows table not found.");
  const id = await nextSeedId(db, APPROVALS_KEY, "ap");
  const cells = [id, approvalRequestText(reportNum, total, stage), "Expense", approver, "Pending", localToday()];
  await insertSeedRow(db, APPROVALS_KEY, id, cells);
  await handleAutomationEvent(db, { type: "seed_row.created", dbKey: APPROVALS_KEY, rowId: id, after: cells });
  return id;
}

/** Flip an approval request's Status through the engine, so the decision
 *  notifies the requester like any other approval decision. */
async function decideApproval(db: ReturnType<typeof getDb>, rowId: string, decision: "Approved" | "Rejected") {
  await updateSeedCell(db, APPROVALS_KEY, rowId, "Status", decision);
  await handleAutomationEvent(db, {
    type: "seed_row.updated",
    dbKey: APPROVALS_KEY,
    rowId,
    changedColumn: "Status",
    changedValue: decision,
  });
}

async function nextJournalNumber(db: ReturnType<typeof getDb>): Promise<number> {
  const table = await readSeedTable(db, ENTRIES_KEY);
  let max = 1058; // highest seeded JE number (JE-1058)
  if (table) {
    const iEntry = colIndex(table.cols, "Entry");
    for (const row of table.rows) {
      const m = /^JE-(\d+)$/.exec(String(row.cells[iEntry + 1] ?? ""));
      if (m) max = Math.max(max, parseInt(m[1], 10));
    }
  }
  return max + 1;
}

/** The first negative line on a report, if any. Negative lines are
 *  rejected at submit and at finance approval: adjustments are not
 *  negative lines; a corrected report is the path. */
async function negativeLine(db: ReturnType<typeof getDb>, reportId: string): Promise<{ title: string; amount: number } | null> {
  const table = await readSeedTable(db, LINES_KEY);
  if (!table) return null;
  const iAmount = colIndex(table.cols, "Amount");
  for (const line of await reportLines(db, reportId)) {
    const amount = roundCents(Number(line.cells[iAmount + 1]) || 0);
    if (amount < 0) return { title: String(line.cells[1] ?? ""), amount };
  }
  return null;
}

function negativeLineError(neg: { title: string; amount: number }): string {
  return (
    "Expense line '" +
    neg.title +
    "' is negative (" +
    neg.amount.toFixed(2) +
    "). Expense lines cannot be negative. Remove the line or file a corrected report."
  );
}

/** The journal entry already posted for a report, if any. */
async function postedJournalEntryId(db: ReturnType<typeof getDb>, reportId: string): Promise<string> {
  const table = await readSeedTable(db, REPORTS_KEY);
  if (!table) return "";
  const row = table.rows.find((r) => r.id === reportId);
  if (!row) return "";
  const iJe = colIndex(table.cols, "Journal entry");
  return iJe >= 0 ? String(row.cells[iJe + 1] ?? "") : "";
}

type PlannedDebit = {
  title: string;
  category: string;
  amount: number;
  accountId: string;
  accountLabel: string;
  date: string;
  project: string;
  department: string;
};

/** Validate every line and resolve every account BEFORE writing anything.
 *  Returns the debit lines to post plus the cash account. Throws a plain
 *  error on the first problem: a negative line, a missing account, a zero
 *  total, a line total that does not match the report total, or a report
 *  that is already posted. */
async function planPosting(
  db: ReturnType<typeof getDb>,
  reportId: string,
  reportNum: string,
  total: number
): Promise<{ debits: PlannedDebit[]; cashId: string; postedTotal: number }> {
  const alreadyPosted = await postedJournalEntryId(db, reportId);
  if (alreadyPosted) {
    throw new Error(
      "Expense report " + reportNum + " is already posted (journal entry " + alreadyPosted + "). It cannot be posted again."
    );
  }
  const neg = await negativeLine(db, reportId);
  if (neg) throw new Error(negativeLineError(neg));
  const coaTable = await readSeedTable(db, COA_KEY);
  if (!coaTable) throw new Error("Chart of accounts not found.");
  const coa = coaTable.rows.map((r) => r.cells as [string, string, string, string, number, string]);
  const cashId = accountIdByCode(coa, DEFAULT_ENTITY, CASH_ACCOUNT_CODE);
  if (!cashId) throw new Error("Cash account code " + CASH_ACCOUNT_CODE + " not found in the chart.");
  const linesTable = await readSeedTable(db, LINES_KEY);
  const iCategory = linesTable ? colIndex(linesTable.cols, "Category") : -1;
  const iAmount = linesTable ? colIndex(linesTable.cols, "Amount") : -1;
  const iDate = linesTable ? colIndex(linesTable.cols, "Date") : -1;
  const iProject = linesTable ? colIndex(linesTable.cols, "Project") : -1;
  const iDepartment = linesTable ? colIndex(linesTable.cols, "Department") : -1;
  const lines = await reportLines(db, reportId);
  if (!lines.length) throw new Error("Report has no expense lines to post.");
  const debits: PlannedDebit[] = [];
  let postedTotal = 0;
  for (const line of lines) {
    const category = String(line.cells[iCategory + 1] ?? "").toLowerCase();
    const amount = roundCents(Number(line.cells[iAmount + 1]) || 0);
    if (!(amount > 0)) continue; // a zero line posts nothing
    const code = CATEGORY_ACCOUNT_CODE[category] ?? "5800";
    const accountId = accountIdByCode(coa, DEFAULT_ENTITY, code);
    if (!accountId) throw new Error("Expense account code " + code + " not found in the chart.");
    const accountLabel = String(coa.find((c) => c[0] === accountId)?.[1] ?? code);
    debits.push({
      title: String(line.cells[1] ?? ""),
      category: String(line.cells[iCategory + 1] ?? ""),
      amount,
      accountId,
      accountLabel,
      date: String(line.cells[iDate + 1] ?? ""),
      project: String(line.cells[iProject + 1] ?? ""),
      department: String(line.cells[iDepartment + 1] ?? ""),
    });
    postedTotal = roundCents(postedTotal + amount);
  }
  if (!(postedTotal > 0)) throw new Error("Report total is zero; nothing to post.");
  if (Math.abs(postedTotal - total) > 0.005) throw new Error("Line total does not match the report total.");
  return { debits, cashId, postedTotal };
}

/** Post a finance-approved report to the books. One balanced journal
 *  entry for the whole report plus one expenses-and-receipts row per
 *  line, all linked to that entry. Accounts resolved by code. The
 *  header, journal lines, expenses-and-receipts rows and the report
 *  status update go in ONE Postgres transaction: a failure anywhere
 *  rolls everything back, so a failed approval never leaves a partial
 *  entry behind. All validation happens in planPosting, before the
 *  transaction opens. */
async function postToAccounting(
  db: ReturnType<typeof getDb>,
  reportId: string,
  reportNum: string,
  total: number
): Promise<{ entryId: string; entryNumber: string }> {
  return withJournalLock(() => postToAccountingLocked(db, reportId, reportNum, total));
}

async function postToAccountingLocked(
  db: ReturnType<typeof getDb>,
  reportId: string,
  reportNum: string,
  total: number
): Promise<{ entryId: string; entryNumber: string }> {
  const plan = await planPosting(db, reportId, reportNum, total);
  const today = localToday();
  let entryId = "";
  let entryNumber = "";
  await withDbTransaction(db, async (tx) => {
    db = tx;
    await lockPeriodBusiness(db, DEFAULT_ENTITY);
    await assertPeriodOpen(db, DEFAULT_ENTITY, today);
    const allocated = await allocateJournalIds(db, plan.debits.length + 1);
    entryNumber = allocated.entryNumber;
    entryId = allocated.entryId;
    let lineIdx = 0;
    await insertSeedRow(db, ENTRIES_KEY, entryId, [
      entryId,
      entryNumber,
      today,
      "Expense report " + reportNum + " posted",
      DEFAULT_ENTITY,
    ]);
    // Debit each line's expense account, then one credit to cash for the
    // total. Debits and credits both equal the report total, so the entry
    // balances by construction; validateJournalEntries at seed time and
    // scripts/check-accounting.mjs enforce it on the books.
    for (const debit of plan.debits) {
      const code = CATEGORY_ACCOUNT_CODE[debit.category.toLowerCase()] ?? "5800";
      const lineId = allocated.lineIds[lineIdx++];
      await insertSeedRow(db, JOURNAL_LINES_KEY, lineId, [
        lineId,
        entryNumber + " - " + code + " " + debit.accountLabel,
        entryId,
        debit.accountId,
        debit.amount,
        0,
        debit.title,
      ]);
    }
    const creditId = allocated.lineIds[lineIdx++];
    await insertSeedRow(db, JOURNAL_LINES_KEY, creditId, [
      creditId,
      entryNumber + " - " + CASH_ACCOUNT_CODE + " Business checking",
      entryId,
      plan.cashId,
      0,
      plan.postedTotal,
      "Expense report " + reportNum + " reimbursed",
    ]);
    // One expenses-and-receipts row per line, linked to the entry.
    const expTable = await readSeedTable(db, EXPENSES_KEY);
    const expCols = expTable ? expTable.cols.map((c) => c[0]) : [];
    for (const debit of plan.debits) {
      const cells: unknown[] = new Array(expCols.length + 1).fill("");
      const exId = await nextSeedId(db, EXPENSES_KEY, "ex");
      cells[0] = exId;
      const put = (label: string, value: unknown) => {
        const i = expCols.indexOf(label);
        if (i >= 0) cells[i + 1] = value;
      };
      put("Expense", debit.title);
      put("Category", debit.category);
      put("Amount", debit.amount);
      put("Date", debit.date || today);
      put("Entity", DEFAULT_ENTITY);
      put("Department", debit.department);
      put("Project", debit.project);
      put("Journal entry", entryId);
      put("Status", "Filed");
      await insertSeedRow(db, EXPENSES_KEY, exId, cells);
    }
    await updateSeedCell(db, REPORTS_KEY, reportId, "Status", "Posted");
    await updateSeedCell(db, REPORTS_KEY, reportId, "Journal entry", entryId);
    // Period recheck under the business lock before commit (F10).
    await assertPeriodOpen(db, DEFAULT_ENTITY, today);
  });
  return { entryId, entryNumber };
}

export async function POST(request: Request) {
  const body = (await request.json()) as { action?: string; reportId?: string; stage?: string };
  if (typeof body.reportId !== "string" || !body.reportId) {
    return jsonResponse({ error: "reportId required" }, 400);
  }
  const db = getDb();
  const reportTable = await readSeedTable(db, REPORTS_KEY);
  const reportRow = reportTable?.rows.find((r) => r.id === body.reportId);
  if (!reportRow) return jsonResponse({ error: "expense report not found" }, 404);
  const iManager = colIndex(reportTable!.cols, "Manager");
  const iFinance = colIndex(reportTable!.cols, "Finance approver");
  const iStatus = colIndex(reportTable!.cols, "Status");
  const status = String(reportRow.cells[iStatus + 1] ?? "") as ExpenseStatus;
  const reportNum = String(reportRow.cells[1] ?? "");
  const manager = String(reportRow.cells[iManager + 1] ?? "");
  const finance = String(reportRow.cells[iFinance + 1] ?? "");

  if (body.action === "submit") {
    // A freshly added row has a blank status; that is a Draft.
    if (status !== "Draft" && status !== "") return jsonResponse({ error: "only a Draft report can be submitted (status is " + status + ")" }, 400);
    const lines = await reportLines(db, body.reportId);
    if (!lines.length) return jsonResponse({ error: "report has no expense lines" }, 400);
    if (!manager) return jsonResponse({ error: "report has no manager to approve it" }, 400);
    const { total, rate } = await recomputeTotals(db, body.reportId);
    if (!(total > 0)) return jsonResponse({ error: "report total is zero" }, 400);
    const neg = await negativeLine(db, body.reportId);
    if (neg) return jsonResponse({ error: negativeLineError(neg) }, 400);
    await updateSeedCell(db, REPORTS_KEY, body.reportId, "Status", "Submitted");
    await updateSeedCell(db, REPORTS_KEY, body.reportId, "Submitted", localToday());
    const approvalId = await createApproval(db, reportNum, total, "manager", manager);
    return jsonResponse({
      ok: true,
      reportId: body.reportId,
      status: "Submitted",
      total,
      mileageRate: rate,
      approvalId,
      approver: manager,
      message: "Submitted to " + manager + " for approval.",
    });
  }

  if (body.action === "approve") {
    const stage = body.stage === "finance" ? "finance" : body.stage === "manager" ? "manager" : null;
    if (!stage) return jsonResponse({ error: "stage must be manager or finance" }, 400);
    if (stage === "manager" && status !== "Submitted") {
      return jsonResponse({ error: "manager approval needs a Submitted report (status is " + status + ")" }, 400);
    }
    if (stage === "finance" && status !== "Manager approved") {
      return jsonResponse({ error: "finance approval needs a Manager approved report (status is " + status + ")" }, 400);
    }
    const approver = stage === "manager" ? manager : finance;
    if (!approver) return jsonResponse({ error: "report has no " + stage + " approver" }, 400);
    const { total } = await recomputeTotals(db, body.reportId);
    const open = await openApproval(db, reportNum, stage);
    if (stage === "manager") {
      if (open) await decideApproval(db, open.id, "Approved");
      await updateSeedCell(db, REPORTS_KEY, body.reportId, "Status", "Manager approved");
      const approvalId = await createApproval(db, reportNum, total, "finance", finance);
      return jsonResponse({
        ok: true,
        reportId: body.reportId,
        status: "Manager approved",
        total,
        approvalId,
        approver: finance,
        message: "Manager approved; routed to " + finance + " (finance) for approval.",
      });
    }
    // Finance approval: post to the books, then mark Posted. The
    // approval request flips to Approved only AFTER the posting
    // succeeds, so a failed approval leaves the request Pending, the
    // report Manager approved, and nothing on the books; a retry then
    // posts exactly once, and a second attempt is refused by the
    // report's Journal entry link plus the status guard above. A
    // posting failure answers with the plain reason, not a bare 500,
    // so the panel can say why the approval did not post.
    let posted;
    try {
      posted = await postToAccounting(db, body.reportId, reportNum, total);
    } catch (err) {
      return jsonResponse({ error: err instanceof Error ? err.message : "Posting failed." }, 400);
    }
    if (open) await decideApproval(db, open.id, "Approved");
    return jsonResponse({
      ok: true,
      reportId: body.reportId,
      status: "Posted",
      total,
      journalEntryId: posted.entryId,
      journalEntryNumber: posted.entryNumber,
      message: "Finance approved; posted to the books as " + posted.entryNumber + ".",
    });
  }

  if (body.action === "reject") {
    if (status !== "Submitted" && status !== "Manager approved") {
      return jsonResponse({ error: "only a Submitted or Manager approved report can be rejected (status is " + status + ")" }, 400);
    }
    const stage: "manager" | "finance" = status === "Submitted" ? "manager" : "finance";
    const open = await openApproval(db, reportNum, stage);
    if (open) await decideApproval(db, open.id, "Rejected");
    await updateSeedCell(db, REPORTS_KEY, body.reportId, "Status", "Rejected");
    return jsonResponse({
      ok: true,
      reportId: body.reportId,
      status: "Rejected",
      message: "Report rejected by " + (stage === "manager" ? manager : finance) + "; nothing was posted.",
    });
  }

  return jsonResponse({ error: "unknown action (submit, approve, reject)" }, 400);
}

// Read one report with its lines and the current mileage rate, for the
// smoke checks and any client that needs the priced totals.
export async function GET(request: Request) {
  const url = new URL(request.url);
  const reportId = url.searchParams.get("reportId");
  const db = getDb();
  if (reportId) {
    const reportTable = await readSeedTable(db, REPORTS_KEY);
    const row = reportTable?.rows.find((r) => r.id === reportId);
    if (!row) return jsonResponse({ error: "expense report not found" }, 404);
    return jsonResponse({ ok: true, report: row.cells, lines: (await reportLines(db, reportId)).map((r) => r.cells), mileageRate: await mileageRate(db) });
  }
  const table = await readSeedTable(db, REPORTS_KEY);
  return jsonResponse({ ok: true, reports: (table?.rows ?? []).map((r) => r.cells), mileageRate: await mileageRate(db) });
}
