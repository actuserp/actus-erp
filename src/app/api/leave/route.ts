// Time off and leave (module 38, rank 38).
//
// The request flow reuses the existing approval workflow engine
// (src/lib/automation.ts), exactly like expense reports (module 24):
// submit creates one Pending approval request in
// workflows:approval-workflows, and creating it through
// handleAutomationEvent routes it like any other approval request: a
// task "Approve: ..." for the manager plus a notification, and a
// decision notice for the requester when it is decided.
//
// Chain: Draft -> submit -> Submitted (manager approval Pending)
//   -> manager approves -> Approved (balance decremented)
//   -> or manager rejects -> Rejected (balance untouched).
//
// Days count weekdays (Monday to Friday) from Start to End inclusive,
// computed server-side on submit so the stored Days always matches the
// dates. Approval decrements the matching hr:leave-balances row
// (Used += days, Remaining = Allowance - Used); the decrement happens
// only on approval, never on submit, so a pending request never spends
// balance. Submit refuses when the request would take the balance
// below zero.
//
// Leave does not change pay: nothing here touches payroll or posts a
// journal entry, and the panel says so plainly.

import { getDb } from "@/lib/db";
import { jsonResponse, localToday } from "@/lib/crm-server";
import { handleAutomationEvent } from "@/lib/automation";
import { businessDays, LEAVE_TYPES } from "@/lib/leave";
import {
  colIndex,
  insertSeedRow,
  nextSeedId,
  readSeedTable,
  updateSeedCell,
} from "@/lib/automation/store";

export const dynamic = "force-dynamic";

const REQUESTS_KEY = "hr:time-off-and-leave";
const BALANCES_KEY = "hr:leave-balances";
const TYPES_KEY = "hr:leave-types";
const APPROVALS_KEY = "workflows:approval-workflows";

export type LeaveStatus = "Draft" | "Submitted" | "Approved" | "Rejected" | "";

async function requestNumber(db: ReturnType<typeof getDb>, requestId: string): Promise<string | null> {
  const table = await readSeedTable(db, REQUESTS_KEY);
  if (!table) return null;
  const row = table.rows.find((r) => r.id === requestId);
  return row ? String(row.cells[1] ?? "") : null;
}

function approvalRequestText(requestNum: string): string {
  return "Time off " + requestNum + " - manager approval";
}

/** The open (Pending) approval request for one leave request, if any. */
async function openApproval(db: ReturnType<typeof getDb>, requestNum: string) {
  const table = await readSeedTable(db, APPROVALS_KEY);
  if (!table) return null;
  const iRequest = colIndex(table.cols, "Request");
  const iStatus = colIndex(table.cols, "Status");
  return (
    table.rows.find(
      (r) =>
        String(r.cells[iStatus + 1] ?? "") === "Pending" &&
        String(r.cells[iRequest + 1] ?? "") === approvalRequestText(requestNum)
    ) ?? null
  );
}

/** Create a Pending approval request and route it through the engine
 *  (approval task for the approver + notification), exactly as the
 *  seed-rows create route does for a Pending request row. */
async function createApproval(
  db: ReturnType<typeof getDb>,
  requestNum: string,
  approver: string,
  due: string
) {
  const table = await readSeedTable(db, APPROVALS_KEY);
  if (!table) throw new Error("Approval workflows table not found.");
  const id = await nextSeedId(db, APPROVALS_KEY, "ap");
  const cells = [id, approvalRequestText(requestNum), "Time off", approver, "Pending", due || localToday()];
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

/** The balance row for one employee and leave type, with its columns. */
async function balanceRow(db: ReturnType<typeof getDb>, employee: string, leaveType: string) {
  const table = await readSeedTable(db, BALANCES_KEY);
  if (!table) return null;
  const iEmployee = colIndex(table.cols, "Employee");
  const iType = colIndex(table.cols, "Leave type");
  const row = table.rows.find(
    (r) =>
      String(r.cells[iEmployee + 1] ?? "") === employee &&
      String(r.cells[iType + 1] ?? "") === leaveType
  );
  return row ? { table, row } : null;
}

export async function POST(request: Request) {
  const body = (await request.json()) as { action?: string; requestId?: string };
  if (typeof body.requestId !== "string" || !body.requestId) {
    return jsonResponse({ error: "requestId required" }, 400);
  }
  const db = getDb();
  const reqTable = await readSeedTable(db, REQUESTS_KEY);
  const reqRow = reqTable?.rows.find((r) => r.id === body.requestId);
  if (!reqRow) return jsonResponse({ error: "leave request not found" }, 404);
  const iEmployee = colIndex(reqTable!.cols, "Employee");
  const iType = colIndex(reqTable!.cols, "Leave type");
  const iStart = colIndex(reqTable!.cols, "Start");
  const iEnd = colIndex(reqTable!.cols, "End");
  const iDays = colIndex(reqTable!.cols, "Days");
  const iManager = colIndex(reqTable!.cols, "Manager");
  const iStatus = colIndex(reqTable!.cols, "Status");
  const status = String(reqRow.cells[iStatus + 1] ?? "") as LeaveStatus;
  const requestNum = String(reqRow.cells[1] ?? "");
  const employee = String(reqRow.cells[iEmployee + 1] ?? "");
  const leaveType = String(reqRow.cells[iType + 1] ?? "");
  const start = String(reqRow.cells[iStart + 1] ?? "");
  const end = String(reqRow.cells[iEnd + 1] ?? "");
  const manager = String(reqRow.cells[iManager + 1] ?? "");

  if (body.action === "submit") {
    // A freshly added row has a blank status; that is a Draft.
    if (status !== "Draft" && status !== "") {
      return jsonResponse({ error: "only a Draft request can be submitted (status is " + status + ")" }, 400);
    }
    if (!employee) return jsonResponse({ error: "request has no employee" }, 400);
    if (LEAVE_TYPES.indexOf(leaveType) === -1) {
      return jsonResponse({ error: "leave type must be Vacation, Sick, or Personal" }, 400);
    }
    if (!manager) return jsonResponse({ error: "request has no manager to approve it" }, 400);
    const days = businessDays(start, end);
    if (!(days > 0)) return jsonResponse({ error: "start and end dates must be a valid range with at least one weekday" }, 400);
    const balance = await balanceRow(db, employee, leaveType);
    if (!balance) return jsonResponse({ error: "no leave balance for " + employee + " (" + leaveType + ")" }, 400);
    const iAllowance = colIndex(balance.table.cols, "Allowance");
    const iUsed = colIndex(balance.table.cols, "Used");
    const allowance = Number(balance.row.cells[iAllowance + 1]) || 0;
    const used = Number(balance.row.cells[iUsed + 1]) || 0;
    if (allowance - used < days) {
      return jsonResponse({
        error:
          employee + " has only " + (allowance - used) + " " + leaveType + " days left, but this request needs " + days + ".",
      }, 400);
    }
    await updateSeedCell(db, REQUESTS_KEY, body.requestId, "Days", days);
    await updateSeedCell(db, REQUESTS_KEY, body.requestId, "Status", "Submitted");
    const approvalId = await createApproval(db, requestNum, manager, start);
    return jsonResponse({
      ok: true,
      requestId: body.requestId,
      status: "Submitted",
      days,
      approvalId,
      approver: manager,
      message: "Submitted to " + manager + " for approval (" + days + " weekdays).",
    });
  }

  if (body.action === "approve") {
    if (status !== "Submitted") {
      return jsonResponse({ error: "approval needs a Submitted request (status is " + status + ")" }, 400);
    }
    if (!manager) return jsonResponse({ error: "request has no manager to approve it" }, 400);
    const days = businessDays(start, end);
    if (!(days > 0)) return jsonResponse({ error: "start and end dates must be a valid range with at least one weekday" }, 400);
    const balance = await balanceRow(db, employee, leaveType);
    if (!balance) return jsonResponse({ error: "no leave balance for " + employee + " (" + leaveType + ")" }, 400);
    const iAllowance = colIndex(balance.table.cols, "Allowance");
    const iUsed = colIndex(balance.table.cols, "Used");
    const iRemaining = colIndex(balance.table.cols, "Remaining");
    const allowance = Number(balance.row.cells[iAllowance + 1]) || 0;
    const used = Number(balance.row.cells[iUsed + 1]) || 0;
    if (allowance - used < days) {
      return jsonResponse({
        error:
          employee + " has only " + (allowance - used) + " " + leaveType + " days left, but this request needs " + days + ".",
      }, 400);
    }
    const open = await openApproval(db, requestNum);
    if (open) await decideApproval(db, open.id, "Approved");
    await updateSeedCell(db, REQUESTS_KEY, body.requestId, "Days", days);
    await updateSeedCell(db, REQUESTS_KEY, body.requestId, "Status", "Approved");
    // Balance decrements on approval, and only on approval.
    await updateSeedCell(db, BALANCES_KEY, balance.row.id, "Used", used + days);
    await updateSeedCell(db, BALANCES_KEY, balance.row.id, "Remaining", allowance - used - days);
    return jsonResponse({
      ok: true,
      requestId: body.requestId,
      status: "Approved",
      days,
      remaining: allowance - used - days,
      message:
        "Approved by " + manager + ". " + employee + " used " + days + " " + leaveType + " days; " +
        (allowance - used - days) + " left.",
    });
  }

  if (body.action === "reject") {
    if (status !== "Submitted") {
      return jsonResponse({ error: "only a Submitted request can be rejected (status is " + status + ")" }, 400);
    }
    const open = await openApproval(db, requestNum);
    if (open) await decideApproval(db, open.id, "Rejected");
    await updateSeedCell(db, REQUESTS_KEY, body.requestId, "Status", "Rejected");
    return jsonResponse({
      ok: true,
      requestId: body.requestId,
      status: "Rejected",
      message: "Request rejected by " + (manager || "the manager") + "; the leave balance is untouched.",
    });
  }

  return jsonResponse({ error: "unknown action (submit, approve, reject)" }, 400);
}

// Read one request with its balance, or the leave types, for the smoke
// checks and any client that needs the numbers behind the panel.
export async function GET(request: Request) {
  const url = new URL(request.url);
  const requestId = url.searchParams.get("requestId");
  const db = getDb();
  if (requestId) {
    const reqTable = await readSeedTable(db, REQUESTS_KEY);
    const row = reqTable?.rows.find((r) => r.id === requestId);
    if (!row) return jsonResponse({ error: "leave request not found" }, 404);
    const iEmployee = colIndex(reqTable!.cols, "Employee");
    const iType = colIndex(reqTable!.cols, "Leave type");
    const balance = await balanceRow(db, String(row.cells[iEmployee + 1] ?? ""), String(row.cells[iType + 1] ?? ""));
    return jsonResponse({ ok: true, request: row.cells, balance: balance ? balance.row.cells : null });
  }
  const typesTable = await readSeedTable(db, TYPES_KEY);
  const balTable = await readSeedTable(db, BALANCES_KEY);
  return jsonResponse({
    ok: true,
    types: (typesTable?.rows ?? []).map((r) => r.cells),
    balances: (balTable?.rows ?? []).map((r) => r.cells),
  });
}
