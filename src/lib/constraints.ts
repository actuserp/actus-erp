// Constraint finder rules engine (Dec 10, 2026, constraint feature).
//
// The Hormozi supply/demand triage, as rules over the ERP's own data.
// The business is either supply constrained or demand constrained,
// never both at the same time:
//
//   - Supply constrained: customers, but not enough capacity. The
//     doubling test says doubling marketing would create a mess, not
//     double sales. In the data that looks like orders past their
//     delivery date, orders waiting on parts, high-priority tickets
//     going stale, cash stuck in overdue invoices, and work stuck in
//     process steps past its due date.
//   - Demand constrained: space, but not enough customers. In the
//     data that looks like a thin pipeline, a low quote acceptance
//     rate, deals sitting with no next step, and no open orders at all.
//
// The verdict comes from real ERP data only. When the data cannot
// support a call, the verdict is "unknown" and the page says what is
// missing instead of inventing a constraint. No Goldratt or The Goal
// wording anywhere in user-facing copy: no primary Hormozi source
// names them, and his version is his own small-business application
// of the idea.
//
// The engine is two layers so the rules stay testable without a
// database: loadConstraintInput reads the databases, and
// analyzeConstraints is pure over the loaded rows plus an as-of date
// (dates are YYYY-MM-DD strings and compare lexicographically).
// Money is in the install's currency; amounts are formatted with a
// plain dollar sign, the same as the rest of the app.

import type { ActusDb } from "./db";
import { getDbRows } from "./saved-search";
import { localToday } from "./crm-server";
import {
  countCategories,
  loadCategorizedProcesses,
  processesOnSide,
  type CategorizedProcess,
  type CategoryCounts,
} from "./process-categories";

// ---------------------------------------------------------------------------
// Input rows (plain values, resolved by column label)
// ---------------------------------------------------------------------------

export type ConstraintDeal = { stage: string; value: number; next: string };
export type ConstraintQuote = { status: string; total: number };
export type ConstraintOrder = { status: string; due: string; total: number };
export type ConstraintInvoice = { status: string; due: string; owed: number };
export type ConstraintTicket = { status: string; priority: string; due: string };
export type ConstraintTask = { status: string; due: string };

export type ConstraintInput = {
  deals: ConstraintDeal[];
  quotes: ConstraintQuote[];
  orders: ConstraintOrder[];
  invoices: ConstraintInvoice[];
  tickets: ConstraintTicket[];
  tasks: ConstraintTask[];
  // Workflows and process trees with their supply, demand, or
  // operations category. Optional so older callers and fixtures keep
  // working; the page prompts to categorize when none are tagged.
  processes?: CategorizedProcess[];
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

export type ConstraintSignal = {
  id: string;
  label: string;
  side: ConstraintSide;
  detail: string;
  // 3 is a hard block (a mess if marketing doubled), 2 is a real jam,
  // 1 is a nudge. The verdict weights add these up.
  weight: 1 | 2 | 3;
  count: number;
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
  verdict: ConstraintSide | "unknown";
  verdictReason: string;
  confidence: "high" | "medium" | "low";
  measuredAt: string;
  signals: ConstraintSignal[];
  funnel: FunnelStage[];
  bottleneck: { stage: FunnelStageKey; label: string; detail: string } | null;
  prescriptions: ConstraintPrescription[];
  // Processes sitting on the constrained side, most painful first.
  // Empty when the verdict is unknown or nothing is categorized yet.
  constrainedProcesses: CategorizedProcess[];
  // Operations processes support both sides, so they are listed as
  // supporting signals and never named as the constraint.
  operationsProcesses: CategorizedProcess[];
  categoryCounts: CategoryCounts;
  coverage: { deals: number; quotes: number; orders: number; invoices: number; tickets: number; tasks: number };
};

const OPEN_DEAL_STAGES = ["New lead", "Contacted", "Qualified", "Proposal", "Negotiation"];
const EARLY_DEAL_STAGES = ["New lead", "Contacted"];

function isPast(date: string, asOf: string): boolean {
  return date !== "" && date < asOf;
}

function daysLate(due: string, asOf: string): number {
  const ms = Date.parse(asOf + "T00:00:00Z") - Date.parse(due + "T00:00:00Z");
  return Math.max(0, Math.round(ms / 86400000));
}

function money(n: number): string {
  return "$" + Math.round(n).toLocaleString("en-US");
}

function num(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v.replace(/[$,]/g, ""));
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : v == null ? "" : String(v);
}

// ---------------------------------------------------------------------------
// Loading: read the six sources through getDbRows, resolving columns by
// label so a column reorder does not break the engine. A database that
// does not exist reads as empty. Rows carry an Entity value where the
// database has one; when an entity label is given, rows for another
// entity are left out. Databases with no Entity column read whole,
// the same as the chatbot's context.
// ---------------------------------------------------------------------------

async function rowsByLabel(
  db: ActusDb,
  dbKey: string,
  entityLabel: string | null
): Promise<Record<string, unknown>[]> {
  let data: Awaited<ReturnType<typeof getDbRows>>;
  try {
    data = await getDbRows(db, dbKey);
  } catch {
    return [];
  }
  if (!data) return [];
  const byLabel = new Map<string, string>();
  for (const c of data.cols) byLabel.set(c.label, c.id);
  const entityCol = byLabel.get("Entity");
  const out: Record<string, unknown>[] = [];
  for (const row of data.rows) {
    const values: Record<string, unknown> = {};
    for (const [label, id] of byLabel) values[label] = row.values[id] ?? "";
    if (entityLabel && entityCol) {
      const ent = str(row.values[entityCol]);
      if (ent !== "" && ent !== entityLabel) continue;
    }
    out.push(values);
  }
  return out;
}

export async function loadConstraintInput(db: ActusDb, entityLabel: string | null = null): Promise<ConstraintInput> {
  const [deals, quotes, orders, invoices, tickets, tasks] = await Promise.all([
    rowsByLabel(db, "crm:deals", entityLabel),
    rowsByLabel(db, "sales:quotes-and-proposals", entityLabel),
    rowsByLabel(db, "sales:sales-orders", entityLabel),
    rowsByLabel(db, "accounting:invoices-and-payments", entityLabel),
    rowsByLabel(db, "crm:support-tickets", entityLabel),
    rowsByLabel(db, "projects:tasks", entityLabel),
  ]);
  return {
    deals: deals.map((r) => ({ stage: str(r["Stage"]), value: num(r["Value"]), next: str(r["Next step"]) })),
    quotes: quotes.map((r) => ({ status: str(r["Status"]), total: num(r["Total"]) })),
    orders: orders.map((r) => ({ status: str(r["Status"]), due: str(r["Delivery due"]), total: num(r["Total"]) })),
    invoices: invoices.map((r) => ({ status: str(r["Status"]), due: str(r["Due date"]), owed: num(r["Amount owed"]) })),
    tickets: tickets.map((r) => ({ status: str(r["Status"]), priority: str(r["Priority"]), due: str(r["Due"]) })),
    tasks: tasks.map((r) => ({ status: str(r["Status"]), due: str(r["Due"]) })),
  };
}

/** The entity a constraints request reads: the requested active
 *  entity when the user may access it, else their default entity.
 *  The ERP entity switcher stores the active pick in the browser, so
 *  the page sends it and the server validates it here. Reading the
 *  session default instead showed an empty entity while the user was
 *  working in Demo. */
export function resolveConstraintEntity(
  session: { entities: string[]; defaultEntity: string },
  requested: string | null | undefined
): string {
  const want = typeof requested === "string" ? requested.trim() : "";
  if (want && session.entities.includes(want)) return want;
  return session.defaultEntity;
}

export async function analyzeConstraints(db: ActusDb, entityLabel: string | null = null, asOf: string = localToday()): Promise<ConstraintAnalysis> {
  const input = await loadConstraintInput(db, entityLabel);
  input.processes = await loadCategorizedProcesses(db, entityLabel);
  return analyzeConstraintInput(input, asOf);
}

// ---------------------------------------------------------------------------
// The rules
// ---------------------------------------------------------------------------

const FUNNEL_ORDER: FunnelStageKey[] = ["lead-gen", "conversion", "fulfilment", "collection", "support"];

export function analyzeConstraintInput(input: ConstraintInput, asOf: string = localToday()): ConstraintAnalysis {
  const signals: ConstraintSignal[] = [];

  // --- Supply signals -------------------------------------------------------
  const overdueOrders = input.orders.filter((o) => o.status !== "Delivered" && isPast(o.due, asOf));
  if (overdueOrders.length > 0) {
    const worst = Math.max(...overdueOrders.map((o) => daysLate(o.due, asOf)));
    const value = overdueOrders.reduce((s, o) => s + o.total, 0);
    signals.push({
      id: "overdue-orders",
      label: "Orders past their delivery date",
      side: "supply",
      detail: `${overdueOrders.length} order${overdueOrders.length === 1 ? "" : "s"} past ${overdueOrders.length === 1 ? "its" : "their"} delivery date, oldest ${worst} day${worst === 1 ? "" : "s"} late, ${money(value)} in orders.`,
      weight: 3,
      count: overdueOrders.length,
    });
  }
  const awaitingParts = input.orders.filter((o) => o.status === "Awaiting parts");
  if (awaitingParts.length > 0) {
    signals.push({
      id: "awaiting-parts",
      label: "Orders waiting on parts",
      side: "supply",
      detail: `${awaitingParts.length} order${awaitingParts.length === 1 ? "" : "s"} cannot move until parts arrive.`,
      weight: 2,
      count: awaitingParts.length,
    });
  }
  const closedTicket = /^(resolved|closed|done|complete|completed|cancelled|canceled)$/i;
  const openTickets = input.tickets.filter((t) => t.status.trim() !== "" && !closedTicket.test(t.status.trim()));
  const overdueTickets = openTickets.filter((t) => isPast(t.due, asOf));
  if (overdueTickets.length > 0) {
    const high = overdueTickets.filter((t) => t.priority === "High").length;
    signals.push({
      id: "overdue-tickets",
      label: "Support tickets going stale",
      side: "supply",
      detail:
        `${overdueTickets.length} open ticket${overdueTickets.length === 1 ? "" : "s"} past ${overdueTickets.length === 1 ? "its" : "their"} due date` +
        (high > 0 ? `, ${high} of them high priority` : "") + ".",
      weight: high > 0 ? 3 : 2,
      count: overdueTickets.length,
    });
  }
  const overdueInvoices = input.invoices.filter((i) => i.owed > 0 && isPast(i.due, asOf));
  if (overdueInvoices.length > 0) {
    const owed = overdueInvoices.reduce((s, i) => s + i.owed, 0);
    signals.push({
      id: "overdue-invoices",
      label: "Cash stuck in overdue invoices",
      side: "supply",
      detail: `${overdueInvoices.length} invoice${overdueInvoices.length === 1 ? "" : "s"} past due with ${money(owed)} still owed.`,
      weight: 2,
      count: overdueInvoices.length,
    });
  }
  const overdueTasks = input.tasks.filter((t) => (t.status === "To do" || t.status === "In progress") && isPast(t.due, asOf));
  if (overdueTasks.length > 0) {
    signals.push({
      id: "overdue-tasks",
      label: "Work stuck in process steps",
      side: "supply",
      detail: `${overdueTasks.length} task${overdueTasks.length === 1 ? "" : "s"} past ${overdueTasks.length === 1 ? "its" : "their"} due date.`,
      weight: 1,
      count: overdueTasks.length,
    });
  }

  // --- Demand signals -------------------------------------------------------
  const openDeals = input.deals.filter((d) => OPEN_DEAL_STAGES.includes(d.stage));
  const newLeads = openDeals.filter((d) => EARLY_DEAL_STAGES.includes(d.stage));
  // A pipeline with deals in it but almost nothing open means the
  // business is short on customers. Zero deals at all is not a
  // demand signal, it is no data: the empty-data case must stay
  // unknown instead of inventing a constraint.
  if (input.deals.length > 0 && openDeals.length < 3) {
    signals.push({
      id: "thin-pipeline",
      label: "Thin pipeline",
      side: "demand",
      detail:
        openDeals.length === 0
          ? "No open deals at all. There is nothing in the pipeline to close."
          : `Only ${openDeals.length} open deal${openDeals.length === 1 ? "" : "s"} in the pipeline.`,
      weight: 3,
      count: openDeals.length,
    });
  }
  const decidedQuotes = input.quotes.filter((q) => q.status === "Accepted" || q.status === "Declined" || q.status === "Rejected");
  const acceptedQuotes = decidedQuotes.filter((q) => q.status === "Accepted");
  const conversionRate = decidedQuotes.length > 0 ? acceptedQuotes.length / decidedQuotes.length : null;
  if (decidedQuotes.length >= 3 && conversionRate !== null && conversionRate < 0.5) {
    signals.push({
      id: "low-conversion",
      label: "Low quote acceptance",
      side: "demand",
      detail: `Only ${acceptedQuotes.length} of ${decidedQuotes.length} decided quotes were accepted (${Math.round(conversionRate * 100)}%).`,
      weight: 3,
      count: decidedQuotes.length - acceptedQuotes.length,
    });
  }
  const staleDeals = openDeals.filter((d) => isPast(d.next, asOf));
  if (staleDeals.length > 0) {
    signals.push({
      id: "stale-deals",
      label: "Deals sitting with no next step",
      side: "demand",
      detail: `${staleDeals.length} open deal${staleDeals.length === 1 ? "" : "s"} past ${staleDeals.length === 1 ? "its" : "their"} next step date.`,
      weight: 1,
      count: staleDeals.length,
    });
  }
  const openOrders = input.orders.filter((o) => o.status === "In production" || o.status === "Awaiting parts");
  // No open orders while orders exist means the business has room to
  // serve more customers. Zero orders at all is no data, not a demand
  // signal: the empty-data case must stay unknown.
  if (input.orders.length > 0 && openOrders.length === 0 && overdueOrders.length === 0) {
    signals.push({
      id: "idle-capacity",
      label: "No open orders",
      side: "demand",
      detail: "Nothing is in production and nothing is waiting. There is room to serve more customers.",
      weight: 3,
      count: 0,
    });
  }

  // --- Verdict ---------------------------------------------------------------
  const supplyScore = signals.filter((s) => s.side === "supply").reduce((sum, s) => sum + s.weight, 0);
  const demandScore = signals.filter((s) => s.side === "demand").reduce((sum, s) => sum + s.weight, 0);
  const hasStrongSupply = signals.some((s) => s.side === "supply" && s.weight === 3);
  let verdict: ConstraintAnalysis["verdict"];
  let verdictReason: string;
  let confidence: ConstraintAnalysis["confidence"];
  if (supplyScore === 0 && demandScore === 0) {
    verdict = "unknown";
    verdictReason =
      "The data does not show a clear constraint yet. There is no backlog the business cannot serve, and no thin pipeline either, so nothing here earns the call. Add more leads, quotes, orders, and invoices and the finder will call it.";
    confidence = "low";
  } else if (supplyScore > 0 && hasStrongSupply && supplyScore >= demandScore) {
    verdict = "supply";
    verdictReason =
      "The business has more demand than it can serve well right now. Doubling marketing would create a mess, not double sales, because work is already stuck waiting.";
    confidence = supplyScore >= demandScore + 2 ? "high" : "medium";
  } else if (demandScore > supplyScore) {
    verdict = "demand";
    verdictReason =
      "The business has room to serve more customers but not enough coming in. Doubling marketing would double sales, because there is no backlog in the way.";
    confidence = demandScore >= supplyScore + 2 ? "high" : "medium";
  } else {
    verdict = "unknown";
    verdictReason =
      "The signals point both ways: there is a backlog and a thin spot at the same time, so neither side earns the call on its own. Fix the clearest jam first and the picture will sharpen.";
    confidence = "low";
  }

  // --- Funnel stages ---------------------------------------------------------
  const deliveredOrders = input.orders.filter((o) => o.status === "Delivered");
  const paidInvoices = input.invoices.filter((i) => i.owed === 0);
  const funnel: FunnelStage[] = [
    {
      stage: "lead-gen",
      label: "Lead generation",
      measured: `${openDeals.length} open deals, ${newLeads.length} of them new leads`,
      detail:
        input.deals.length === 0
          ? "No deals recorded yet, so lead generation cannot be judged."
          : openDeals.length === 0
            ? "Nothing is in the pipeline."
            : newLeads.length === 0
              ? "No new leads in the pipeline; everything open is already partway through."
              : "New leads are coming in.",
      health: input.deals.length === 0 ? "unknown" : openDeals.length < 3 || newLeads.length === 0 ? "weak" : "good",
    },
    {
      stage: "conversion",
      label: "Sales and conversion",
      measured:
        conversionRate === null
          ? `${decidedQuotes.length} decided quotes`
          : `${acceptedQuotes.length} of ${decidedQuotes.length} decided quotes accepted (${Math.round(conversionRate * 100)}%)`,
      detail:
        decidedQuotes.length < 3
          ? "Too few decided quotes to judge the close rate."
          : conversionRate !== null && conversionRate < 0.5
            ? "More than half of decided quotes are lost."
            : "Quotes are closing at a healthy rate.",
      health: decidedQuotes.length < 3 ? "unknown" : conversionRate !== null && conversionRate < 0.5 ? "weak" : "good",
    },
    {
      stage: "fulfilment",
      label: "Fulfilment",
      measured: `${deliveredOrders.length} orders delivered, ${overdueOrders.length} overdue, ${awaitingParts.length} waiting on parts`,
      detail:
        input.orders.length === 0
          ? "No orders recorded yet, so fulfilment cannot be judged."
          : overdueOrders.length > 0
            ? "Orders are missing their delivery dates."
            : awaitingParts.length > 0
              ? "Orders are waiting on parts before they can move."
              : "Orders are moving on time.",
      health: input.orders.length === 0 ? "unknown" : overdueOrders.length > 0 || awaitingParts.length > 0 ? "weak" : "good",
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

  // The bottleneck is the weakest funnel stage that has a signal behind
  // it: the highest signal weight, earliest in the funnel on a tie. A
  // stage with no data is never the bottleneck.
  const stageSignalWeight: Record<FunnelStageKey, number> = {
    "lead-gen": 0,
    conversion: 0,
    fulfilment: 0,
    collection: 0,
    support: 0,
  };
  const signalStage: Record<string, FunnelStageKey> = {
    "thin-pipeline": "lead-gen",
    "stale-deals": "lead-gen",
    "low-conversion": "conversion",
    "overdue-orders": "fulfilment",
    "awaiting-parts": "fulfilment",
    "overdue-tasks": "fulfilment",
    "overdue-invoices": "collection",
    "overdue-tickets": "support",
    "idle-capacity": "lead-gen",
  };
  for (const s of signals) {
    const stage = signalStage[s.id];
    if (stage) stageSignalWeight[stage] = Math.max(stageSignalWeight[stage], s.weight);
  }
  let bottleneck: ConstraintAnalysis["bottleneck"] = null;
  for (const key of FUNNEL_ORDER) {
    const stage = funnel.find((f) => f.stage === key);
    if (!stage || stage.health !== "weak" || stageSignalWeight[key] === 0) continue;
    if (!bottleneck || stageSignalWeight[key] > stageSignalWeight[bottleneck.stage]) {
      bottleneck = { stage: key, label: stage.label, detail: stage.detail };
    }
  }

  // --- Prescriptions (rules only; the AI chat adds ideas on top) ------------
  const prescriptions: ConstraintPrescription[] = [];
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
    if (bottleneck?.stage === "lead-gen" || bottleneck === null) {
      prescriptions.push({
        title: "Fix the funnel leak first",
        detail: "Follow up the deals sitting with no next step before buying more leads. A leak at the top wastes everything poured in after it.",
        side: "demand",
      });
      prescriptions.push({
        title: "Put more into marketing",
        detail: "Warm outreach to people who know you, cold outreach, content, and paid ads. Pick the channel that already works and do more of it before trying a new one.",
        side: "demand",
      });
    }
    if (bottleneck?.stage === "conversion") {
      prescriptions.push({
        title: "Fix the sales process before adding headcount",
        detail: "More salespeople cannot fix a process that loses quotes. Tighten follow-up, the proposal, and the close before hiring.",
        side: "demand",
      });
    }
    if (conversionRate !== null && conversionRate >= 0.5) {
      prescriptions.push({
        title: "Raise price to afford the cost of acquiring customers",
        detail: "Quotes are closing well, so a higher price still wins the work and leaves more to spend on finding the next customer.",
        side: "demand",
      });
    }
  } else {
    prescriptions.push({
      title: "Get the numbers in first",
      detail: "Record leads, quotes, orders, and invoices in Actus and the finder will name the constraint from real data. Right now there is not enough to call it.",
      side: "supply",
    });
  }

  const processes = input.processes ?? [];
  const constrainedSide = verdict === "supply" ? "Supply" : verdict === "demand" ? "Demand" : null;
  return {
    verdict,
    verdictReason,
    confidence,
    measuredAt: asOf,
    signals,
    funnel,
    bottleneck,
    prescriptions: prescriptions.slice(0, 4),
    constrainedProcesses: constrainedSide ? processesOnSide(processes, constrainedSide) : [],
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
  };
}
