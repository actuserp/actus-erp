// Constraint finder rules engine (Dec 10, 2026; Batch B Dec 14, 2026,
// scorecard IDs 21 to 30).
//
// The supply/demand triage, as rules over the ERP's own data. Batch B
// makes the diagnosis trustworthy on a real small business:
//
//   - Stage meanings (ID 22): every local stage or status maps to a
//     stable meaning, open, committed, completed, or cancelled.
//     Built-in synonyms mean Qualified and Discovery read the same,
//     Confirmed counts as committed load, and Cancelled is excluded.
//     A business can override any mapping per business, the mapping
//     is carried across an option rename, and an unmapped stage is
//     flagged and left out instead of guessed.
//   - Capacity (ID 24): booked hours against available hours, per
//     person and in total, sits beside committed order load before
//     anyone is told to go find more leads.
//   - Honest verdicts (IDs 21, 25, 26, 27): competing supply and
//     demand scores are shown, tied evidence reads mixed, thin or
//     tiny evidence reads insufficient, and a failed source feed
//     withholds the verdict. Confidence follows sample size,
//     materiality, lateness, freshness, and unmapped stages. The
//     bottleneck always comes from the winning side.
//   - Follow-through (IDs 28, 29, 30; R04): the limiting step ranks
//     blocked and waiting work only, lexicographically by overdue
//     jobs affected, oldest overdue, eligible labor, then stable
//     id. The old additive score is retired and history is context
//     only. Profit unlocked is
//     estimated from incremental jobs capped by demand and spare
//     capacity, and a suggestion becomes an experiment with an
//     owner, a target, a review date, and a retained baseline.
//
// The engine stays two layers so the rules test without a database:
// loadConstraintInput reads the databases, analyzeConstraintInput is
// pure over the loaded rows plus an as-of date. Dates are YYYY-MM-DD
// strings and compare lexicographically. Money is formatted with a
// plain dollar sign, the same as the rest of the app. No em dashes
// in user-facing copy.

import type { ActusDb } from "./db";
import { getDbRows } from "./saved-search";
import { localToday } from "./crm-server";
import { normalizeEntityTag } from "./company-access";
import {
  countCategories,
  loadCategorizedProcesses,
  processesOnSide,
  type CategorizedProcess,
  type CategoryCounts,
} from "./process-categories";
import {
  loadWorkQueue,
  rankConstraintCandidates,
  type ConstraintCandidate,
  type ConstraintRanking,
  type WorkQueueProjection,
} from "./work-queue";
import { listProcessUsers, type ProcessUser } from "./process-execution";

export type { ConstraintCandidate, ConstraintRanking };

// ---------------------------------------------------------------------------
// Stage meanings (ID 22)
// ---------------------------------------------------------------------------

export type StageMeaning = "open" | "committed" | "completed" | "cancelled";
export type ConstraintSource = "deals" | "quotes" | "orders" | "invoices" | "tickets" | "tasks";

export type StageMapping = {
  source: ConstraintSource;
  stage: string;
  meaning: StageMeaning;
};

export type ResolvedStage = {
  source: ConstraintSource;
  stage: string;
  meaning: StageMeaning | null;
  origin: "explicit" | "default" | "unmapped";
  count: number;
};

export function stageKey(stage: string): string {
  return stage.trim().toLowerCase().replace(/[\s_-]+/g, " ");
}

// Built-in synonyms per source. A stage the business renamed to a
// plain synonym keeps its meaning with no setup; anything else is
// unmapped until the business maps it once, and that mapping then
// follows the stage across later renames.
const DEFAULT_MEANINGS: Record<ConstraintSource, Record<string, StageMeaning>> = {
  deals: {
    "new lead": "open", lead: "open", prospect: "open", contacted: "open",
    qualified: "open", discovery: "open", "discovery call": "open",
    proposal: "open", negotiation: "open", "in conversation": "open",
    "follow up": "open", open: "open", working: "open",
    won: "committed", "closed won": "committed", signed: "committed",
    completed: "completed", delivered: "completed", closed: "completed",
    lost: "cancelled", "closed lost": "cancelled", cancelled: "cancelled",
    canceled: "cancelled", dead: "cancelled", disqualified: "cancelled",
  },
  quotes: {
    draft: "open", sent: "open", pending: "open", open: "open",
    "awaiting reply": "open", viewed: "open",
    accepted: "committed", approved: "committed", signed: "committed", won: "committed",
    completed: "completed", invoiced: "completed",
    declined: "cancelled", rejected: "cancelled", expired: "cancelled",
    cancelled: "cancelled", canceled: "cancelled", lost: "cancelled", void: "cancelled",
  },
  orders: {
    new: "open", pending: "open", quoted: "open", draft: "open", open: "open",
    confirmed: "committed", "in production": "committed", "awaiting parts": "committed",
    "in progress": "committed", scheduled: "committed", "to fulfill": "committed",
    "in fulfilment": "committed", "in fulfillment": "committed", production: "committed",
    delivered: "completed", fulfilled: "completed", shipped: "completed",
    complete: "completed", completed: "completed", done: "completed", closed: "completed",
    cancelled: "cancelled", canceled: "cancelled", refunded: "cancelled",
    void: "cancelled", returned: "cancelled",
  },
  invoices: {
    draft: "open", sent: "committed", "partially paid": "committed",
    overdue: "committed", open: "committed", unpaid: "committed",
    paid: "completed", completed: "completed", closed: "completed",
    void: "cancelled", cancelled: "cancelled", canceled: "cancelled",
    "written off": "cancelled",
  },
  tickets: {
    new: "open", open: "open", "in progress": "open", waiting: "open",
    "awaiting reply": "open", escalated: "open",
    scheduled: "committed", assigned: "committed",
    resolved: "completed", closed: "completed", done: "completed",
    complete: "completed", completed: "completed",
    cancelled: "cancelled", canceled: "cancelled", duplicate: "cancelled",
  },
  tasks: {
    "to do": "open", todo: "open", open: "open", backlog: "open", planned: "open",
    "in progress": "committed", scheduled: "committed", doing: "committed",
    done: "completed", complete: "completed", completed: "completed", closed: "completed",
    cancelled: "cancelled", canceled: "cancelled",
  },
};

export function defaultStageMeaning(source: ConstraintSource, stage: string): StageMeaning | null {
  if (stage.trim() === "") return null;
  return DEFAULT_MEANINGS[source][stageKey(stage)] ?? null;
}

// ---------------------------------------------------------------------------
// Input rows (plain values, resolved by column label)
// ---------------------------------------------------------------------------

export type ConstraintDeal = { stage: string; value: number; next: string; created?: string; owner?: string };
export type ConstraintQuote = { status: string; total: number; date?: string; service?: string };
export type ConstraintOrder = { status: string; due: string; total: number; hours?: number; team?: string };
export type ConstraintInvoice = { status: string; due: string; owed: number };
export type ConstraintTicket = { status: string; priority: string; due: string };
export type ConstraintTask = { status: string; due: string; title?: string; assignee?: string; hours?: number };
export type CapacityRow = {
  person: string; team?: string; bookedHours: number; availableHours: number; week?: string;
  /** A10 approved leave and planned commitments for the week.
   *  Absent means none recorded; null means unknown. */
  leaveHours?: number | null;
  committedHours?: number | null;
};
export type JobMargin = { revenue: number; cost: number; margin: number; hours?: number };

export type SourceStatus = {
  source: string;
  status: "ok" | "missing" | "error";
  count: number;
  lastUpdated: string;
  detail: string;
};

// F1 (Dec 16 review): freshness is judged per material input, never
// from the newest feed. A fresh ticket feed cannot make year-old
// orders look current, a blank date is unknown (not fresh), a
// future date is a data problem (not negative age), and a confirmed
// empty feed is different from a missing or failed one.
export type SourceFreshnessState =
  | "current" | "outdated" | "unknown" | "future" | "missing" | "error" | "empty";
export type SourceFreshness = {
  source: string;
  label: string;
  state: SourceFreshnessState;
  status: "ok" | "missing" | "error" | "unreported";
  count: number;
  lastUpdated: string;
  ageDays: number | null;
  material: boolean;
  capsConfidence: boolean;
  detail: string;
  fix: string;
};

export type ProfitScenario = {
  id: "supply" | "demand";
  label: string;
  amount: number | null;
  incrementalJobs: number;
  contributionPerJob: number | null;
  addedHours: number | null;
  demandCeilingJobs: number | null;
  changeCost: number;
  cappedBy: string;
  detail: string;
  assumptions: string[];
};

export type ExperimentSummary = {
  id: string;
  title: string;
  side: string;
  bottleneckStage: string;
  owner: string;
  targetMetric: string;
  targetValue: number;
  baselineValue: number;
  baselineDetail: string;
  status: string;
  reviewDate: string;
  intervention: string;
  resultValue: number | null;
  resultNote: string;
  createdBy: string;
  createdAt: string;
  completedAt: string;
};

export type VerdictOverride = {
  id: string;
  verdict: string;
  cause: string;
  evidence: string;
  reviewDate: string;
  owner: string;
  createdBy: string;
  createdAt: string;
};

export type ConstraintOptions = {
  windowDays?: number;
  targetWins?: number;
  changeCost?: number;
  extraCapacityHours?: number;
};

export type ConstraintInput = {
  deals: ConstraintDeal[];
  quotes: ConstraintQuote[];
  orders: ConstraintOrder[];
  invoices: ConstraintInvoice[];
  tickets: ConstraintTicket[];
  tasks: ConstraintTask[];
  processes?: CategorizedProcess[];
  capacity?: CapacityRow[];
  jobs?: JobMargin[];
  stageMeanings?: StageMapping[];
  sourceStatus?: SourceStatus[];
  experiments?: ExperimentSummary[];
  override?: VerdictOverride | null;
  options?: ConstraintOptions;
  /** R03 projection, loaded server-side by analyzeConstraints. */
  workQueue?: WorkQueueProjection;
  workQueueUsers?: ProcessUser[];
};

export const EMPTY_INPUT: ConstraintInput = {
  deals: [],
  quotes: [],
  orders: [],
  invoices: [],
  tickets: [],
  tasks: [],
};

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

export type ConstraintSide = "supply" | "demand";
export type ConstraintVerdict = ConstraintSide | "mixed" | "insufficient";

export type ConstraintSignal = {
  id: string;
  label: string;
  side: ConstraintSide;
  detail: string;
  weight: 1 | 2 | 3;
  // Effective score after materiality and sample scaling. The
  // competing side scores are sums of these.
  score: number;
  count: number;
  amount: number;
};

export type FunnelStageKey = "lead-gen" | "conversion" | "fulfilment" | "collection" | "support";

export type FunnelStage = {
  stage: FunnelStageKey;
  label: string;
  measured: string;
  detail: string;
  health: "good" | "weak" | "unknown";
};

export type ConstraintPrescription = {
  title: string;
  detail: string;
  side: ConstraintSide;
};

export type ConstraintAnalysis = {
  verdict: ConstraintVerdict;
  // The owner's confirmed cause when one is recorded; the computed
  // verdict stays visible beside it.
  confirmedVerdict: string;
  verdictReason: string;
  confidence: "high" | "medium" | "low";
  confidenceReasons: string[];
  measuredAt: string;
  scores: { supply: number; demand: number };
  signals: ConstraintSignal[];
  funnel: FunnelStage[];
  bottleneck: { stage: FunnelStageKey; label: string; detail: string } | null;
  prescriptions: ConstraintPrescription[];
  constrainedProcesses: CategorizedProcess[];
  operationsProcesses: CategorizedProcess[];
  categoryCounts: CategoryCounts;
  coverage: { deals: number; quotes: number; orders: number; invoices: number; tickets: number; tasks: number };
  evidence: {
    sampleSize: number;
    materialAmount: number;
    // Age in days of the OLDEST material dated input (F1). The
    // newest feed no longer stands in for the rest.
    freshnessDays: number | null;
    sourceFreshness: SourceFreshness[];
    confidenceCap: "high" | "medium" | "low";
    unmappedCount: number;
    unmappedShare: number;
    notes: string[];
  };
  stageMeanings: ResolvedStage[];
  unmappedStages: ResolvedStage[];
  capacity: {
    bookedHours: number;
    availableHours: number;
    leaveHours: number;
    plannedCommitmentHours: number;
    netAvailableHours: number;
    spareHours: number;
    // Null only when net capacity is zero, where a booked share has
    // no denominator. That case is carried explicitly below instead
    // of reading as 0 percent: overloaded is true when booked hours
    // remain against zero net capacity (leave or planned commitments
    // consumed everything), and outstandingBookedHours is that load.
    utilization: number | null;
    overloaded: boolean;
    outstandingBookedHours: number;
    committedOrders: number;
    committedValue: number;
    committedHours: number | null;
    people: {
      person: string; team: string; bookedHours: number; availableHours: number;
      leaveHours: number; plannedCommitmentHours: number; netAvailableHours: number;
      utilization: number | null;
      overloaded: boolean;
      outstandingBookedHours: number;
    }[];
    confidence: "high" | "medium" | "low";
    confidenceReasons: string[];
    status: "ok" | "missing";
    detail: string;
  };
  conversion: {
    windowDays: number;
    decided: number;
    accepted: number;
    rate: number | null;
    baselineDecided: number;
    baselineRate: number | null;
    targetWins: number;
    winsInWindow: number;
    dated: boolean;
    byService: { service: string; decided: number; accepted: number; rate: number | null }[];
    detail: string;
  };
  profitUnlocked: {
    // Null when no single headline is defensible: insufficient
    // evidence (F2), mixed evidence (see scenarios), or a supply
    // model with no explicit capacity change entered.
    amount: number | null;
    incrementalJobs: number;
    contributionPerJob: number | null;
    addedHours: number | null;
    demandCeilingJobs: number | null;
    cappedBy: string;
    changeCost: number;
    detail: string;
    assumptions: string[];
    scenarios: ProfitScenario[];
  };
  limitingStep: {
    title: string;
    href: string;
    queuedHours: number;
    overdueCount: number;
    detail: string;
    candidateId: string;
    evidence: ConstraintCandidate["evidence"] | null;
  } | null;
  /** R04 drilldown: ranked blocked/waiting candidates, the winner
   *  (null on mixed, stale, or insufficient evidence), and the
   *  queue revision the ranking was read from. */
  constraintRanking: ConstraintRanking;
  workQueue: {
    revision: string;
    generatedAt: string;
    summary: WorkQueueProjection["summary"] | null;
  };
  owner: string;
  experiment: ExperimentSummary | null;
  experiments: ExperimentSummary[];
  override: VerdictOverride | null;
  sourceStatus: SourceStatus[];
  dashboard: {
    limitingGrowth: string;
    evidence: string;
    process: string;
    profitUnlocked: string;
    owner: string;
    interventionResult: string;
  };
};

function isPast(date: string, asOf: string): boolean {
  return date !== "" && date < asOf;
}

function daysBetween(from: string, to: string): number {
  const ms = Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z");
  return Number.isFinite(ms) ? Math.round(ms / 86400000) : 0;
}

function daysLate(due: string, asOf: string): number {
  return Math.max(0, daysBetween(due, asOf));
}

function addDays(date: string, days: number): string {
  const d = new Date(Date.parse(date + "T00:00:00Z") + days * 86400000);
  return d.toISOString().slice(0, 10);
}

function money(n: number): string {
  return "$" + Math.round(n).toLocaleString("en-US");
}

function num(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v.replace(/[$,]/g, "").replace(/\s*(hrs?|hours?)\s*$/i, ""));
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : v == null ? "" : String(v);
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

// Materiality and sample scaling (ID 26): one tiny item cannot carry
// a high-confidence verdict on its own.
function materialityScale(amount: number): number {
  if (amount <= 0) return 0.5;
  if (amount < 50) return 0.15;
  if (amount < 250) return 0.4;
  if (amount < 1000) return 0.7;
  return 1;
}

function countScale(count: number): number {
  if (count <= 1) return 0.8;
  if (count === 2) return 0.9;
  return 1;
}

// ---------------------------------------------------------------------------
// Loading: read the sources through getDbRows, resolving columns by
// label so a column reorder does not break the engine. A database
// that does not exist reads as missing, a read that throws reads as
// error, and neither is silently folded into zero activity (ID 27).
// Rows carry an Entity value where the database has one; when an
// entity label is given, rows for another entity are left out.
// ---------------------------------------------------------------------------

type LoadedSource = { rows: Record<string, unknown>[]; status: SourceStatus };

async function rowsByLabel(
  db: ActusDb,
  source: string,
  dbKey: string,
  entityLabel: string | null
): Promise<LoadedSource> {
  let data: Awaited<ReturnType<typeof getDbRows>>;
  try {
    data = await getDbRows(db, dbKey);
  } catch (err) {
    return {
      rows: [],
      status: {
        source,
        status: "error",
        count: 0,
        lastUpdated: "",
        detail: `Reading ${source} failed: ${err instanceof Error ? err.message : "unknown error"}`,
      },
    };
  }
  if (!data) {
    return {
      rows: [],
      status: { source, status: "missing", count: 0, lastUpdated: "", detail: `No ${source} database in this business yet.` },
    };
  }
  const byLabel = new Map<string, string>();
  for (const c of data.cols) byLabel.set(c.label, c.id);
  const entityCol = byLabel.get("Entity");
  const out: Record<string, unknown>[] = [];
  const includedIds: string[] = [];
  for (const row of data.rows) {
    // Audit F18: a blank Entity cell is unassigned, and unassigned
    // reads as the default business everywhere else in the app
    // (normalizeEntityTag), so it counts for that business only.
    // Before this, blank rows counted for every business, and a
    // business with no rows of its own still got a verdict built
    // from another business's unassigned work.
    if (entityLabel && entityCol) {
      if (normalizeEntityTag(row.values[entityCol]) !== entityLabel) continue;
    }
    const values: Record<string, unknown> = {};
    for (const [label, id] of byLabel) values[label] = row.values[id] ?? "";
    out.push(values);
    includedIds.push(row.id);
  }
  // Freshness reads only the rows this business actually included.
  // No included rows means no timestamp: another business editing
  // its rows must not move this business's age or verdict.
  let lastUpdated = "";
  if (includedIds.length > 0) {
    try {
      const placeholders = includedIds.map(() => "?").join(", ");
      const meta = (await db
        .prepare(
          "SELECT MAX(updated_at) AS m FROM record_meta WHERE db_key = ? AND row_id IN (" +
            placeholders +
            ")"
        )
        .get(dbKey, ...includedIds)) as { m: string | null } | undefined;
      lastUpdated = str(meta?.m).slice(0, 10);
    } catch {
      lastUpdated = "";
    }
  }
  return {
    rows: out,
    status: {
      source,
      status: "ok",
      count: out.length,
      lastUpdated,
      detail: out.length === 0 ? `${source} read fine and holds no rows for this business.` : `${source} read fine.`,
    },
  };
}

function firstStr(r: Record<string, unknown>, labels: string[]): string {
  for (const label of labels) {
    const v = str(r[label]).trim();
    if (v !== "") return v;
  }
  return "";
}

function firstNum(r: Record<string, unknown>, labels: string[]): number {
  for (const label of labels) {
    if (r[label] !== undefined && str(r[label]).trim() !== "") return num(r[label]);
  }
  return 0;
}

/** Approved leave hours for one person in the week containing the
 *  given date (or the current week). Eight hours per leave day,
 *  allocated by working days (Monday to Friday) inside each week,
 *  matching how the leave submission route counts Days with
 *  businessDays: a Friday to Monday request is two days, eight
 *  hours in each week, never calendar prorated across the weekend.
 *  Pending or denied requests never subtract capacity. */
export function approvedLeaveHoursForWeek(
  rows: Record<string, unknown>[], person: string, week = "", today = new Date().toISOString().slice(0, 10),
): number {
  const anchor = /^\d{4}-\d{2}-\d{2}/.test(week) ? week.slice(0, 10) : today;
  const monday = new Date(anchor + "T00:00:00Z");
  if (!Number.isFinite(monday.getTime())) return 0;
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
  const weekStart = monday.getTime();
  const weekEnd = weekStart + 7 * 86400000;
  let hours = 0;
  for (const r of rows) {
    const employee = firstStr(r, ["Employee", "Person", "Name"]);
    if (employee.trim().toLowerCase() !== person.trim().toLowerCase()) continue;
    if (!/^(approved|confirmed)$/i.test(firstStr(r, ["Status"]).trim())) continue;
    const start = Date.parse(firstStr(r, ["Start", "Start date"]).slice(0, 10) + "T00:00:00Z");
    const endRaw = firstStr(r, ["End", "End date"]).slice(0, 10);
    const end = Date.parse((endRaw || firstStr(r, ["Start", "Start date"]).slice(0, 10)) + "T00:00:00Z") + 86400000;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const workingDays = (from: number, to: number): number => {
      let count = 0;
      for (let t = from; t < to; t += 86400000) {
        const dow = new Date(t).getUTCDay();
        if (dow >= 1 && dow <= 5) count += 1;
      }
      return count;
    };
    const overlapDays = workingDays(Math.max(start, weekStart), Math.min(end, weekEnd));
    if (!overlapDays) continue;
    const days = firstNum(r, ["Days", "Leave days"]);
    const totalWorkingDays = workingDays(start, end);
    // Days is the business-day count recorded at submission; scale
    // it by this week's share of the request's working days. With
    // no recorded Days, each working day in the week is 8 hours.
    hours += days > 0 && totalWorkingDays > 0
      ? days * 8 * (overlapDays / totalWorkingDays)
      : overlapDays * 8;
  }
  return Math.round(hours * 10) / 10;
}

export async function loadConstraintInput(db: ActusDb, entityLabel: string | null = null): Promise<ConstraintInput> {
  const [deals, quotes, orders, invoices, tickets, tasks, capacity, jobs, leave] = await Promise.all([
    rowsByLabel(db, "deals", "crm:deals", entityLabel),
    rowsByLabel(db, "quotes", "sales:quotes-and-proposals", entityLabel),
    rowsByLabel(db, "orders", "sales:sales-orders", entityLabel),
    rowsByLabel(db, "invoices", "accounting:invoices-and-payments", entityLabel),
    rowsByLabel(db, "tickets", "crm:support-tickets", entityLabel),
    rowsByLabel(db, "tasks", "projects:tasks", entityLabel),
    rowsByLabel(db, "capacity", "reporting:capacity-planning", entityLabel),
    rowsByLabel(db, "jobs", "reporting:job-costing-and-profitability", entityLabel),
    rowsByLabel(db, "leave", "hr:time-off-and-leave", entityLabel),
  ]);
  const entity = entityLabel ?? "";
  const [stageMeanings, experiments, override] = await Promise.all([
    entity ? listStageMeanings(db, entity).catch(() => [] as StageMapping[]) : Promise.resolve([] as StageMapping[]),
    entity ? listExperiments(db, entity).catch(() => [] as ExperimentSummary[]) : Promise.resolve([] as ExperimentSummary[]),
    entity ? getVerdictOverride(db, entity).catch(() => null) : Promise.resolve(null),
  ]);
  return {
    deals: deals.rows.map((r) => ({
      stage: str(r["Stage"]),
      value: num(r["Value"]),
      next: str(r["Next step"]),
      created: firstStr(r, ["Created", "Created date", "Date"]),
      owner: firstStr(r, ["Owner", "Assigned to"]),
    })),
    quotes: quotes.rows.map((r) => ({
      status: str(r["Status"]),
      total: num(r["Total"]),
      date: firstStr(r, ["Decided", "Decision date", "Created", "Date"]),
      service: firstStr(r, ["Service", "Department", "Project"]),
    })),
    orders: orders.rows.map((r) => ({
      status: str(r["Status"]),
      due: str(r["Delivery due"]),
      total: num(r["Total"]),
      hours: firstNum(r, ["Booked hours", "Estimated hours", "Hours", "Queued hours"]),
      team: firstStr(r, ["Team", "Department", "Location"]),
    })),
    invoices: invoices.rows.map((r) => ({ status: str(r["Status"]), due: str(r["Due date"]), owed: num(r["Amount owed"]) })),
    tickets: tickets.rows.map((r) => ({ status: str(r["Status"]), priority: str(r["Priority"]), due: str(r["Due"]) })),
    tasks: tasks.rows.map((r) => ({
      status: str(r["Status"]),
      due: str(r["Due"]),
      title: firstStr(r, ["Task", "Title"]),
      assignee: firstStr(r, ["Assigned to", "Owner"]),
      hours: firstNum(r, ["Queued hours", "Estimated hours", "Hours"]),
    })),
    capacity: capacity.rows.map((r) => {
      const person = firstStr(r, ["Person", "Employee", "Name"]);
      const week = firstStr(r, ["Week", "Week of"]);
      const recordedLeave = firstNum(r, ["Leave hours", "Time off hours", "Leave", "Time off"]);
      const approvedLeave = approvedLeaveHoursForWeek(leave.rows, person, week);
      return {
        person,
        team: firstStr(r, ["Team", "Department"]),
        bookedHours: firstNum(r, ["Booked hours", "Booked"]),
        availableHours: firstNum(r, ["Available hours", "Available", "Capacity"]),
        // Recorded capacity-row leave wins; approved HR leave for
        // the same week fills in when the row records none. The
        // two are never added together for the same absence.
        // A failed or missing HR leave read is unknown absence,
        // never zero: null leave hours mark capacity invalid and
        // low confidence instead of exposing spare hours that
        // approved leave may already consume.
        leaveHours: recordedLeave > 0 ? recordedLeave
          : leave.status.status === "ok" ? approvedLeave
          : null,
        committedHours: firstNum(r, [
          "Planned commitment hours", "Planned commitments", "Committed hours", "Commitments",
        ]),
        week,
      };
    }),
    jobs: jobs.rows.map((r) => ({
      revenue: firstNum(r, ["Sold for", "Revenue", "Amount"]),
      cost: num(r["Cost"]),
      margin: num(r["Margin"]),
      hours: firstNum(r, ["Hours", "Booked hours"]),
    })),
    stageMeanings,
    experiments,
    override,
    sourceStatus: [deals, quotes, orders, invoices, tickets, tasks, capacity, jobs, leave].map((s) => s.status),
  };
}

/** The entity a constraints request reads: the requested active
 *  entity when the user may access it, else their default entity. */
export function resolveConstraintEntity(
  session: { entities: string[]; defaultEntity: string },
  requested: string | null | undefined
): string {
  const want = typeof requested === "string" ? requested.trim() : "";
  if (want && session.entities.includes(want)) return want;
  return session.defaultEntity;
}

export async function analyzeConstraints(
  db: ActusDb,
  entityLabel: string | null = null,
  asOf: string = localToday(),
  options?: ConstraintOptions
): Promise<ConstraintAnalysis> {
  const input = await loadConstraintInput(db, entityLabel);
  input.processes = await loadCategorizedProcesses(db, entityLabel);
  if (entityLabel) {
    input.workQueue = await loadWorkQueue(db, entityLabel).catch(() => undefined);
    input.workQueueUsers = await listProcessUsers(db, entityLabel).catch(() => []);
  }
  if (options) input.options = options;
  return analyzeConstraintInput(input, asOf);
}

// ---------------------------------------------------------------------------
// Persistence: stage meanings, experiments, verdict overrides.
// Migration 0021 creates these tables and the doctor applies it;
// ensureConstraintTables repeats the same idempotent DDL so a write
// before the doctor runs still lands.
// ---------------------------------------------------------------------------

export const CONSTRAINT_TABLE_DDL = [
  `CREATE TABLE IF NOT EXISTS constraint_stage_meanings (
    entity TEXT NOT NULL,
    source TEXT NOT NULL,
    stage_key TEXT NOT NULL,
    stage_label TEXT NOT NULL,
    meaning TEXT NOT NULL,
    updated_by TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (entity, source, stage_key)
  )`,
  `CREATE TABLE IF NOT EXISTS constraint_experiments (
    id TEXT PRIMARY KEY,
    entity TEXT NOT NULL,
    title TEXT NOT NULL,
    side TEXT NOT NULL DEFAULT '',
    bottleneck_stage TEXT NOT NULL DEFAULT '',
    owner TEXT NOT NULL DEFAULT '',
    target_metric TEXT NOT NULL DEFAULT '',
    target_value DOUBLE PRECISION NOT NULL DEFAULT 0,
    baseline_value DOUBLE PRECISION NOT NULL DEFAULT 0,
    baseline_detail TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'active',
    review_date TEXT NOT NULL DEFAULT '',
    intervention TEXT NOT NULL DEFAULT '',
    result_value DOUBLE PRECISION,
    result_note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT '',
    completed_at TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS constraint_experiments_entity_idx ON constraint_experiments (entity, created_at)`,
  `CREATE TABLE IF NOT EXISTS constraint_verdict_overrides (
    id TEXT PRIMARY KEY,
    entity TEXT NOT NULL,
    verdict TEXT NOT NULL,
    cause TEXT NOT NULL DEFAULT '',
    evidence TEXT NOT NULL DEFAULT '',
    review_date TEXT NOT NULL DEFAULT '',
    owner TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE INDEX IF NOT EXISTS constraint_verdict_overrides_entity_idx ON constraint_verdict_overrides (entity, active)`,
];

export async function ensureConstraintTables(db: ActusDb): Promise<void> {
  for (const sql of CONSTRAINT_TABLE_DDL) await db.exec(sql);
}

const SOURCES: ConstraintSource[] = ["deals", "quotes", "orders", "invoices", "tickets", "tasks"];
const MEANINGS: StageMeaning[] = ["open", "committed", "completed", "cancelled"];

export function isConstraintSource(v: unknown): v is ConstraintSource {
  return typeof v === "string" && (SOURCES as string[]).includes(v);
}

export function isStageMeaning(v: unknown): v is StageMeaning {
  return typeof v === "string" && (MEANINGS as string[]).includes(v);
}

export async function listStageMeanings(db: ActusDb, entity: string): Promise<StageMapping[]> {
  const rows = (await db
    .prepare("SELECT source, stage_label, meaning FROM constraint_stage_meanings WHERE entity = ? ORDER BY source, stage_label")
    .all(entity)) as { source: string; stage_label: string; meaning: string }[];
  return rows
    .filter((r) => isConstraintSource(r.source) && isStageMeaning(r.meaning))
    .map((r) => ({ source: r.source as ConstraintSource, stage: r.stage_label, meaning: r.meaning as StageMeaning }));
}

export async function setStageMeaning(
  db: ActusDb,
  entity: string,
  source: ConstraintSource,
  stage: string,
  meaning: StageMeaning,
  actor: string
): Promise<void> {
  await ensureConstraintTables(db);
  await db
    .prepare(
      `INSERT INTO constraint_stage_meanings (entity, source, stage_key, stage_label, meaning, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (entity, source, stage_key) DO UPDATE SET stage_label = excluded.stage_label,
         meaning = excluded.meaning, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    )
    .run(entity, source, stageKey(stage), stage.trim(), meaning, actor, new Date().toISOString());
}

/** Carry an explicit mapping across an option rename (ID 22): the
 *  meaning belongs to the stage, not to its current name. Returns
 *  how many mapping rows moved. The database key names the source
 *  when it is one of the constraint sources. */
export const DB_KEY_SOURCE: Record<string, ConstraintSource> = {
  "crm:deals": "deals",
  "sales:quotes-and-proposals": "quotes",
  "sales:sales-orders": "orders",
  "accounting:invoices-and-payments": "invoices",
  "crm:support-tickets": "tickets",
  "projects:tasks": "tasks",
};

export type StageRename = { oldLabel: string; newLabel: string };

/** Carry explicit mappings across one or more option renames in a
 *  single edit. All affected rows are read before any write, so a
 *  swap (A to B and B to A in the same edit) keeps each meaning
 *  with its stage instead of clobbering the other. Options and
 *  record values are shared across businesses in these databases,
 *  so every business mapping for the renamed stage moves, each
 *  keeping its own meaning. Returns mapping rows moved. */
export async function carryStageMeaningRenames(
  db: ActusDb,
  dbKey: string,
  renames: StageRename[]
): Promise<number> {
  const source = DB_KEY_SOURCE[dbKey];
  const clean = renames.filter(
    (r) => r.oldLabel.trim() && r.newLabel.trim() && stageKey(r.oldLabel) !== stageKey(r.newLabel)
  );
  if (!source || !clean.length) return 0;
  try {
    await ensureConstraintTables(db);
    const moves: { entity: string; meaning: string; rename: StageRename }[] = [];
    for (const rename of clean) {
      const rows = (await db
        .prepare("SELECT entity, meaning FROM constraint_stage_meanings WHERE source = ? AND stage_key = ?")
        .all(source, stageKey(rename.oldLabel))) as { entity: string; meaning: string }[];
      for (const row of rows) moves.push({ ...row, rename });
    }
    // Delete every old key first (swap safety), then insert new keys.
    for (const move of moves) {
      await db
        .prepare("DELETE FROM constraint_stage_meanings WHERE entity = ? AND source = ? AND stage_key = ?")
        .run(move.entity, source, stageKey(move.rename.oldLabel));
    }
    for (const move of moves) {
      await db
        .prepare(
          `INSERT INTO constraint_stage_meanings (entity, source, stage_key, stage_label, meaning, updated_by, updated_at)
           VALUES (?, ?, ?, ?, ?, '', ?)
           ON CONFLICT (entity, source, stage_key) DO UPDATE SET stage_label = excluded.stage_label, meaning = excluded.meaning`
        )
        .run(move.entity, source, stageKey(move.rename.newLabel), move.rename.newLabel.trim(), move.meaning, new Date().toISOString());
    }
    return moves.length;
  } catch {
    return 0;
  }
}

export async function carryStageMeaningRename(
  db: ActusDb,
  dbKey: string,
  oldLabel: string,
  newLabel: string
): Promise<number> {
  return carryStageMeaningRenames(db, dbKey, [{ oldLabel, newLabel }]);
}

function experimentFromRow(r: Record<string, unknown>): ExperimentSummary {
  return {
    id: str(r.id),
    title: str(r.title),
    side: str(r.side),
    bottleneckStage: str(r.bottleneck_stage),
    owner: str(r.owner),
    targetMetric: str(r.target_metric),
    targetValue: num(r.target_value),
    baselineValue: num(r.baseline_value),
    baselineDetail: str(r.baseline_detail),
    status: str(r.status),
    reviewDate: str(r.review_date),
    intervention: str(r.intervention),
    resultValue: r.result_value === null || r.result_value === undefined ? null : num(r.result_value),
    resultNote: str(r.result_note),
    createdBy: str(r.created_by),
    createdAt: str(r.created_at),
    completedAt: str(r.completed_at),
  };
}

export async function listExperiments(db: ActusDb, entity: string): Promise<ExperimentSummary[]> {
  const rows = (await db
    .prepare("SELECT * FROM constraint_experiments WHERE entity = ? ORDER BY created_at DESC")
    .all(entity)) as Record<string, unknown>[];
  return rows.map(experimentFromRow);
}

export async function createExperiment(
  db: ActusDb,
  entity: string,
  input: {
    title: string;
    side: string;
    bottleneckStage: string;
    owner: string;
    targetMetric: string;
    targetValue: number;
    baselineValue: number;
    baselineDetail: string;
    reviewDate: string;
    intervention: string;
  },
  actor: string
): Promise<ExperimentSummary> {
  await ensureConstraintTables(db);
  const id = "exp-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO constraint_experiments (id, entity, title, side, bottleneck_stage, owner, target_metric,
        target_value, baseline_value, baseline_detail, status, review_date, intervention, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`
    )
    .run(
      id, entity, input.title, input.side, input.bottleneckStage, input.owner, input.targetMetric,
      input.targetValue, input.baselineValue, input.baselineDetail, input.reviewDate, input.intervention,
      actor, now
    );
  const rows = await listExperiments(db, entity);
  return rows.find((e) => e.id === id) ?? rows[0];
}

export async function completeExperiment(
  db: ActusDb,
  entity: string,
  id: string,
  resultValue: number,
  resultNote: string
): Promise<ExperimentSummary | null> {
  await ensureConstraintTables(db);
  await db
    .prepare(
      "UPDATE constraint_experiments SET status = 'completed', result_value = ?, result_note = ?, completed_at = ? WHERE entity = ? AND id = ?"
    )
    .run(resultValue, resultNote, new Date().toISOString(), entity, id);
  const rows = await listExperiments(db, entity);
  return rows.find((e) => e.id === id) ?? null;
}

export async function deleteExperiment(
  db: ActusDb,
  entity: string,
  id: string
): Promise<boolean> {
  await ensureConstraintTables(db);
  const rows = (await db
    .prepare("SELECT id FROM constraint_experiments WHERE entity = ? AND id = ?")
    .all(entity, id)) as { id: string }[];
  if (!rows.length) return false;
  await db.prepare("DELETE FROM constraint_experiments WHERE entity = ? AND id = ?").run(entity, id);
  return true;
}

export async function getVerdictOverride(db: ActusDb, entity: string): Promise<VerdictOverride | null> {
  const row = (await db
    .prepare(
      "SELECT * FROM constraint_verdict_overrides WHERE entity = ? AND active = 1 ORDER BY created_at DESC LIMIT 1"
    )
    .get(entity)) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    id: str(row.id),
    verdict: str(row.verdict),
    cause: str(row.cause),
    evidence: str(row.evidence),
    reviewDate: str(row.review_date),
    owner: str(row.owner),
    createdBy: str(row.created_by),
    createdAt: str(row.created_at),
  };
}

export async function setVerdictOverride(
  db: ActusDb,
  entity: string,
  input: { verdict: string; cause: string; evidence: string; reviewDate: string; owner: string },
  actor: string
): Promise<VerdictOverride | null> {
  await ensureConstraintTables(db);
  await db.prepare("UPDATE constraint_verdict_overrides SET active = 0 WHERE entity = ?").run(entity);
  const id = "ovr-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
  await db
    .prepare(
      `INSERT INTO constraint_verdict_overrides (id, entity, verdict, cause, evidence, review_date, owner, created_by, created_at, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
    )
    .run(id, entity, input.verdict, input.cause, input.evidence, input.reviewDate, input.owner, actor, new Date().toISOString());
  return getVerdictOverride(db, entity);
}

export async function clearVerdictOverride(db: ActusDb, entity: string): Promise<void> {
  await ensureConstraintTables(db);
  await db.prepare("UPDATE constraint_verdict_overrides SET active = 0 WHERE entity = ?").run(entity);
}

// ---------------------------------------------------------------------------
// The rules
// ---------------------------------------------------------------------------

const FUNNEL_ORDER: FunnelStageKey[] = ["lead-gen", "conversion", "fulfilment", "collection", "support"];
const EARLY_DEAL_KEYS = new Set(["new lead", "lead", "prospect", "contacted"]);

export function analyzeConstraintInput(input: ConstraintInput, asOf: string = localToday()): ConstraintAnalysis {
  const options = input.options ?? {};
  const windowDays = Math.max(7, Math.round(options.windowDays ?? 90));
  const targetWins = Math.max(1, Math.round(options.targetWins ?? 3));
  const changeCost = Math.max(0, options.changeCost ?? 0);

  // Resolve every stage to a meaning: explicit business mapping
  // first, built-in synonym second, unmapped flagged (ID 22).
  const explicit = new Map<string, StageMeaning>();
  for (const m of input.stageMeanings ?? []) explicit.set(m.source + ":" + stageKey(m.stage), m.meaning);
  const resolvedMap = new Map<string, ResolvedStage>();
  function meaningOf(source: ConstraintSource, stage: string): StageMeaning | null {
    const key = source + ":" + stageKey(stage);
    let entry = resolvedMap.get(key);
    if (!entry) {
      const exp = explicit.get(key);
      const def = defaultStageMeaning(source, stage);
      entry = {
        source,
        stage: stage.trim(),
        meaning: exp ?? def,
        origin: exp ? "explicit" : def ? "default" : "unmapped",
        count: 0,
      };
      resolvedMap.set(key, entry);
    }
    entry.count += 1;
    return entry.meaning;
  }
  const dealMeaning = input.deals.map((d) => meaningOf("deals", d.stage));
  const quoteMeaning = input.quotes.map((q) => meaningOf("quotes", q.status));
  const orderMeaning = input.orders.map((o) => meaningOf("orders", o.status));
  const invoiceMeaning = input.invoices.map((i) => meaningOf("invoices", i.status));
  const ticketMeaning = input.tickets.map((t) => meaningOf("tickets", t.status));
  const taskMeaning = input.tasks.map((t) => meaningOf("tasks", t.status));
  const stageMeanings = [...resolvedMap.values()]
    .filter((s) => s.stage !== "")
    .sort((a, b) => a.source.localeCompare(b.source) || a.stage.localeCompare(b.stage));
  const unmappedStages = stageMeanings.filter((s) => s.origin === "unmapped");
  const unmappedCount = unmappedStages.reduce((s, u) => s + u.count, 0);

  const pick = <T,>(rows: T[], meanings: (StageMeaning | null)[], want: StageMeaning[]) =>
    rows.filter((_, i) => meanings[i] !== null && want.includes(meanings[i] as StageMeaning));

  const openDeals = pick(input.deals, dealMeaning, ["open"]);
  const wonDeals = pick(input.deals, dealMeaning, ["committed", "completed"]);
  const newLeads = openDeals.filter((d) => EARLY_DEAL_KEYS.has(stageKey(d.stage)));
  // A completed/invoiced quote was accepted before it completed, so
  // it belongs in the decided population (and the accepted count
  // below); excluding it understated both.
  const decidedQuotes = input.quotes.filter((_, i) => quoteMeaning[i] === "committed" || quoteMeaning[i] === "completed" || quoteMeaning[i] === "cancelled");
  const acceptedQuotes = pick(input.quotes, quoteMeaning, ["committed", "completed"]);
  const committedOrders = pick(input.orders, orderMeaning, ["committed"]);
  const openOrders = pick(input.orders, orderMeaning, ["open", "committed"]);
  const completedOrders = pick(input.orders, orderMeaning, ["completed"]);
  const cancelledOrders = pick(input.orders, orderMeaning, ["cancelled"]);
  const overdueOrders = input.orders.filter(
    (o, i) => (orderMeaning[i] === "open" || orderMeaning[i] === "committed") && isPast(o.due, asOf)
  );
  const awaitingParts = committedOrders.filter((o) => stageKey(o.status) === "awaiting parts");
  const openTickets = pick(input.tickets, ticketMeaning, ["open", "committed"]);
  const overdueTickets = openTickets.filter((t) => isPast(t.due, asOf));
  const overdueInvoices = input.invoices.filter(
    (inv, i) => (invoiceMeaning[i] === "open" || invoiceMeaning[i] === "committed") && inv.owed > 0 && isPast(inv.due, asOf)
  );
  const paidInvoices = pick(input.invoices, invoiceMeaning, ["completed"]);
  const openTasks = pick(input.tasks, taskMeaning, ["open", "committed"]);
  const overdueTasks = openTasks.filter((t) => isPast(t.due, asOf));

  // Capacity: booked against net available (ID 24, A10). Leave and
  // planned commitments subtract before utilization is judged, a
  // duplicated person/week row counts once, and conflicting or
  // unknown capacity lowers confidence instead of doubling hours.
  // Committed orders are load even when due in the future;
  // cancelled orders never are.
  const capacityConfidenceReasons: string[] = [];
  const capacityByPersonWeek = new Map<string, CapacityRow>();
  const conflictingCapacityRows: CapacityRow[] = [];
  for (const row of input.capacity ?? []) {
    if (!(row.availableHours > 0 || row.bookedHours > 0)) continue;
    const key = row.person.trim().toLowerCase() + "|" + (row.week ?? "").slice(0, 10);
    const prior = capacityByPersonWeek.get(key);
    if (!prior) { capacityByPersonWeek.set(key, row); continue; }
    const same = prior.bookedHours === row.bookedHours &&
      prior.availableHours === row.availableHours &&
      (prior.leaveHours ?? 0) === (row.leaveHours ?? 0) &&
      (prior.committedHours ?? 0) === (row.committedHours ?? 0);
    if (!same) conflictingCapacityRows.push(row);
    capacityConfidenceReasons.push(same
      ? `A duplicate capacity row for ${row.person} was counted once.`
      : `Conflicting capacity rows for ${row.person} in the same week: the first row was used and the rest ignored. Fix the duplicate to trust this capacity.`);
  }
  const capacityRows = [...capacityByPersonWeek.values()];
  const invalidCapacity = capacityRows.some((c) =>
    !Number.isFinite(c.bookedHours) || c.bookedHours < 0 ||
    !Number.isFinite(c.availableHours) || c.availableHours < 0 ||
    c.leaveHours === null || c.committedHours === null ||
    (c.leaveHours !== undefined && (!Number.isFinite(c.leaveHours) || c.leaveHours < 0)) ||
    (c.committedHours !== undefined && (!Number.isFinite(c.committedHours) || c.committedHours < 0)));
  if (invalidCapacity) {
    capacityConfidenceReasons.push("At least one capacity row has unknown or invalid leave or commitment hours, so net capacity is understated or unknown for that person.");
  }
  const netOf = (c: CapacityRow) => Math.max(0,
    c.availableHours - Math.max(0, c.leaveHours ?? 0) - Math.max(0, c.committedHours ?? 0));
  const bookedHours = capacityRows.reduce((sum, c) => sum + Math.max(0, c.bookedHours || 0), 0);
  const availableHours = capacityRows.reduce((sum, c) => sum + Math.max(0, c.availableHours || 0), 0);
  const leaveHours = capacityRows.reduce((sum, c) => sum + Math.max(0, c.leaveHours ?? 0), 0);
  const plannedCommitmentHours = capacityRows.reduce((sum, c) => sum + Math.max(0, c.committedHours ?? 0), 0);
  const netAvailableHours = capacityRows.reduce((sum, c) => sum + netOf(c), 0);
  const utilization = netAvailableHours > 0 ? bookedHours / netAvailableHours : null;
  // Zero net capacity with booked hours still standing is the most
  // overloaded state there is, not an unknown one: leave or planned
  // commitments consumed every available hour and the booked load
  // has nowhere to go. Utilization stays null (no denominator), so
  // the overload is named explicitly and every downstream reader
  // (capacity-full signal, tight check, prescriptions, detail,
  // funnel) keys off it instead of falling through a null check
  // and reporting 0 percent booked.
  const capacityOverloaded = capacityRows.length > 0 && netAvailableHours === 0 && bookedHours > 0;
  const outstandingBookedHours = capacityOverloaded ? bookedHours : 0;
  const capacityFull = capacityOverloaded || (utilization !== null && utilization >= 0.85);
  const capacityLoadPhrase = capacityOverloaded
    ? `${round1(outstandingBookedHours)} booked hours remain against 0 net available hours, so the week is over capacity with no net hours to absorb that load`
    : `${Math.round((utilization ?? 0) * 100)}% of available hours are booked`;
  const committedHoursKnown = committedOrders.some((o) => (o.hours ?? 0) > 0);
  const committedHours = committedHoursKnown ? committedOrders.reduce((sum, o) => sum + (o.hours ?? 0), 0) : null;
  const committedValue = committedOrders.reduce((sum, o) => sum + o.total, 0);
  if (leaveHours > 0) capacityConfidenceReasons.push(`${round1(leaveHours)} leave hours were subtracted from available capacity.`);
  if (plannedCommitmentHours > 0) capacityConfidenceReasons.push(`${round1(plannedCommitmentHours)} planned commitment hours were subtracted from available capacity.`);
  const capacityConfidence: "high" | "medium" | "low" =
    capacityRows.length === 0 || invalidCapacity ? "low"
    : capacityConfidenceReasons.some((r) => /Conflicting|duplicate/.test(r)) ? "medium"
    : "high";
  const capacity = {
    bookedHours: round1(bookedHours),
    availableHours: round1(availableHours),
    leaveHours: round1(leaveHours),
    plannedCommitmentHours: round1(plannedCommitmentHours),
    netAvailableHours: round1(netAvailableHours),
    spareHours: round1(Math.max(0, netAvailableHours - bookedHours)),
    utilization: utilization === null ? null : round1(utilization * 100) / 100,
    overloaded: capacityOverloaded,
    outstandingBookedHours: round1(outstandingBookedHours),
    committedOrders: committedOrders.length,
    committedValue,
    committedHours: committedHours === null ? null : round1(committedHours),
    people: capacityRows
      .map((c) => {
        const net = netOf(c);
        const personOverloaded = net === 0 && c.bookedHours > 0;
        return {
          person: c.person,
          team: c.team ?? "",
          bookedHours: c.bookedHours,
          availableHours: c.availableHours,
          leaveHours: Math.max(0, c.leaveHours ?? 0),
          plannedCommitmentHours: Math.max(0, c.committedHours ?? 0),
          netAvailableHours: round1(net),
          utilization: net > 0 ? round1((c.bookedHours / net) * 100) / 100 : null,
          overloaded: personOverloaded,
          outstandingBookedHours: personOverloaded ? round1(c.bookedHours) : 0,
        };
      })
      // An overloaded person (booked hours, zero net capacity) is
      // the fullest there is and sorts first; a null utilization
      // with nothing booked sorts last, never as 0 percent full in
      // the middle of the list.
      .sort((a, b) => {
        const rank = (p: typeof a) =>
          p.overloaded ? Number.POSITIVE_INFINITY : p.utilization ?? -1;
        const byRank = rank(b) - rank(a);
        return byRank !== 0 && Number.isFinite(byRank)
          ? byRank
          : b.outstandingBookedHours - a.outstandingBookedHours;
      }),
    confidence: capacityConfidence,
    confidenceReasons: capacityConfidenceReasons,
    status: (capacityRows.length > 0 ? "ok" : "missing") as "ok" | "missing",
    detail:
      capacityRows.length > 0
        ? `${round1(bookedHours)} booked hours against ${round1(netAvailableHours)} net available hours (${capacityOverloaded ? `over capacity: ${round1(outstandingBookedHours)} booked hours have no net capacity to absorb them` : utilization === null ? "no net capacity and nothing booked, so there is no booked share to report" : `${Math.round(utilization * 100)}% booked`})${leaveHours > 0 || plannedCommitmentHours > 0 ? `, after subtracting ${round1(leaveHours)} leave hours and ${round1(plannedCommitmentHours)} planned commitment hours from ${round1(availableHours)} available hours` : ""}, plus ${committedOrders.length} committed order${committedOrders.length === 1 ? "" : "s"} worth ${money(committedValue)} in load.`
        : `No booked and available hours recorded yet. Committed load so far: ${committedOrders.length} order${committedOrders.length === 1 ? "" : "s"} worth ${money(committedValue)}${committedHours !== null ? ` and ${round1(committedHours)} booked hours on those orders` : ""}. Add booked and available hours in Capacity planning so load is judged in hours, not order counts.`,
  };

  // Conversion over a selectable window against its baseline (ID 23).
  const windowStart = addDays(asOf, -windowDays);
  const baselineStart = addDays(asOf, -windowDays * 2);
  const datedDecided = decidedQuotes.filter((q) => (q.date ?? "") !== "");
  const inWindow = datedDecided.filter((q) => (q.date as string) > windowStart && (q.date as string) <= asOf);
  const inBaseline = datedDecided.filter((q) => (q.date as string) > baselineStart && (q.date as string) <= windowStart);
  const windowQuotes = datedDecided.length >= 3 ? inWindow : decidedQuotes;
  const windowAccepted = windowQuotes.filter((q) => {
    const i = input.quotes.indexOf(q);
    return quoteMeaning[i] === "committed" || quoteMeaning[i] === "completed";
  });
  const baselineAccepted = inBaseline.filter((q) => {
    const i = input.quotes.indexOf(q);
    return quoteMeaning[i] === "committed" || quoteMeaning[i] === "completed";
  });
  const conversionRate = windowQuotes.length > 0 ? windowAccepted.length / windowQuotes.length : null;
  const baselineRate = inBaseline.length > 0 ? baselineAccepted.length / inBaseline.length : null;
  const serviceGroups = new Map<string, { decided: number; accepted: number }>();
  for (const q of windowQuotes) {
    const service = (q.service ?? "").trim() || "All services";
    const g = serviceGroups.get(service) ?? { decided: 0, accepted: 0 };
    g.decided += 1;
    const i = input.quotes.indexOf(q);
    if (quoteMeaning[i] === "committed" || quoteMeaning[i] === "completed") g.accepted += 1;
    serviceGroups.set(service, g);
  }
  const conversion = {
    windowDays,
    decided: windowQuotes.length,
    accepted: windowAccepted.length,
    rate: conversionRate,
    baselineDecided: inBaseline.length,
    baselineRate,
    targetWins,
    winsInWindow: windowAccepted.length,
    dated: datedDecided.length >= 3,
    byService: [...serviceGroups.entries()]
      .map(([service, g]) => ({ service, decided: g.decided, accepted: g.accepted, rate: g.decided ? g.accepted / g.decided : null }))
      .sort((a, b) => b.decided - a.decided),
    detail:
      windowQuotes.length === 0
        ? `No decided quotes ${datedDecided.length >= 3 ? `in the last ${windowDays} days` : "recorded yet"}, so conversion cannot be judged. Target: ${targetWins} wins.`
        : `${windowAccepted.length} of ${windowQuotes.length} decided quotes accepted (${Math.round((conversionRate ?? 0) * 100)}%)${datedDecided.length >= 3 ? ` in the last ${windowDays} days` : " across all recorded quotes; add decision dates to compare windows"}${baselineRate !== null ? `, against ${Math.round(baselineRate * 100)}% in the prior ${windowDays} days` : ""}. Target: ${targetWins} wins, currently ${windowAccepted.length}.`,
  };

  // --- Signals -------------------------------------------------------------
  const signals: ConstraintSignal[] = [];
  function addSignal(
    id: string,
    label: string,
    side: ConstraintSide,
    detail: string,
    weight: 1 | 2 | 3,
    count: number,
    amount: number,
    scale: number
  ) {
    signals.push({ id, label, side, detail, weight, count, amount, score: round1(weight * scale) });
  }

  if (overdueOrders.length > 0) {
    const worst = Math.max(...overdueOrders.map((o) => daysLate(o.due, asOf)));
    const value = overdueOrders.reduce((s, o) => s + o.total, 0);
    const lateRate = openOrders.length > 0 ? overdueOrders.length / openOrders.length : 1;
    addSignal(
      "overdue-orders",
      "Orders past their delivery date",
      "supply",
      `${overdueOrders.length} of ${openOrders.length} open or committed order${openOrders.length === 1 ? "" : "s"} past ${overdueOrders.length === 1 ? "its" : "their"} delivery date (${Math.round(lateRate * 100)}% late), oldest ${worst} day${worst === 1 ? "" : "s"} late, ${money(value)} in orders.`,
      3,
      overdueOrders.length,
      value,
      materialityScale(value) * countScale(overdueOrders.length) * (0.7 + 0.3 * lateRate)
    );
  }
  if (awaitingParts.length > 0) {
    const value = awaitingParts.reduce((s, o) => s + o.total, 0);
    addSignal(
      "awaiting-parts",
      "Orders waiting on parts",
      "supply",
      `${awaitingParts.length} committed order${awaitingParts.length === 1 ? "" : "s"} cannot move until parts arrive, ${money(value)} held up.`,
      2,
      awaitingParts.length,
      value,
      materialityScale(value) * countScale(awaitingParts.length)
    );
  }
  if (capacityFull) {
    const fullest = capacity.people[0];
    addSignal(
      "capacity-full",
      "Booked hours fill the week",
      "supply",
      capacityOverloaded
        ? `${round1(bookedHours)} booked hours remain against 0 net available hours${leaveHours > 0 || plannedCommitmentHours > 0 ? ` after subtracting ${round1(leaveHours)} leave hours and ${round1(plannedCommitmentHours)} planned commitment hours from ${round1(availableHours)} available hours` : ""}. The fullest person is ${fullest?.person ?? "the team"}${fullest?.overloaded ? ` with ${round1(fullest.outstandingBookedHours)} booked hours and no net capacity` : fullest && fullest.utilization !== null ? ` at ${Math.round(fullest.utilization * 100)}%` : ""}. More leads land on a week with no net capacity left.`
        : `${round1(bookedHours)} of ${round1(availableHours)} available hours are booked (${Math.round((utilization ?? 0) * 100)}%). The fullest person is ${fullest?.person ?? "the team"}${fullest?.overloaded ? ` with ${round1(fullest.outstandingBookedHours)} booked hours and no net capacity` : ` at ${Math.round((fullest?.utilization ?? 0) * 100)}%`}. More leads land on a full week.`,
      capacityOverloaded || (utilization !== null && utilization >= 0.95) ? 3 : 2,
      capacityRows.length,
      committedValue,
      countScale(capacityRows.length)
    );
  }
  if (overdueTickets.length > 0) {
    const high = overdueTickets.filter((t) => t.priority === "High").length;
    addSignal(
      "overdue-tickets",
      "Support tickets going stale",
      "supply",
      `${overdueTickets.length} open ticket${overdueTickets.length === 1 ? "" : "s"} past ${overdueTickets.length === 1 ? "its" : "their"} due date` +
        (high > 0 ? `, ${high} of them high priority` : "") + ".",
      high > 0 ? 3 : 2,
      overdueTickets.length,
      0,
      countScale(overdueTickets.length) * (high > 0 ? 1 : 0.9)
    );
  }
  if (overdueInvoices.length > 0) {
    const owed = overdueInvoices.reduce((s, i) => s + i.owed, 0);
    addSignal(
      "overdue-invoices",
      "Cash stuck in overdue invoices",
      "supply",
      `${overdueInvoices.length} invoice${overdueInvoices.length === 1 ? "" : "s"} past due with ${money(owed)} still owed.`,
      2,
      overdueInvoices.length,
      owed,
      materialityScale(owed) * countScale(overdueInvoices.length)
    );
  }
  if (overdueTasks.length > 0) {
    const queued = overdueTasks.reduce((s, t) => s + (t.hours ?? 0), 0);
    addSignal(
      "overdue-tasks",
      "Work stuck in process steps",
      "supply",
      `${overdueTasks.length} task${overdueTasks.length === 1 ? "" : "s"} past ${overdueTasks.length === 1 ? "its" : "their"} due date${queued > 0 ? `, ${round1(queued)} queued hours behind them` : ""}.`,
      1,
      overdueTasks.length,
      0,
      countScale(overdueTasks.length)
    );
  }

  const mappedDeals = input.deals.length - dealMeaning.filter((m) => m === null).length;
  if (mappedDeals > 0 && openDeals.length < 3) {
    const value = openDeals.reduce((s, d) => s + d.value, 0);
    addSignal(
      "thin-pipeline",
      "Thin pipeline",
      "demand",
      openDeals.length === 0
        ? `No open deals at all against a target of ${targetWins} wins. There is nothing in the pipeline to close.`
        : `Only ${openDeals.length} open deal${openDeals.length === 1 ? "" : "s"} (${money(value)}) in the pipeline against a target of ${targetWins} wins.`,
      3,
      openDeals.length,
      value,
      Math.max(materialityScale(Math.max(value, wonDeals.reduce((s, d) => s + d.value, 0))), openDeals.length === 0 ? 0.8 : 0.6)
    );
  }
  if (windowQuotes.length >= 3 && conversionRate !== null && conversionRate < 0.5) {
    const lost = windowQuotes.length - windowAccepted.length;
    const lostValue = windowQuotes.reduce((s, q) => s + q.total, 0);
    addSignal(
      "low-conversion",
      "Low quote acceptance",
      "demand",
      `Only ${windowAccepted.length} of ${windowQuotes.length} decided quotes were accepted (${Math.round(conversionRate * 100)}%)${baselineRate !== null ? `, against ${Math.round(baselineRate * 100)}% in the prior window` : ""}.`,
      3,
      lost,
      lostValue,
      materialityScale(lostValue)
    );
  }
  const staleDeals = openDeals.filter((d) => isPast(d.next, asOf));
  if (staleDeals.length > 0) {
    const value = staleDeals.reduce((s, d) => s + d.value, 0);
    addSignal(
      "stale-deals",
      "Deals sitting with no next step",
      "demand",
      `${staleDeals.length} open deal${staleDeals.length === 1 ? "" : "s"} (${money(value)}) past ${staleDeals.length === 1 ? "its" : "their"} next step date.`,
      1,
      staleDeals.length,
      value,
      materialityScale(value) * countScale(staleDeals.length)
    );
  }
  // Idle capacity needs finished work behind it and no committed load
  // in front of it. A lone future Confirmed order is load, and a
  // cancelled order is neither load nor proof of spare capacity.
  // A null utilization with outstanding booked load is over
  // capacity, never spare capacity.
  const spareKnown = !capacityOverloaded && (utilization === null || utilization < 0.7);
  if (completedOrders.length > 0 && openOrders.length === 0 && spareKnown) {
    const value = completedOrders.reduce((s, o) => s + o.total, 0);
    addSignal(
      "idle-capacity",
      "No committed orders",
      "demand",
      `Nothing is open or committed${utilization !== null ? ` and only ${Math.round(utilization * 100)}% of available hours are booked` : ""}. There is room to serve more customers.`,
      3,
      completedOrders.length,
      value,
      materialityScale(value) * countScale(completedOrders.length)
    );
  }

  // --- Evidence, scores, verdict (IDs 21, 25, 26, 27) ----------------------
  const supplyScore = round1(signals.filter((s) => s.side === "supply").reduce((sum, s) => sum + s.score, 0));
  const demandScore = round1(signals.filter((s) => s.side === "demand").reduce((sum, s) => sum + s.score, 0));
  const sampleSize =
    input.deals.length + input.quotes.length + input.orders.length +
    input.invoices.length + input.tickets.length + input.tasks.length + capacityRows.length;
  const materialAmount = signals.reduce((s, sig) => s + sig.amount, 0);
  const sourceStatus = input.sourceStatus ?? [];
  const failedSources = sourceStatus.filter((s) => s.status === "error");
  const requiredFailed = failedSources.filter((s) => ["deals", "quotes", "orders"].includes(s.source));
  const missingSources = sourceStatus.filter((s) => s.status === "missing");
  const unmappedShare = sampleSize > 0 ? unmappedCount / sampleSize : 0;

  // --- Per-input freshness (F1) -------------------------------------------
  // Every material input is judged on its own date. Material means
  // the input carries rows, is one of the required feeds (deals,
  // quotes, orders), or was explicitly reported missing or failed.
  // A confirmed empty feed (read fine, zero rows) is known coverage
  // and does not cap confidence; missing, failed, blank-dated,
  // future-dated, and outdated inputs each cap it below high and
  // are named with the fix.
  const SOURCE_LABELS: Record<string, string> = {
    deals: "Deals", quotes: "Quotes", orders: "Orders", invoices: "Invoices",
    tickets: "Support tickets", tasks: "Tasks", capacity: "Capacity planning",
    jobs: "Job costing", leave: "Time off and leave",
  };
  const SOURCE_FIXES: Record<string, string> = {
    deals: "Update the deals in the CRM (or import the current pipeline), then recheck.",
    quotes: "Update quote statuses and decision dates, then recheck.",
    orders: "Update order statuses and delivery dates (or import current orders), then recheck.",
    invoices: "Update invoice statuses and amounts owed, then recheck.",
    tickets: "Update support ticket statuses and due dates, then recheck.",
    tasks: "Update task statuses and due dates, then recheck.",
    capacity: "Enter this week booked and available hours in Capacity planning, then recheck.",
    jobs: "Record recent job revenue and cost in Job costing, then recheck.",
    leave: "Restore the Time off and leave read, then recheck. Until then approved leave is unknown, not zero.",
  };
  const inputCounts: Record<string, number> = {
    deals: input.deals.length, quotes: input.quotes.length, orders: input.orders.length,
    invoices: input.invoices.length, tickets: input.tickets.length, tasks: input.tasks.length,
    capacity: (input.capacity ?? []).length, jobs: (input.jobs ?? []).length,
    leave: 0,
  };
  const REQUIRED_SOURCES = ["deals", "quotes", "orders"];
  const FRESH_DAYS = 45;
  const sourceFreshness: SourceFreshness[] = [];
  for (const source of Object.keys(SOURCE_LABELS)) {
    const reported = sourceStatus.find((x) => x.source === source);
    const count = reported ? reported.count : inputCounts[source];
    const material =
      count > 0 || inputCounts[source] > 0 || REQUIRED_SOURCES.includes(source) ||
      reported?.status === "missing" || reported?.status === "error";
    if (!material && !reported) continue;
    const label = SOURCE_LABELS[source];
    const fix = SOURCE_FIXES[source];
    const lastUpdated = (reported?.lastUpdated ?? "").slice(0, 10);
    const dateValid = /^\d{4}-\d{2}-\d{2}$/.test(lastUpdated) && Number.isFinite(Date.parse(lastUpdated + "T00:00:00Z"));
    const ageDays = dateValid ? daysBetween(lastUpdated, asOf) : null;
    let state: SourceFreshnessState;
    let detail: string;
    if (!reported) {
      state = "unknown";
      detail = `${label} freshness was not reported, so its coverage is unknown.`;
    } else if (reported.status === "error") {
      state = "error";
      detail = `${label} could not be read. A failed read is not zero activity.`;
    } else if (reported.status === "missing") {
      state = "missing";
      detail = `${label} is missing. Missing is not zero activity.`;
    } else if (count === 0 && inputCounts[source] === 0) {
      state = "empty";
      detail = `${label} read fine and holds no rows for this business. That empty result is confirmed, not missing.`;
    } else if (!dateValid) {
      state = "unknown";
      detail = `${label} has rows but no usable last-updated date, so its freshness is unknown.`;
    } else if ((ageDays as number) < 0) {
      state = "future";
      detail = `${label} is dated ${lastUpdated}, in the future. A future date cannot prove the data is current.`;
    } else if ((ageDays as number) > FRESH_DAYS) {
      state = "outdated";
      detail = `${label} was last updated ${lastUpdated}, ${ageDays} days ago.`;
    } else {
      state = "current";
      detail = `${label} was last updated ${lastUpdated}, ${ageDays} day${ageDays === 1 ? "" : "s"} ago.`;
    }
    const capsConfidence = material && state !== "current" && state !== "empty";
    sourceFreshness.push({
      source, label, state,
      status: reported ? reported.status : "unreported",
      count, lastUpdated: dateValid ? lastUpdated : "",
      ageDays: state === "future" ? null : ageDays,
      material, capsConfidence, detail,
      fix: capsConfidence ? fix : "",
    });
  }
  // Any reported source outside the known list still surfaces.
  for (const reported of sourceStatus) {
    if (SOURCE_LABELS[reported.source]) continue;
    sourceFreshness.push({
      source: reported.source, label: reported.source,
      state: reported.status === "error" ? "error" : reported.status === "missing" ? "missing" : "unknown",
      status: reported.status, count: reported.count,
      lastUpdated: reported.lastUpdated.slice(0, 10), ageDays: null,
      material: true, capsConfidence: reported.status !== "ok",
      detail: reported.detail, fix: reported.status !== "ok" ? "Restore that source, then recheck." : "",
    });
  }
  const freshnessIssues = sourceFreshness.filter((f) => f.capsConfidence);
  const datedAges = sourceFreshness
    .filter((f) => f.material && f.ageDays !== null && f.state !== "empty")
    .map((f) => f.ageDays as number);
  const freshnessDays = datedAges.length > 0 ? Math.max(...datedAges) : null;
  const confidenceCap: ConstraintAnalysis["evidence"]["confidenceCap"] =
    freshnessIssues.length > 0 ? "medium" : "high";

  const evidenceNotes: string[] = [];
  if (sampleSize < 3) evidenceNotes.push(`Only ${sampleSize} record${sampleSize === 1 ? "" : "s"} across deals, quotes, orders, invoices, tickets, tasks, and capacity. That is too little to name a constraint.`);
  if (materialAmount > 0 && materialAmount < 250) evidenceNotes.push(`The money behind the signals is ${money(materialAmount)}, too small to carry a verdict on its own.`);
  if (unmappedCount > 0) evidenceNotes.push(`${unmappedCount} record${unmappedCount === 1 ? " sits" : "s sit"} in unmapped stages (${unmappedStages.map((u) => `${u.source}: ${u.stage}`).join(", ")}). Map each stage to open, committed, completed, or cancelled and it will count.`);
  for (const issue of freshnessIssues) {
    evidenceNotes.push(`${issue.detail} Confidence is capped below high until this is fixed. Fix: ${issue.fix}`);
  }
  if (missingSources.length > 0) evidenceNotes.push(`Missing sources: ${missingSources.map((s) => s.source).join(", ")}. Missing is reported as missing, never as zero activity.`);
  if (cancelledOrders.length > 0) evidenceNotes.push(`${cancelledOrders.length} cancelled order${cancelledOrders.length === 1 ? " is" : "s are"} excluded from load and lateness.`);

  let verdict: ConstraintVerdict;
  let verdictReason: string;
  const margin = Math.abs(supplyScore - demandScore);
  const topScore = Math.max(supplyScore, demandScore);
  if (requiredFailed.length > 0) {
    verdict = "insufficient";
    verdictReason = `The verdict is withheld because a required feed failed: ${requiredFailed.map((s) => s.source).join(", ")}. A failed read is not zero activity, so no side earns the call until that source reads cleanly.`;
  } else if (sampleSize < 3 || topScore < 1.5 || (materialAmount > 0 && materialAmount < 100 && utilization === null && !capacityOverloaded)) {
    verdict = "insufficient";
    verdictReason =
      sampleSize === 0
        ? "The data does not show a clear constraint yet. There is no backlog the business cannot serve, and no thin pipeline either, so nothing here earns the call. Add leads, quotes, orders, invoices, and booked hours and the finder will call it."
        : `There is not enough evidence to name the constraint yet. Supply scores ${supplyScore} and demand scores ${demandScore} across ${sampleSize} records${materialAmount > 0 ? ` with ${money(materialAmount)} behind the signals` : ""}. One small item does not make a constraint; add the missing records and the picture will sharpen.`;
  } else if (supplyScore >= 2 && demandScore >= 2 && margin < 2) {
    verdict = "mixed";
    verdictReason = `The evidence is mixed: supply scores ${supplyScore} and demand scores ${demandScore}, too close to name one side honestly. There is a backlog and a thin spot at the same time. Fix the clearest jam on each side, then recheck; the side that remains is the constraint.`;
  } else if (supplyScore > demandScore) {
    verdict = "supply";
    // F2: no causal marketing claim. The data shows a backlog; what
    // more marketing would do to sales is not in this data.
    verdictReason = `The business has more demand than it can serve well right now (supply ${supplyScore} against demand ${demandScore}). Work is already stuck waiting, so clear the backlog before adding more demand. What added marketing would do to sales cannot be read from this data.`;
  } else {
    verdict = "demand";
    verdictReason = `The business has room to serve more customers but not enough coming in (demand ${demandScore} against supply ${demandScore}). Whether more marketing creates more sales depends on the channel, the offer, and the close rate, so test it as an experiment and measure the result.`;
  }

  const confidenceReasons: string[] = [
    `Supply ${supplyScore} against demand ${demandScore} across ${sampleSize} records.`,
  ];
  if (materialAmount > 0) confidenceReasons.push(`${money(materialAmount)} sits behind the signals.`);
  for (const f of sourceFreshness.filter((x) => x.material)) {
    confidenceReasons.push(f.detail + (f.capsConfidence ? ` Fix: ${f.fix}` : ""));
  }
  if (unmappedCount > 0) confidenceReasons.push(`${unmappedCount} records are in unmapped stages and do not count yet.`);
  confidenceReasons.push(...capacityConfidenceReasons);
  const jobsMissingCost = (input.jobs ?? []).filter((j) => j.revenue > 0 && !(j.cost > 0)).length;
  if (jobsMissingCost > 0) {
    confidenceReasons.push(`${jobsMissingCost} job${jobsMissingCost === 1 ? " has" : "s have"} revenue with no recorded cost, so no dollar upside is modeled from job margin.`);
  }
  let confidence: ConstraintAnalysis["confidence"];
  if (verdict === "insufficient") {
    confidence = "low";
  } else if (verdict === "mixed") {
    confidence = sampleSize >= 8 ? "medium" : "low";
  } else if (margin >= 3 && sampleSize >= 8 && unmappedShare < 0.2 && confidenceCap === "high") {
    confidence = "high";
  } else if (margin >= 1.5 && sampleSize >= 5) {
    confidence = "medium";
  } else {
    confidence = "low";
  }
  if (unmappedShare >= 0.34 && confidence === "high") confidence = "medium";
  if (confidenceCap === "medium" && confidence === "high") confidence = "medium";
  // A confirmed-empty capacity feed is known coverage, not a cap;
  // ambiguous, duplicated, or invalid capacity is.
  if (confidence === "high" &&
      (invalidCapacity || capacityConfidence === "medium" || jobsMissingCost > 0)) {
    confidence = "medium";
  }

  // --- Funnel stages ---------------------------------------------------------
  const funnel: FunnelStage[] = [
    {
      stage: "lead-gen",
      label: "Lead generation",
      measured: `${openDeals.length} open deals, ${newLeads.length} of them new leads, ${money(openDeals.reduce((s, d) => s + d.value, 0))} open value`,
      detail:
        mappedDeals === 0
          ? "No mapped deals recorded yet, so lead generation cannot be judged."
          : openDeals.length === 0
            ? "Nothing is in the pipeline."
            : newLeads.length === 0
              ? "No new leads in the pipeline; everything open is already partway through."
              : "New leads are coming in.",
      health: mappedDeals === 0 ? "unknown" : openDeals.length < 3 || newLeads.length === 0 ? "weak" : "good",
    },
    {
      stage: "conversion",
      label: "Sales and conversion",
      measured: conversion.detail,
      detail:
        windowQuotes.length < 3
          ? "Too few decided quotes to judge the close rate."
          : conversionRate !== null && conversionRate < 0.5
            ? "More than half of decided quotes are lost."
            : "Quotes are closing at a healthy rate.",
      health: windowQuotes.length < 3 ? "unknown" : conversionRate !== null && conversionRate < 0.5 ? "weak" : "good",
    },
    {
      stage: "fulfilment",
      label: "Fulfilment",
      measured: `${completedOrders.length} orders completed, ${committedOrders.length} committed (${money(committedValue)}), ${overdueOrders.length} overdue, ${awaitingParts.length} waiting on parts${capacityOverloaded ? `, ${round1(outstandingBookedHours)} booked hours against 0 net available hours (over capacity)` : utilization !== null ? `, ${Math.round(utilization * 100)}% of hours booked` : ""}`,
      detail:
        input.orders.length === 0 && capacityRows.length === 0
          ? "No orders or booked hours recorded yet, so fulfilment cannot be judged."
          : overdueOrders.length > 0
            ? "Orders are missing their delivery dates."
            : capacityOverloaded
              ? "Booked hours remain with no net capacity left, so new work queues behind current work."
              : capacityFull
                ? "Booked hours fill the week, so new work queues behind current work."
                : awaitingParts.length > 0
                  ? "Orders are waiting on parts before they can move."
                  : "Orders are moving on time.",
      health:
        input.orders.length === 0 && capacityRows.length === 0
          ? "unknown"
          : overdueOrders.length > 0 || awaitingParts.length > 0 || capacityFull
            ? "weak"
            : "good",
    },
    {
      stage: "collection",
      label: "Invoices and cash",
      measured: `${paidInvoices.length} of ${input.invoices.length} invoices fully paid, ${money(overdueInvoices.reduce((s, i) => s + i.owed, 0))} overdue`,
      detail:
        input.invoices.length === 0
          ? "No invoices recorded yet, so collection cannot be judged."
          : overdueInvoices.length > 0
            ? "Cash is stuck in invoices that are past due."
            : "Invoices are being paid on time.",
      health: input.invoices.length === 0 ? "unknown" : overdueInvoices.length > 0 ? "weak" : "good",
    },
    {
      stage: "support",
      label: "Support and retention",
      measured: `${openTickets.length} open tickets, ${overdueTickets.length} of them overdue`,
      detail:
        input.tickets.length === 0
          ? "No support tickets recorded yet, so support cannot be judged."
          : overdueTickets.length > 0
            ? "Customers are waiting past the date they were promised."
            : "Tickets are being answered on time.",
      health: input.tickets.length === 0 ? "unknown" : overdueTickets.length > 0 ? "weak" : "good",
    },
  ];

  // The bottleneck comes from the winning side only (ID 25): the
  // funnel stage carrying the strongest winning-side signal score,
  // earliest in the funnel on a tie. Mixed and insufficient verdicts
  // name no bottleneck rather than pairing a side with the other
  // side's stage.
  const signalStage: Record<string, FunnelStageKey> = {
    "thin-pipeline": "lead-gen",
    "stale-deals": "lead-gen",
    "idle-capacity": "lead-gen",
    "low-conversion": "conversion",
    "overdue-orders": "fulfilment",
    "awaiting-parts": "fulfilment",
    "capacity-full": "fulfilment",
    "overdue-tasks": "fulfilment",
    "overdue-invoices": "collection",
    "overdue-tickets": "support",
  };
  let bottleneck: ConstraintAnalysis["bottleneck"] = null;
  if (verdict === "supply" || verdict === "demand") {
    // Rank by the strongest single signal in the stage, with the
    // stage total as the tiebreak, so one hard block outranks two
    // nudges in a neighbouring stage.
    const stageBest = new Map<FunnelStageKey, number>();
    const stageTotal = new Map<FunnelStageKey, number>();
    for (const s of signals) {
      if (s.side !== verdict) continue;
      const stage = signalStage[s.id];
      if (!stage) continue;
      stageBest.set(stage, Math.max(stageBest.get(stage) ?? 0, s.score));
      stageTotal.set(stage, (stageTotal.get(stage) ?? 0) + s.score);
    }
    let best = 0;
    let bestTotal = 0;
    for (const key of FUNNEL_ORDER) {
      const score = stageBest.get(key) ?? 0;
      const total = stageTotal.get(key) ?? 0;
      const stage = funnel.find((f) => f.stage === key);
      if (!stage || score === 0) continue;
      if (score < best || (score === best && total <= bestTotal)) continue;
      best = score;
      bestTotal = total;
      bottleneck = { stage: key, label: stage.label, detail: stage.detail };
    }
  }

  // --- Limiting step (ID 28, R04) --------------------------------------------
  // No additive score. With a work queue, candidates are blocked or
  // waiting visits ranked lexicographically (overdue jobs affected,
  // oldest overdue, eligible labor, stable id); history is context
  // only, so a clear queue with 132 completed runs never ranks.
  // Without a queue (pure fixtures), a process carrying queued
  // hours or missed dates synthesizes the same candidate shape;
  // pain alone never makes a candidate.
  const processes = input.processes ?? [];
  const constrainedSide = verdict === "supply" ? "Supply" : verdict === "demand" ? "Demand" : null;
  const staleForRanking = sourceFreshness.some(
    (f) => f.material && (f.state === "outdated" || f.state === "future" || f.state === "error")
  );
  let constraintRanking: ConstraintRanking;
  if (input.workQueue) {
    constraintRanking = rankConstraintCandidates(input.workQueue, {
      verdict,
      stale: staleForRanking,
      asOf,
      users: input.workQueueUsers ?? [],
      // Conflicting duplicates stay visible to ranking so its
      // ambiguity check rejects that person's budget instead of
      // trusting the collapsed first row.
      capacity: [...capacityRows, ...conflictingCapacityRows],
    });
  } else {
    const legacyCandidates: ConstraintCandidate[] = processes
      .filter((proc) => (proc.overdueCount ?? 0) > 0 || (proc.queuedHours ?? 0) > 0)
      .map((proc) => {
        const overdueJobsAffected = proc.overdueCount ?? 0;
        const eligibleLaborMinutes = Math.round((proc.queuedHours ?? 0) * 60);
        const rootCauseEligible = proc.category !== "Operations";
        return {
          id: proc.id,
          title: proc.title,
          href: proc.href,
          mapId: proc.kind === "process tree" ? proc.id : "",
          workflowId: proc.kind === "workflow" ? proc.id : "",
          nodeId: "",
          stepId: "",
          category: proc.category,
          role: "",
          rootCauseEligible,
          ineligibleReason: rootCauseEligible
            ? ""
            : "Operations work is the root cause only when a dependency links it to the flow it supports. No dependency is linked here.",
          waitingVisits: overdueJobsAffected,
          blockedVisits: 0,
          unlinkedVisits: 0,
          overdueJobsAffected,
          oldestOverdueMinutes: 0,
          oldestWaitMinutes: 0,
          eligibleLaborMinutes,
          staffedCount: 0,
          uncovered: false,
          loadRatio: null,
          linkedJobs: [],
          visitKeys: [],
          historyCompletedRuns: proc.pain,
          evidence: {
            linkedJobs: [],
            role: "",
            action: `Work the queued jobs behind ${proc.title} first.`,
            defer: `Defer new starts into ${proc.title} until the queue clears.`,
            confidence: "low" as const,
            counterevidence: [
              `${proc.painLabel} of history is context only and does not rank.`,
              "No live work queue was read, so linked jobs and wait times are not shown.",
            ],
            experiment: {
              baseline: overdueJobsAffected,
              baselineLabel: `${overdueJobsAffected} missed due dates at ${proc.title}.`,
              metric: `Overdue jobs affected at ${proc.title}`,
              owner: "Operations lead",
              reviewDate: addDays(asOf, 7),
              outcome: null,
            },
          },
        };
      })
      .sort(
        (a, b) =>
          b.overdueJobsAffected - a.overdueJobsAffected ||
          b.oldestOverdueMinutes - a.oldestOverdueMinutes ||
          b.eligibleLaborMinutes - a.eligibleLaborMinutes ||
          a.id.localeCompare(b.id)
      );
    const winner =
      verdict === "mixed" || verdict === "insufficient" || verdict === "demand" || staleForRanking
        ? null
        : legacyCandidates.find((c) => c.rootCauseEligible) ?? null;
    constraintRanking = {
      candidates: legacyCandidates,
      winner,
      winnerReason: winner
        ? `${winner.title} ranks first on blocked and waiting work: ${winner.overdueJobsAffected} overdue jobs affected and ${winner.eligibleLaborMinutes} eligible labor minutes.`
        : verdict === "mixed" || verdict === "insufficient"
          ? `No winner while the evidence is ${verdict}.`
          : staleForRanking
            ? "No winner while a material source is stale."
            : "No winner: nothing is blocked or waiting right now.",
      queueRevision: "",
    };
  }
  const candidateOrder = new Map(constraintRanking.candidates.map((c, i) => [c.id, i]));
  const constrainedProcesses = (constrainedSide ? processesOnSide(processes, constrainedSide) : [])
    .slice()
    .sort((a, b) => {
      const ai = candidateOrder.get(a.id);
      const bi = candidateOrder.get(b.id);
      if (ai !== undefined || bi !== undefined) {
        return (ai ?? Number.MAX_SAFE_INTEGER) - (bi ?? Number.MAX_SAFE_INTEGER);
      }
      return 0; // keep the context order when no queue evidence names either
    });
  let limitingStep: ConstraintAnalysis["limitingStep"] = null;
  if (constraintRanking.winner) {
    const winner = constraintRanking.winner;
    limitingStep = {
      title: winner.title,
      href: winner.href,
      queuedHours: round1(winner.eligibleLaborMinutes / 60),
      overdueCount: winner.overdueJobsAffected,
      detail: `${constraintRanking.winnerReason} ${winner.evidence.action} ${winner.evidence.defer}`,
      candidateId: winner.id,
      evidence: winner.evidence,
    };
  }

  // --- Profit unlocked (ID 29) ------------------------------------------------
  const jobs = (input.jobs ?? []).filter((j) => j.revenue > 0);
  const assumptions: string[] = [];
  let contributionPerJob: number | null = null;
  // A10: dollar upside needs recorded cost. Revenue with no cost,
  // order value, and deal value never invent a margin percentage.
  const costedJobs = jobs.filter((j) => j.cost > 0 && Number.isFinite(j.margin));
  if (costedJobs.length > 0 && costedJobs.length === jobs.length) {
    contributionPerJob = costedJobs.reduce((s, j) => s + j.margin, 0) / costedJobs.length;
    assumptions.push(`Contribution per job is the average recorded job margin across ${costedJobs.length} jobs with recorded cost.`);
  } else if (jobs.length > 0) {
    assumptions.push("Some jobs record revenue with no cost, so contribution per job is withheld until job costs are recorded. No dollar upside is modeled from incomplete cost.");
  } else {
    assumptions.push("No job margins with recorded cost yet, so contribution per job is withheld. Order and deal values alone do not prove margin.");
  }
  let avgHoursPerJob: number | null = null;
  if (committedHours !== null && committedOrders.length > 0 && committedHours > 0) {
    avgHoursPerJob = committedHours / committedOrders.length;
    assumptions.push("Hours per job come from booked hours on committed orders.");
  } else if (jobs.some((j) => (j.hours ?? 0) > 0)) {
    const withHours = jobs.filter((j) => (j.hours ?? 0) > 0);
    avgHoursPerJob = withHours.reduce((s, j) => s + (j.hours ?? 0), 0) / withHours.length;
    assumptions.push("Hours per job come from recorded job hours.");
  } else if (bookedHours > 0 && completedOrders.length > 0) {
    avgHoursPerJob = bookedHours / completedOrders.length;
    assumptions.push("Hours per job spread booked hours across completed orders.");
  }
  const expectedWins = openDeals.length * (conversionRate ?? 0.5);
  // F2 (Dec 16 review): profit is a labeled modeled scenario, never
  // a headline that survives an inconclusive diagnosis.
  // - Insufficient evidence: no dollar profit figure anywhere in
  //   this object, the dashboard answer, or the assistant handoff
  //   built from it. Amount, margin, and scenarios are withheld.
  // - Mixed evidence: separate labeled supply and demand scenarios,
  //   no single headline amount.
  // - Supply: the model runs only on an explicit capacity change
  //   the user enters (added or freed hours). No default slice of
  //   available hours is treated as new capacity.
  // Every scenario exposes margin per job, added hours, the demand
  // ceiling, and change cost beside its assumptions.
  const backlogOrders = input.orders.filter(
    (_, i) => orderMeaning[i] === "committed" || (orderMeaning[i] === "open" && isPast(input.orders[i].due, asOf))
  );
  const supplyDemandCeiling = Math.max(0, expectedWins + backlogOrders.length);
  function supplyScenario(): ProfitScenario {
    const label = "Supply scenario: add or free capacity";
    if (contributionPerJob === null || contributionPerJob <= 0) {
      return {
        id: "supply", label, amount: null, incrementalJobs: 0, contributionPerJob: null,
        addedHours: options.extraCapacityHours ?? null, demandCeilingJobs: round1(supplyDemandCeiling),
        changeCost, cappedBy: "missing margin data",
        detail: `${label}. No modeled amount yet: record job revenue and cost so contribution per job is real instead of guessed. Demand ceiling from pipeline and backlog: about ${round1(supplyDemandCeiling)} jobs. change cost entered: ${money(changeCost)}.`,
        assumptions,
      };
    }
    if (options.extraCapacityHours === undefined) {
      return {
        id: "supply", label, amount: null, incrementalJobs: 0,
        contributionPerJob: Math.round(contributionPerJob),
        addedHours: null, demandCeilingJobs: round1(supplyDemandCeiling),
        changeCost, cappedBy: "explicit capacity change required",
        detail: `${label}. No modeled amount until you enter the added or freed hours you are considering. Margin assumption: ${money(contributionPerJob)} contribution per job. Demand ceiling from pipeline and backlog: about ${round1(supplyDemandCeiling)} jobs. change cost entered: ${money(changeCost)}. Enter added hours and the scenario will size itself from those hours, not from a default slice of the week.`,
        assumptions,
      };
    }
    const extraHours = Math.max(0, options.extraCapacityHours);
    if (avgHoursPerJob === null) {
      return {
        id: "supply", label, amount: null, incrementalJobs: 0,
        contributionPerJob: Math.round(contributionPerJob),
        addedHours: round1(extraHours), demandCeilingJobs: round1(supplyDemandCeiling),
        changeCost, cappedBy: "missing hours per job",
        detail: `${label}. No modeled amount yet: hours per job are not recorded, so added hours cannot be turned into jobs. Record booked hours per order or job hours, then recheck. Demand ceiling from pipeline and backlog: about ${round1(supplyDemandCeiling)} jobs.`,
        assumptions,
      };
    }
    const hoursPerJob = avgHoursPerJob;
    const scenarioAssumptions = assumptions;
    const capacityJobs = extraHours / hoursPerJob;
    const incrementalJobs = Math.min(capacityJobs, supplyDemandCeiling);
    const amount = Math.round(incrementalJobs * contributionPerJob - changeCost);
    const cappedBy = incrementalJobs < capacityJobs ? "demand" : "extra capacity";
    return {
      id: "supply", label, amount, incrementalJobs: round1(incrementalJobs),
      contributionPerJob: Math.round(contributionPerJob),
      addedHours: round1(extraHours), demandCeilingJobs: round1(supplyDemandCeiling),
      changeCost, cappedBy,
      detail: `${label} (modeled, not a forecast). ${round1(extraHours)} added or freed hours at ${round1(hoursPerJob)} hours per job complete about ${round1(incrementalJobs)} more jobs at ${money(contributionPerJob)} contribution each. Demand ceiling: about ${round1(supplyDemandCeiling)} jobs from expected pipeline wins plus backlog, so the cap is ${cappedBy === "demand" ? "demand already in the pipeline and backlog" : "the added hours themselves"}. Less change cost of ${money(changeCost)}. Modeled profit: ${money(amount)}.`,
      assumptions: scenarioAssumptions,
    };
  }
  function demandScenario(): ProfitScenario {
    const label = "Demand scenario: reach the wins target";
    const wantedJobs = Math.max(0, targetWins - windowAccepted.length) + Math.max(0, 3 - openDeals.length);
    if (contributionPerJob === null || contributionPerJob <= 0) {
      return {
        id: "demand", label, amount: null, incrementalJobs: 0, contributionPerJob: null,
        addedHours: null, demandCeilingJobs: round1(wantedJobs),
        changeCost, cappedBy: "missing margin data",
        detail: `${label}. No modeled amount yet: record job revenue and cost so contribution per job is real instead of guessed. Demand ceiling to the target: about ${round1(wantedJobs)} jobs. change cost entered: ${money(changeCost)}.`,
        assumptions,
      };
    }
    const spareHours = capacityRows.length > 0 ? Math.max(0, netAvailableHours - bookedHours) : null;
    if (avgHoursPerJob === null || spareHours === null) {
      return {
        id: "demand", label, amount: null, incrementalJobs: 0,
        contributionPerJob: Math.round(contributionPerJob),
        addedHours: null, demandCeilingJobs: round1(wantedJobs),
        changeCost, cappedBy: avgHoursPerJob === null ? "missing hours per job" : "missing capacity",
        detail: `${label}. No modeled amount yet: ${avgHoursPerJob === null ? "hours per job are not recorded" : "net capacity after leave and planned commitments is not recorded"}, so spare capacity cannot be turned into jobs. Record those hours, then recheck. Demand ceiling to the target: about ${round1(wantedJobs)} jobs.`,
        assumptions,
      };
    }
    const spareJobs = spareHours / avgHoursPerJob;
    const incrementalJobs = Math.min(wantedJobs, spareJobs);
    const amount = Math.round(incrementalJobs * contributionPerJob - changeCost);
    const cappedBy = incrementalJobs < wantedJobs ? "spare capacity" : "demand target";
    const addedHours = avgHoursPerJob !== null ? round1(incrementalJobs * avgHoursPerJob) : null;
    return {
      id: "demand", label, amount, incrementalJobs: round1(incrementalJobs),
      contributionPerJob: Math.round(contributionPerJob),
      addedHours, demandCeilingJobs: round1(wantedJobs),
      changeCost, cappedBy,
      detail: `${label} (modeled, not a forecast). Reaching the target of ${targetWins} wins adds about ${round1(incrementalJobs)} completed jobs at ${money(contributionPerJob)} contribution each. Demand ceiling to the target: about ${round1(wantedJobs)} jobs, capped by ${cappedBy === "spare capacity" ? "spare booked capacity" : "the demand target"}. Hours those jobs need: ${addedHours === null ? "unknown until hours per job are recorded" : `${addedHours} hours`}${spareHours !== null ? ` against ${round1(spareHours)} spare net hours` : ""}. Less change cost of ${money(changeCost)}. Modeled profit: ${money(amount)}. This sizes the target; it does not claim any marketing change will produce those wins.`,
      assumptions,
    };
  }
  let profitUnlocked: ConstraintAnalysis["profitUnlocked"];
  if (verdict === "insufficient") {
    profitUnlocked = {
      amount: null, incrementalJobs: 0, contributionPerJob: null,
      addedHours: null, demandCeilingJobs: null,
      cappedBy: "insufficient evidence", changeCost,
      detail: "No profit figure is shown while the evidence is insufficient. Fix the named source problems and record the missing leads, quotes, orders, and hours first. Once a side earns the call, a labeled modeled scenario will appear here with its margin, added hours, demand ceiling, change cost, and assumptions.",
      assumptions: [],
      scenarios: [],
    };
  } else if (verdict === "mixed") {
    const scenarios = [supplyScenario(), demandScenario()];
    profitUnlocked = {
      amount: null, incrementalJobs: 0,
      contributionPerJob: contributionPerJob !== null && contributionPerJob > 0 ? Math.round(contributionPerJob) : null,
      addedHours: options.extraCapacityHours ?? null,
      demandCeilingJobs: round1(supplyDemandCeiling),
      cappedBy: "mixed evidence: separate scenarios", changeCost,
      detail: "Mixed evidence gets no single profit headline. " + scenarios.map((x) => x.detail).join(" "),
      assumptions,
      scenarios,
    };
  } else {
    const scenario = verdict === "demand" ? demandScenario() : supplyScenario();
    profitUnlocked = {
      amount: scenario.amount, incrementalJobs: scenario.incrementalJobs,
      contributionPerJob: scenario.contributionPerJob,
      addedHours: scenario.addedHours, demandCeilingJobs: scenario.demandCeilingJobs,
      cappedBy: scenario.cappedBy, changeCost,
      detail: scenario.detail,
      assumptions: scenario.assumptions,
      scenarios: [scenario],
    };
  }

  // --- Prescriptions -----------------------------------------------------------
  const prescriptions: ConstraintPrescription[] = [];
  // Zero net capacity with booked load outstanding is tighter than
  // any percentage: it must block add-more-leads advice the same
  // way a 95 percent week does.
  const capacityTight = capacityFull;
  if (verdict === "supply") {
    if (bottleneck?.stage === "collection") {
      prescriptions.push({
        title: "Chase the overdue invoices first",
        detail: `There is ${money(overdueInvoices.reduce((s, i) => s + i.owed, 0))} sitting in invoices past their due date. That cash pays for the capacity you need, so collect it before spending on anything else.`,
        side: "supply",
      });
    }
    if (bottleneck?.stage === "support") {
      prescriptions.push({
        title: "Clear the oldest high-priority tickets first",
        detail: "Waiting customers are the loudest sign the business cannot keep up. Work the overdue tickets in order, oldest first, before taking on new work.",
        side: "supply",
      });
    }
    if (limitingStep) {
      prescriptions.push({
        title: `Unblock ${limitingStep.title}`,
        detail: limitingStep.detail,
        side: "supply",
      });
    }
    prescriptions.push({
      title: "Raise prices first and fastest",
      detail: "A higher price slows new demand to what you can serve and pays for the capacity to serve it. It is the fastest lever on the supply side.",
      side: "supply",
    });
    prescriptions.push({
      title: "Add capacity through technology, training, or headcount",
      detail: "Technology lets one person do more, training lifts the team you have, and hiring adds hands. Pick the one that unblocks the bottleneck stage, not all three at once.",
      side: "supply",
    });
    prescriptions.push({
      title: "Change one-to-one service into one-to-many",
      detail: "Where the work is the same for every customer, do it once for many instead of once per customer, so capacity stops being the limit.",
      side: "supply",
    });
    prescriptions.push({
      title: "Get founder-only work off the founder",
      detail: "Map the steps only the owner can do, and hand the rest to the team. Every step that needs only the owner is a queue that cannot grow.",
      side: "supply",
    });
  } else if (verdict === "demand") {
    if (capacityTight) {
      prescriptions.push({
        title: "Check booked hours before adding leads",
        detail: `${capacityOverloaded ? capacityLoadPhrase : `${Math.round((utilization ?? 0) * 100)}% of available hours are already booked`}. New leads would queue behind current work, so free or add capacity first, then market.`,
        side: "demand",
      });
    }
    if (bottleneck?.stage === "lead-gen" || bottleneck === null) {
      prescriptions.push({
        title: "Fix the funnel leak first",
        detail: "Follow up the deals sitting with no next step before buying more leads. A leak at the top wastes everything poured in after it.",
        side: "demand",
      });
      if (!capacityTight) {
        prescriptions.push({
          title: "Put more into marketing",
          detail: "Warm outreach to people who know you, cold outreach, content, and paid ads. Pick the channel that already works and do more of it before trying a new one.",
          side: "demand",
        });
      }
    }
    if (bottleneck?.stage === "conversion") {
      prescriptions.push({
        title: "Fix the sales process before adding headcount",
        detail: "More salespeople cannot fix a process that loses quotes. Tighten follow-up, the proposal, and the close before hiring.",
        side: "demand",
      });
    }
    if (conversionRate !== null && conversionRate >= 0.5 && !capacityTight) {
      prescriptions.push({
        title: "Raise price to afford the cost of acquiring customers",
        detail: "Quotes are closing well, so a higher price still wins the work and leaves more to spend on finding the next customer.",
        side: "demand",
      });
    }
  } else if (verdict === "mixed") {
    prescriptions.push({
      title: "Fix the clearest jam on each side, then recheck",
      detail: "Supply and demand evidence tie, so one fix will not settle it. Clear the oldest backlog item and follow up the stalest deal this week, then run the finder again.",
      side: "supply",
    });
    if (capacityTight) {
      prescriptions.push({
        title: "Do not buy more leads into a full week",
        detail: `${capacityLoadPhrase.charAt(0).toUpperCase() + capacityLoadPhrase.slice(1)}. Capacity work comes before marketing while the evidence is mixed.`,
        side: "supply",
      });
    }
  } else {
    prescriptions.push({
      title: "Get the numbers in first",
      detail: "Record leads, quotes, orders, and invoices in Actus and the finder will name the constraint from real data. Right now there is not enough to call it.",
      side: "supply",
    });
    if (unmappedCount > 0) {
      prescriptions.push({
        title: "Map the unmapped stages",
        detail: `These stages do not count yet: ${unmappedStages.map((u) => `${u.source}: ${u.stage}`).join(", ")}. Map each one to open, committed, completed, or cancelled below.`,
        side: "supply",
      });
    }
    if (capacity.status === "missing") {
      prescriptions.push({
        title: "Add booked and available hours",
        detail: "Capacity in hours is what separates a real backlog from a busy feeling. Fill in Capacity planning for each person this week.",
        side: "supply",
      });
    }
  }

  // --- Owner, experiment, dashboard six questions (ID 30) ----------------------
  const experiments = input.experiments ?? [];
  const activeExperiment = experiments.find((e) => e.status === "active") ?? null;
  const latestExperiment = activeExperiment ?? experiments[0] ?? null;
  const override = input.override ?? null;
  const owner = activeExperiment?.owner || override?.owner || "";
  const verdictLabel =
    verdict === "supply"
      ? "Supply constrained"
      : verdict === "demand"
        ? "Demand constrained"
        : verdict === "mixed"
          ? "Mixed evidence"
          : "Insufficient evidence";
  const interventionResult = latestExperiment
    ? latestExperiment.status === "completed"
      ? `${latestExperiment.title}: ${latestExperiment.targetMetric} moved from a baseline of ${latestExperiment.baselineValue} to ${latestExperiment.resultValue ?? "no result recorded"} against a target of ${latestExperiment.targetValue}. ${latestExperiment.resultNote}`.trim()
      : `${latestExperiment.title} is running with ${latestExperiment.owner || "no owner named"} until review on ${latestExperiment.reviewDate || "no review date set"}. Baseline ${latestExperiment.targetMetric}: ${latestExperiment.baselineValue}, target ${latestExperiment.targetValue}.`
    : "No experiment yet. Turn the top prescription into one with an owner, a target, and a review date, and the result will be compared with today's baseline here.";

  return {
    verdict,
    confirmedVerdict: override?.verdict ?? "",
    verdictReason: override
      ? `${verdictReason} The owner confirmed ${override.verdict}: ${override.cause} Evidence: ${override.evidence} Review by ${override.reviewDate}.`
      : verdictReason,
    confidence,
    confidenceReasons,
    measuredAt: asOf,
    scores: { supply: supplyScore, demand: demandScore },
    signals,
    funnel,
    bottleneck,
    prescriptions: prescriptions.slice(0, 4),
    constrainedProcesses,
    operationsProcesses: processesOnSide(processes, "Operations"),
    categoryCounts: countCategories(processes),
    coverage: {
      deals: input.deals.length,
      quotes: input.quotes.length,
      orders: input.orders.length,
      invoices: input.invoices.length,
      tickets: input.tickets.length,
      tasks: input.tasks.length,
    },
    evidence: {
      sampleSize,
      materialAmount,
      freshnessDays,
      sourceFreshness,
      confidenceCap,
      unmappedCount,
      unmappedShare: round1(unmappedShare * 100) / 100,
      notes: evidenceNotes,
    },
    stageMeanings,
    unmappedStages,
    capacity,
    conversion,
    profitUnlocked,
    limitingStep,
    constraintRanking,
    workQueue: {
      revision: input.workQueue?.revision ?? "",
      generatedAt: input.workQueue?.generatedAt ?? "",
      summary: input.workQueue?.summary ?? null,
    },
    owner,
    experiment: latestExperiment,
    experiments,
    override,
    sourceStatus,
    dashboard: {
      limitingGrowth: override
        ? `${verdictLabel} by the numbers; owner confirmed ${override.verdict}. ${override.cause}`
        : `${verdictLabel}${bottleneck ? ` at ${bottleneck.label}` : ""}. ${verdictReason}`,
      evidence: `Supply ${supplyScore} against demand ${demandScore}, ${confidence} confidence, from ${sampleSize} records${materialAmount > 0 ? ` and ${money(materialAmount)} behind the signals` : ""}. ${signals.map((s) => s.label).join("; ") || "No strong signals yet."}${evidenceNotes.length > 0 ? " " + evidenceNotes.join(" ") : ""}`,
      process: limitingStep
        ? limitingStep.detail
        : constrainedProcesses.length > 0
          ? `${constraintRanking.winnerReason} ${constrainedProcesses[0].title} is listed first on the ${verdict} side as context.`
          : "No limiting process named yet. Categorize workflows as Demand, Supply, or Operations and the process on the constrained side will rank here.",
      profitUnlocked: profitUnlocked.detail,
      owner: owner
        ? `${owner} owns the current intervention${activeExperiment ? ` (${activeExperiment.title}, review ${activeExperiment.reviewDate || "date not set"})` : ""}.`
        : "No owner assigned yet. Name one owner for the intervention so the constraint has a person, not a page.",
      interventionResult,
    },
  };
}
