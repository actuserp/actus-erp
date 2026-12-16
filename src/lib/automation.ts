// Flow automation engine (v1, native).
//
// A rule is one row of workflows:automations: a human-readable name, a
// machine trigger code, a condition (JSON, may be empty), an action code,
// and a Status of On/Off. The engine evaluates a rule when its trigger
// fires and runs the action when the condition matches. Approval workflows
// are handled by a built-in flow below, not by editable rule rows, because
// the request rows themselves are the work items.
//
// How the engine is reached:
//   * Record events: the API routes call handleAutomationEvent() after a
//     CRM record or seeded row is created or updated, so every client
//     (table, board, panel, API) triggers the same rules.
//   * Time: GET or POST /api/automations/tick evaluates the time-based rules
//     (overdue invoices, low stock, the weekly digest). Vercel Cron calls
//     it on a schedule (CRON_SECRET guarded); the tick notifies once per
//     day per target.
//   * Manual: POST /api/automations/run runs one rule on demand ("Run now"
//     in the table), for testing and for catching up a missed run.
//   * Runs are logged in automation_runs; a rule's Last run and Runs cells
//     on its row are updated on every execution.
//
// Actions resolve to the native handlers in ./automation/actions.
// Automation is native only (Dec 9, 2026), with no outside server.

import { localToday } from "./crm-server";
import {
  alreadyRanToday,
  colIndex,
  insertSeedRow,
  listAutomationRuns,
  logAutomationRun,
  nextSeedId,
  readCrmRecord,
  readSeedTable,
  seedCell,
  updateSeedCell,
  type RunStatus,
} from "./automation/store";
import { resolveNativeAction, type ActionContext, type ActionResult } from "./automation/actions";
import type { ActusDb } from "./db";
import { ensureOutboxTables, processOutbox, scanOverdueInvoices } from "./event-outbox";


export type AutomationEvent = {
  type: "record.created" | "record.updated" | "seed_row.created" | "seed_row.updated" | "manual" | "tick";
  db?: string;
  dbKey?: string;
  rowId?: string;
  record?: Record<string, unknown>;
  before?: unknown;
  after?: unknown;
  changedColumn?: string;
  changedValue?: unknown;
  // Free-form context the action handlers use for their messages.
  note?: string;
  recordRef?: string;
  approver?: string;
  request?: string;
  due?: string;
  decision?: string;
  source?: "automation";
};

export type AutomationEffect = {
  kind: "record.patched" | "record.created" | "notification" | "task.created" | "log";
  db?: string;
  dbKey?: string;
  rowId?: string;
  patch?: Record<string, unknown>;
  message: string;
};

export type Rule = {
  id: string;
  name: string;
  whenText: string;
  actionText: string;
  status: string;
  trigger: string;
  condition: Record<string, unknown>;
  actionType: string;
  lastRun: string;
  runs: number;
};

export type RuleRunResult = {
  ok: boolean;
  ruleId: string;
  ruleName: string;
  status: RunStatus;
  message: string;
  effects: AutomationEffect[];
};

const AUTOMATIONS_KEY = "workflows:automations";
const APPROVALS_KEY = "workflows:approval-workflows";

export async function loadRules(db: ActusDb): Promise<Rule[]> {
  const table = await readSeedTable(db, AUTOMATIONS_KEY);
  if (!table) return [];
  const label = (name: string) => table.cols.findIndex((c) => c[0] === name);
  const iName = label("Automation");
  const iWhen = label("When");
  const iAction = label("Action");
  const iStatus = label("Status");
  const iTrigger = label("Trigger");
  const iCondition = label("Condition");
  const iActionType = label("Action type");
  const iLastRun = label("Last run");
  const iRuns = label("Runs");
  const rules: Rule[] = [];
  for (const row of table.rows) {
    const c = row.cells;
    let condition: Record<string, unknown> = {};
    const raw = iCondition >= 0 ? String(c[iCondition + 1] ?? "") : "";
    if (raw.trim()) {
      try {
        condition = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        condition = {};
      }
    }
    rules.push({
      id: String(row.id),
      name: iName >= 0 ? String(c[iName + 1] ?? "") : row.id,
      whenText: iWhen >= 0 ? String(c[iWhen + 1] ?? "") : "",
      actionText: iAction >= 0 ? String(c[iAction + 1] ?? "") : "",
      status: iStatus >= 0 ? String(c[iStatus + 1] ?? "") : "",
      trigger: iTrigger >= 0 ? String(c[iTrigger + 1] ?? "") : "",
      condition,
      actionType: iActionType >= 0 ? String(c[iActionType + 1] ?? "") : "",
      lastRun: iLastRun >= 0 ? String(c[iLastRun + 1] ?? "") : "",
      runs: iRuns >= 0 ? Number(c[iRuns + 1]) || 0 : 0,
    });
  }
  return rules;
}

async function bumpRuleRun(db: ActusDb, rule: Rule): Promise<void> {
  // Read the current count from the database, not from the rule object:
  // one tick can fire the same rule for several targets, and each bump
  // must add to the count the previous bump just wrote.
  const current = Number(await seedCell(db, AUTOMATIONS_KEY, rule.id, "Runs")) || 0;
  await updateSeedCell(db, AUTOMATIONS_KEY, rule.id, "Last run", localToday());
  await updateSeedCell(db, AUTOMATIONS_KEY, rule.id, "Runs", String(current + 1));
}

// Typed conditions (Batch C, ID 38): a rule condition may carry
// { conditions: [{ field, op, value }] } with typed comparisons
// against the test or live record, beside the legacy stage/weekday
// keys. previewRule evaluates without writing and names the exact
// writes the action would make, so a rule is checked on a test
// record before it is enabled.
export type TypedCondition = { field: string; op: string; value: unknown };
export function typedConditions(condition: Record<string, unknown>): TypedCondition[] {
  const raw = condition.conditions;
  if (!Array.isArray(raw)) return [];
  return raw.filter((c): c is TypedCondition =>
    !!c && typeof c === "object" && typeof (c as TypedCondition).field === "string" &&
    typeof (c as TypedCondition).op === "string");
}
export function evalTypedCondition(c: TypedCondition, record: Record<string, unknown>): boolean {
  const actual = record[c.field];
  const want = c.value;
  switch (c.op) {
    case "eq": return String(actual ?? "") === String(want ?? "");
    case "neq": return String(actual ?? "") !== String(want ?? "");
    case "gt": return Number(actual) > Number(want);
    case "gte": return Number(actual) >= Number(want);
    case "lt": return Number(actual) < Number(want);
    case "lte": return Number(actual) <= Number(want);
    case "contains": return String(actual ?? "").toLowerCase().includes(String(want ?? "").toLowerCase());
    case "in": return Array.isArray(want) && want.map(String).includes(String(actual ?? ""));
    case "empty": return actual === undefined || actual === null || actual === "";
    case "not-empty": return !(actual === undefined || actual === null || actual === "");
    default: return false;
  }
}
const ACTION_WRITES: Record<string, string[]> = {
  "assign.owner.round_robin": ["Update the record owner to the next person in rotation", "Add a notification for the new owner"],
  "create.invoice.draft": ["Create one draft invoice from the completed job", "Add a notification that the draft is ready"],
  "notify.manager": ["Add one notification for the manager"],
  "approval.route": ["Create an approval task for the approver", "Add a notification for the approver"],
  "approval.notify_requester": ["Add one notification with the approval decision"],
};
export function previewRule(
  rule: { name: string; trigger: string; condition: Record<string, unknown>; actionType: string },
  testRecord: Record<string, unknown>
) {
  const typed = typedConditions(rule.condition);
  const checks = typed.map((c) => ({
    field: c.field, op: c.op, value: c.value,
    actual: testRecord[c.field] ?? null, matches: evalTypedCondition(c, testRecord),
  }));
  const legacyOk = Object.keys(rule.condition).every((k) => k === "conditions" || k === "stage" || k === "weekday" || k === "hour");
  const matches = legacyOk && checks.every((c) => c.matches) &&
    (rule.condition.stage === undefined || String(testRecord.stage ?? "") === String(rule.condition.stage));
  return {
    rule: rule.name, trigger: rule.trigger, matches, checks,
    writes: matches ? (ACTION_WRITES[rule.actionType] ?? [`Run native action ${rule.actionType}`]) : [],
    note: matches
      ? "Preview only: nothing was written. Enabling the rule makes exactly these writes when the trigger fires."
      : "Preview only: the test record does not match, so enabling the rule writes nothing for it.",
  };
}

function conditionMatches(condition: Record<string, unknown>, event: AutomationEvent): boolean {
  const typed = typedConditions(condition);
  if (typed.length) {
    const record = ((event.after ?? event.record) ?? {}) as Record<string, unknown>;
    if (!typed.every((c) => evalTypedCondition(c, record))) return false;
  }
  for (const [key, want] of Object.entries(condition)) {
    if (key === "conditions") continue;
    if (key === "stage") {
      const after = (event.after ?? event.record) as Record<string, unknown> | null;
      if (!after || after.stage !== want) return false;
    } else if (key === "weekday") {
      if (new Date().getDay() !== Number(want)) return false;
    } else if (key === "hour") {
      // The tick runs on a cron schedule, not on a clock the user
      // controls, so the hour is a preference, not a gate: a Monday tick
      // runs the digest once that day.
      continue;
    } else {
      return false;
    }
  }
  return true;
}

// Does this rule's trigger match this event? Time-based triggers
// (invoice.overdue, stock.low sweep, contact.birthday, schedule.weekly)
// never match an event; the tick evaluates them.
function triggerMatches(rule: Rule, event: AutomationEvent): boolean {
  switch (rule.trigger) {
    case "lead.created": {
      if (event.db !== "deals") return false;
      const after = (event.after ?? event.record) as Record<string, unknown> | null;
      if (!after || after.stage !== "New lead") return false;
      if (event.type === "record.created") return true;
      if (event.type === "record.updated") {
        const before = (event.before ?? {}) as Record<string, unknown>;
        return before.stage !== "New lead";
      }
      return false;
    }
    case "deal.stage_changed": {
      if (event.type !== "record.updated" || event.db !== "deals") return false;
      const before = (event.before ?? {}) as Record<string, unknown>;
      const after = (event.after ?? {}) as Record<string, unknown>;
      return before.stage !== undefined && before.stage !== after.stage;
    }
    case "stock.low": {
      return (
        event.type === "seed_row.updated" &&
        event.dbKey === "purchasing:products-and-stock" &&
        event.changedColumn === "On hand"
      );
    }
    case "job.completed": {
      if (event.dbKey !== "projects:jobs") return false;
      if (event.type === "seed_row.updated") return event.changedColumn === "Status" && event.changedValue === "Complete";
      if (event.type === "seed_row.created") {
        const cells = (event.after ?? []) as unknown[];
        return String(cells[3] ?? "") === "Complete";
      }
      return false;
    }
    default:
      return false;
  }
}

async function executeAction(
  db: ActusDb,
  rule: { id: string; name: string },
  actionType: string,
  event: AutomationEvent,
  target: { db?: string; dbKey?: string; rowId?: string } | null
): Promise<ActionResult> {
  const ctx: ActionContext = { db, rule, event, target };
  const native = resolveNativeAction(actionType);
  if (!native) throw new Error("No handler for action '" + actionType + "'.");
  return native(ctx);
}

function targetOf(event: AutomationEvent): { db?: string; dbKey?: string; rowId?: string } | null {
  if (event.rowId) return { db: event.db, dbKey: event.dbKey, rowId: event.rowId };
  return null;
}

async function executeRule(
  db: ActusDb,
  rule: Rule,
  event: AutomationEvent,
  target: { db?: string; dbKey?: string; rowId?: string } | null
): Promise<RuleRunResult> {
  const targetKey = target?.rowId ?? target?.dbKey ?? "";
  try {
    const result = await executeAction(db, rule, rule.actionType, event, target);
    await logAutomationRun(db, {
      ruleId: rule.id,
      ruleName: rule.name,
      triggerEvent: event.type,
      status: result.ok ? "Done" : "Failed",
      detail: result.detail ?? result.message,
      target: targetKey || null,
    });
    if (result.ok) await bumpRuleRun(db, rule);
    return { ok: result.ok, ruleId: rule.id, ruleName: rule.name, status: result.ok ? "Done" : "Failed", message: result.message, effects: result.effects };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await logAutomationRun(db, {
      ruleId: rule.id,
      ruleName: rule.name,
      triggerEvent: event.type,
      status: "Failed",
      detail: message,
      target: targetKey || null,
    });
    return { ok: false, ruleId: rule.id, ruleName: rule.name, status: "Failed", message, effects: [] };
  }
}

// The main entry point. Called by the API routes after a successful write.
// Never throws: a broken rule must not break the user's save, and one
// rule's failure must not block the others.
export async function handleAutomationEvent(db: ActusDb, event: AutomationEvent): Promise<AutomationEffect[]> {
  if (event.source === "automation") return [];
  const effects: AutomationEffect[] = [];
  try {
    // Approval requests are their own flow (see below), not rule rows.
    if (event.dbKey === APPROVALS_KEY) {
      const runs = await handleApprovalEvent(db, event);
      for (const r of runs) effects.push(...r.effects);
    }
    // Hiring (rank 19): an applicant marked Hired becomes an employee.
    if (event.dbKey === HIRING_KEY) {
      effects.push(...await handleHireEvent(db, event));
    }
    const rules = (await loadRules(db)).filter((r) => r.status === "On");
    for (const rule of rules) {
      if (!triggerMatches(rule, event)) continue;
      if (!conditionMatches(rule.condition, event)) continue;
      // Stock-low needs its threshold check here: the event only says the
      // count changed, not that it fell below reorder.
      if (rule.trigger === "stock.low") {
        const table = await readSeedTable(db, "purchasing:products-and-stock");
        const row = table?.rows.find((r) => r.id === event.rowId);
        if (!row) continue;
        const onHand = Number(row.cells[3]);
        const reorderAt = Number(row.cells[4]);
        if (!(onHand < reorderAt)) continue;
        const product = String(row.cells[1]);
        const noted: AutomationEvent = {
          ...event,
          note: "Stock below reorder: " + product + " (" + onHand + " on hand, reorder at " + reorderAt + ")",
          recordRef: "@sb:purchasing:products-and-stock:" + row.id,
        };
        const run = await executeRule(db, rule, noted, targetOf(event));
        effects.push(...run.effects);
        continue;
      }
      const run = await executeRule(db, rule, event, targetOf(event));
      effects.push(...run.effects);
    }
  } catch (err) {
    console.error("[automation] event handling failed:", err instanceof Error ? err.message : String(err));
  }
  return effects;
}

// ---- Hiring (rank 19): an applicant marked Hired becomes an employee ----
// The hire itself is an ordinary Stage edit on hr:hiring-and-applicants,
// saved through /api/seed-rows/cell (table, board drag, or the panel's
// Mark as hired button), so this runs as an automation effect on the same
// seed_row.updated event the rank 20 onboarding hook listens to. The
// employee row copies name, role, contact and start date, and joins on
// the applicant's email: an employee with that email already means the
// hire was already recorded, so marking Hired twice never creates a
// second employee row. Department comes from the matching job posting
// when the applicant's role names one; otherwise HR assigns it during
// onboarding.
const HIRING_KEY = "hr:hiring-and-applicants";
const EMPLOYEES_KEY = "hr:employees";
const JOB_POSTINGS_KEY = "hr:job-postings";

async function handleHireEvent(db: ActusDb, event: AutomationEvent): Promise<AutomationEffect[]> {
  if (event.dbKey !== HIRING_KEY) return [];
  const isHiredUpdate =
    event.type === "seed_row.updated" && event.changedColumn === "Stage" && event.changedValue === "Hired";
  const isHiredCreate =
    event.type === "seed_row.created" &&
    Array.isArray(event.after) &&
    String((event.after as unknown[])[3] ?? "") === "Hired";
  if (!isHiredUpdate && !isHiredCreate) return [];
  const applicants = await readSeedTable(db, HIRING_KEY);
  const row = applicants?.rows.find((r) => r.id === event.rowId);
  if (!row) return [];
  const name = String(row.cells[1] ?? "");
  const role = String(row.cells[2] ?? "");
  if (!name) return [];
  const cellOf = (label: string) => {
    const i = applicants ? colIndex(applicants.cols, label) : -1;
    return i >= 0 ? String(row.cells[i + 1] ?? "") : "";
  };
  const email = cellOf("Email");
  const phone = cellOf("Phone");
  const employees = await readSeedTable(db, EMPLOYEES_KEY);
  if (!employees) return [];
  // Join on email: a hire whose email already has an employee row is a
  // duplicate (re-marking Hired, or a second application), not a new hire.
  if (email) {
    const eEmailIdx = colIndex(employees.cols, "Email");
    if (eEmailIdx >= 0) {
      const dup = employees.rows.some(
        (r) => String(r.cells[eEmailIdx + 1] ?? "").trim().toLowerCase() === email.trim().toLowerCase()
      );
      if (dup) {
        return [{ kind: "log", message: name + " is already an employee; no second employee row created." }];
      }
    }
  }
  const id = await nextSeedId(db, EMPLOYEES_KEY, "e");
  const cells: unknown[] = new Array(employees.cols.length + 1).fill("");
  cells[0] = id;
  const set = (label: string, value: unknown) => {
    const i = colIndex(employees.cols, label);
    if (i >= 0) cells[i + 1] = value ?? "";
  };
  set("Employee", name);
  set("Role", role);
  set("Started", localToday());
  set("Status", "Active");
  set("Email", email);
  set("Phone", phone);
  const postings = await readSeedTable(db, JOB_POSTINGS_KEY);
  if (postings && role) {
    const pTitle = colIndex(postings.cols, "Posting");
    const pDept = colIndex(postings.cols, "Department");
    const posting = pTitle >= 0 ? postings.rows.find((r) => String(r.cells[pTitle + 1] ?? "") === role) : undefined;
    if (posting && pDept >= 0) set("Department", String(posting.cells[pDept + 1] ?? ""));
  }
  await insertSeedRow(db, EMPLOYEES_KEY, id, cells);
  return [
    { kind: "record.created", dbKey: EMPLOYEES_KEY, rowId: id, message: name + " was hired and added to Employees." },
  ];
}

// ---- Approval workflows (built-in) ----
// A request becomes Pending (or is created Pending) -> route it: a task
// for the approver plus a notification. A decision (Approved/Rejected) ->
// notify and log. The request rows carry no requester field, so the
// decision notice goes to the notification feed, not a DM.
async function handleApprovalEvent(db: ActusDb, event: AutomationEvent): Promise<RuleRunResult[]> {
  const results: RuleRunResult[] = [];
  const table = await readSeedTable(db, APPROVALS_KEY);
  if (!table) return results;
  const row = event.rowId ? table.rows.find((r) => r.id === event.rowId) : null;
  if (!row) return results;
  const request = String(row.cells[1] ?? "");
  const approver = String(row.cells[3] ?? "");
  const status = String(row.cells[4] ?? "");
  const due = String(row.cells[5] ?? "");
  const ref = "@sb:" + APPROVALS_KEY + ":" + row.id;
  const run = async (
    actionType: string,
    ev: AutomationEvent,
    name: string
  ): Promise<RuleRunResult> => {
    try {
      const result = await executeAction(db, { id: "approval", name }, actionType, ev, { dbKey: APPROVALS_KEY, rowId: row.id });
      await logAutomationRun(db, {
        ruleId: "approval",
        ruleName: name,
        triggerEvent: ev.type,
        status: result.ok ? "Done" : "Failed",
        detail: result.detail ?? result.message,
        target: row.id,
      });
      return { ok: result.ok, ruleId: "approval", ruleName: name, status: result.ok ? "Done" : "Failed", message: result.message, effects: result.effects };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await logAutomationRun(db, { ruleId: "approval", ruleName: name, triggerEvent: ev.type, status: "Failed", detail: message, target: row.id });
      return { ok: false, ruleId: "approval", ruleName: name, status: "Failed", message, effects: [] };
    }
  };
  if (event.type === "seed_row.updated" && event.changedColumn === "Status") {
    if (event.changedValue === "Pending" && request && approver) {
      results.push(await run("approval.notify_approver", { ...event, approver, request, due, recordRef: ref }, "Approval routing"));
    } else if (event.changedValue === "Approved" || event.changedValue === "Rejected") {
      results.push(
        await run(
          "approval.notify_requester",
          { ...event, request, decision: String(event.changedValue), recordRef: ref },
          "Approval decision"
        )
      );
    }
  } else if (
    // A request filled in the other order: Status was set to Pending
    // while Request or Approver was still blank, so the Status flip
    // above had nothing to route. Filling the missing field on a
    // Pending request routes it now. Skipped when an open task for
    // this request already exists, so editing the request text on an
    // already-routed item does not re-notify.
    event.type === "seed_row.updated" &&
    (event.changedColumn === "Request" || event.changedColumn === "Approver") &&
    status === "Pending" &&
    request &&
    approver
  ) {
    const tasks = await readSeedTable(db, "projects:tasks");
    const title = "Approve: " + request;
    const alreadyRouted = tasks
      ? tasks.rows.some((r) => String(r.cells[1]) === title && String(r.cells[2]) !== "Done")
      : false;
    if (!alreadyRouted) {
      results.push(await run("approval.notify_approver", { ...event, approver, request, due, recordRef: ref }, "Approval routing"));
    }
  } else if (event.type === "seed_row.created" && status === "Pending" && request && approver) {
    results.push(await run("approval.notify_approver", { ...event, approver, request, due, recordRef: ref }, "Approval routing"));
  }
  return results;
}

// ---- Manual run ("Run now") ----
export async function runRuleNow(
  db: ActusDb,
  ruleId: string,
  target?: { db?: string; dbKey?: string; rowId?: string } | null
): Promise<RuleRunResult> {
  if (ruleId === "approval") {
    if (!target?.rowId) {
      return { ok: false, ruleId, ruleName: "Approval routing", status: "Failed", message: "Approval run needs a request row.", effects: [] };
    }
    const table = await readSeedTable(db, APPROVALS_KEY);
    const row = table?.rows.find((r) => r.id === target.rowId);
    if (!row) {
      return { ok: false, ruleId, ruleName: "Approval routing", status: "Failed", message: "Approval request not found.", effects: [] };
    }
    const status = String(row.cells[4] ?? "");
    if (status !== "Pending") {
      return { ok: true, ruleId, ruleName: "Approval routing", status: "Skipped", message: "Request is " + (status || "blank") + ", not Pending.", effects: [] };
    }
    const results = await handleApprovalEvent(db, {
      type: "seed_row.updated",
      dbKey: APPROVALS_KEY,
      rowId: row.id,
      changedColumn: "Status",
      changedValue: "Pending",
    });
    return results[0] ?? { ok: true, ruleId, ruleName: "Approval routing", status: "Done", message: "Approver notified.", effects: [] };
  }
  const rule = (await loadRules(db)).find((r) => r.id === ruleId);
  if (!rule) {
    return { ok: false, ruleId, ruleName: ruleId, status: "Failed", message: "Automation rule not found.", effects: [] };
  }
  if (rule.status !== "On") {
    await logAutomationRun(db, {
      ruleId: rule.id,
      ruleName: rule.name,
      triggerEvent: "manual",
      status: "Skipped",
      detail: "Rule is " + rule.status + ".",
      target: target?.rowId ?? null,
    });
    return { ok: false, ruleId: rule.id, ruleName: rule.name, status: "Skipped", message: "Rule is " + rule.status + ", so it did not run.", effects: [] };
  }
  const resolved = await resolveManualTarget(db, rule, target ?? null);
  if (!resolved) {
    await logAutomationRun(db, {
      ruleId: rule.id,
      ruleName: rule.name,
      triggerEvent: "manual",
      status: "Done",
      detail: "No matching record to run against.",
      target: null,
    });
    await bumpRuleRun(db, rule);
    return { ok: true, ruleId: rule.id, ruleName: rule.name, status: "Done", message: "No matching record to run against.", effects: [] };
  }
  const event: AutomationEvent = { type: "manual", ...resolved.event, note: resolved.note, recordRef: resolved.recordRef };
  return await executeRule(db, rule, event, resolved.target);
}

async function resolveManualTarget(
  db: ActusDb,
  rule: Rule,
  target: { db?: string; dbKey?: string; rowId?: string } | null
): Promise<{ event: Partial<AutomationEvent>; target: { db?: string; dbKey?: string; rowId?: string }; note?: string; recordRef?: string } | null> {
  switch (rule.actionType) {
    case "assign.owner.round_robin": {
      const deal = target?.rowId
        ? null
        : await latestDeal(db, "New lead");
      const rowId = target?.rowId ?? deal?.id;
      if (!rowId) return null;
      const rec = target?.rowId ? null : deal;
      const record = rec ?? (await readCrmRecord(db, "deals", rowId) as Record<string, unknown> | null);
      if (!record) return null;
      return { event: { db: "deals", rowId, record }, target: { db: "deals", rowId } };
    }
    case "create.invoice.draft": {
      const rowId = target?.rowId ?? (await latestDeal(db, "Won"))?.id;
      if (!rowId) return null;
      const record = await readCrmRecord(db, "deals", rowId) as Record<string, unknown> | null;
      if (!record) return null;
      return { event: { db: "deals", rowId, record }, target: { db: "deals", rowId } };
    }
    case "archive.job":
    case "send.review_request": {
      const jobs = await readSeedTable(db, "projects:jobs");
      const row = target?.rowId
        ? jobs?.rows.find((r) => r.id === target.rowId)
        : jobs?.rows.filter((r) => String(r.cells[3]) === "Complete").slice(-1)[0];
      if (!row) return null;
      return {
        event: { dbKey: "projects:jobs", rowId: row.id, after: row.cells },
        target: { dbKey: "projects:jobs", rowId: row.id },
      };
    }
    case "notify.manager": {
      if (target?.dbKey === "purchasing:products-and-stock" && target.rowId) {
        const table = await readSeedTable(db, "purchasing:products-and-stock");
        const row = table?.rows.find((r) => r.id === target.rowId);
        if (!row) return null;
        const onHand = Number(row.cells[3]);
        const reorderAt = Number(row.cells[4]);
        return {
          event: { dbKey: "purchasing:products-and-stock", rowId: row.id },
          target: { dbKey: "purchasing:products-and-stock", rowId: row.id },
          note: "Stock below reorder: " + String(row.cells[1]) + " (" + onHand + " on hand, reorder at " + reorderAt + ")",
          recordRef: "@sb:purchasing:products-and-stock:" + row.id,
        };
      }
      if (target?.dbKey === "accounting:invoices-and-payments" && target.rowId) {
        const table = await readSeedTable(db, "accounting:invoices-and-payments");
        const row = table?.rows.find((r) => r.id === target.rowId);
        if (!row) return null;
        return {
          event: { dbKey: "accounting:invoices-and-payments", rowId: row.id },
          target: { dbKey: "accounting:invoices-and-payments", rowId: row.id },
          note: "Invoice overdue: " + String(row.cells[1]),
          recordRef: "@sb:accounting:invoices-and-payments:" + row.id,
        };
      }
      return null;
    }
    case "send.email":
    case "send.digest":
      return { event: {}, target: { dbKey: AUTOMATIONS_KEY, rowId: rule.id } };
    default:
      return null;
  }
}

async function latestDeal(db: ActusDb, stage: string): Promise<{ id: string } | null> {
  const rows = await db.prepare("SELECT data FROM crm_records WHERE db = 'deals' ORDER BY position ASC").all() as { data: string }[];
  for (const r of rows) {
    const rec = JSON.parse(r.data) as Record<string, unknown>;
    if (rec.stage === stage) return { id: String(rec.id) };
  }
  return null;
}

// ---- Tick (time-based rules) ----
// Called by Vercel Cron through GET /api/automations/tick. Every
// time-based action is deduped to once per day per target, so repeated
// ticks are harmless.
export async function tickAutomations(db: ActusDb): Promise<RuleRunResult[]> {
  const results: RuleRunResult[] = [];
  // R05: the tick is the outbox clock. Overdue invoices enqueue
  // once per due revision, then a bounded dispatch claims pending
  // deliveries (including retries whose backoff has elapsed).
  try {
    await ensureOutboxTables(db);
    await scanOverdueInvoices(db);
    await processOutbox(db, { limit: 50, workerId: "automation-tick" });
  } catch (err) {
    console.error("[outbox] tick failed:", err instanceof Error ? err.message : String(err));
  }
  const rules = (await loadRules(db)).filter((r) => r.status === "On");
  const today = localToday();
  for (const rule of rules) {
    try {
      if (rule.trigger === "invoice.overdue") {
        const table = await readSeedTable(db, "accounting:invoices-and-payments");
        if (!table) continue;
        const dueIdx = table.cols.findIndex((c) => c[0] === "Due date");
        const statusIdx = table.cols.findIndex((c) => c[0] === "Status");
        for (const row of table.rows) {
          const due = String(row.cells[dueIdx + 1] ?? "");
          const status = String(row.cells[statusIdx + 1] ?? "");
          if (!due || due >= today) continue;
          if (status === "Paid" || status === "Draft") continue;
          if (await alreadyRanToday(db, rule.id, row.id)) continue;
          const event: AutomationEvent = {
            type: "tick",
            dbKey: "accounting:invoices-and-payments",
            rowId: row.id,
            note: "Invoice overdue: " + String(row.cells[1]) + " (due " + due + ", " + status.toLowerCase() + ")",
            recordRef: "@sb:accounting:invoices-and-payments:" + row.id,
          };
          const run = await executeRule(db, rule, event, { dbKey: "accounting:invoices-and-payments", rowId: row.id });
          results.push(run);
        }
      } else if (rule.trigger === "stock.low") {
        const table = await readSeedTable(db, "purchasing:products-and-stock");
        if (!table) continue;
        for (const row of table.rows) {
          const onHand = Number(row.cells[3]);
          const reorderAt = Number(row.cells[4]);
          if (!(onHand < reorderAt)) continue;
          if (await alreadyRanToday(db, rule.id, row.id)) continue;
          const event: AutomationEvent = {
            type: "tick",
            dbKey: "purchasing:products-and-stock",
            rowId: row.id,
            note: "Stock below reorder: " + String(row.cells[1]) + " (" + onHand + " on hand, reorder at " + reorderAt + ")",
            recordRef: "@sb:purchasing:products-and-stock:" + row.id,
          };
          const run = await executeRule(db, rule, event, { dbKey: "purchasing:products-and-stock", rowId: row.id });
          results.push(run);
        }
      } else if (rule.trigger === "contact.birthday") {
        // Contacts carry no birthday field, so this trigger can never match
        // today. If a birthday column is added later, the tick should scan
        // it here the same way the invoice and stock scans work.
        continue;
      } else if (rule.trigger === "schedule.weekly") {
        const weekday = typeof rule.condition.weekday === "number" ? rule.condition.weekday : 1;
        if (new Date().getDay() !== weekday) continue;
        if (await alreadyRanToday(db, rule.id, "weekly")) continue;
        const event: AutomationEvent = { type: "tick", note: "Weekly capacity digest" };
        const run = await executeRule(db, rule, event, { dbKey: AUTOMATIONS_KEY, rowId: rule.id });
        results.push(run);
      }
    } catch (err) {
      console.error("[automation] tick failed for rule " + rule.id + ":", err instanceof Error ? err.message : String(err));
    }
  }
  return results;
}

export async function getAutomationRuns(db: ActusDb, limit = 50): Promise<Record<string, unknown>[]> {
  return await listAutomationRuns(db, limit);
}
