// C04: BPIC complete-order fixture.
//
// One synthetic order, end to end, in a third business: lead,
// outreach, diagnostic, issue, calendar, proposal, project,
// invoice, payment. Every stage links to the stage before it and
// carries the same entity tag, so the trace can be checked as a
// chain instead of as nine unrelated rows.
//
// The BPIC business is created third on purpose (Entity 3, after a
// demo business and an unrelated business). Capability and
// isolation must resolve by business, never by slot: the other two
// businesses carry records with the same search keyword, and the
// dashboard, search, export, and assistant surfaces must still
// return only the active business's records.
//
// All names are clearly fictional. Nothing here is seed data and
// nothing writes to a database: this is the fixture the C04 tests
// (and a future live rehearsal) build on. Stripe test mode stays
// pending when no test keys are configured; the mock webhook below
// proves idempotency only, and the real path is
// recordStripePayment in src/lib/stripe-payments.ts.

export type OrderStage =
  | "lead"
  | "outreach"
  | "diagnostic"
  | "issue"
  | "calendar"
  | "proposal"
  | "project"
  | "invoice"
  | "payment";

export const ORDER_STAGES: OrderStage[] = [
  "lead",
  "outreach",
  "diagnostic",
  "issue",
  "calendar",
  "proposal",
  "project",
  "invoice",
  "payment",
];

export type FixtureRecord = {
  stage: OrderStage | "workflow" | "other";
  /** Real database key the record would live in. */
  dbKey: string;
  id: string;
  title: string;
  entity: string;
  /** Previous stage record id, forming the trace chain. */
  prevId: string | null;
  status: string;
  amount?: number;
  due?: string;
  /** My Day open link, same shape crm-app.js builds. */
  open: string;
};

export type BpicOrderFixture = {
  businesses: { entity: string; legalName: string }[];
  /** The BPIC business, created third. */
  bpicEntity: string;
  trace: FixtureRecord[];
  workflow: FixtureRecord;
  /** Same-keyword records in the other businesses. */
  otherRecords: FixtureRecord[];
  /** Baseline the Doctor preview must never overwrite. */
  projects: { id: string; title: string; entity: string }[];
  tasks: { id: string; title: string; projectId: string; entity: string }[];
  journal: { debit: number; credit: number };
};

const E1 = "Entity 1";
const E2 = "Entity 2";
const E3 = "Entity 3";
export const FIXTURE_KEYWORD = "Harbor";

export function buildBpicOrderFixture(): BpicOrderFixture {
  const trace: FixtureRecord[] = [
    {
      stage: "lead",
      dbKey: "crm:deals",
      id: "c04-lead-1",
      title: "Fictional Harbor Clinic diagnostic lead",
      entity: E3,
      prevId: null,
      status: "Lead",
      amount: 1000,
      open: "crm:deals:c04-lead-1",
    },
    {
      stage: "outreach",
      dbKey: "bpic:outreach-tasks",
      id: "c04-outreach-1",
      title: "Fictional Harbor Clinic outreach call",
      entity: E3,
      prevId: "c04-lead-1",
      status: "To do",
      due: "2026-12-17",
      open: "seed:bpic:outreach-tasks:c04-outreach-1",
    },
    {
      stage: "diagnostic",
      dbKey: "crm:deals",
      id: "c04-diagnostic-1",
      title: "Fictional Harbor Clinic diagnostic",
      entity: E3,
      prevId: "c04-outreach-1",
      status: "Diagnostic delivered",
      amount: 1000,
      open: "crm:deals:c04-diagnostic-1",
    },
    {
      stage: "issue",
      dbKey: "bpic:issue-tracking",
      id: "c04-issue-1",
      title: "Fictional Harbor Clinic intake handoff issue",
      entity: E3,
      prevId: "c04-diagnostic-1",
      status: "Open",
      open: "seed:bpic:issue-tracking:c04-issue-1",
    },
    {
      stage: "calendar",
      dbKey: "meetings:meetings",
      id: "c04-calendar-1",
      title: "Fictional Harbor Clinic consult",
      entity: E3,
      prevId: "c04-issue-1",
      status: "Scheduled",
      due: "2026-12-18",
      open: "seed:meetings:meetings:c04-calendar-1",
    },
    {
      stage: "proposal",
      dbKey: "sales:quotes-and-proposals",
      id: "c04-proposal-1",
      title: "Fictional Harbor Clinic diagnostic proposal",
      entity: E3,
      prevId: "c04-calendar-1",
      status: "Accepted",
      amount: 1000,
      open: "seed:sales:quotes-and-proposals:c04-proposal-1",
    },
    {
      stage: "project",
      dbKey: "projects:projects",
      id: "c04-project-1",
      title: "Fictional Harbor Clinic diagnostic project",
      entity: E3,
      prevId: "c04-proposal-1",
      status: "Active",
      amount: 1000,
      open: "seed:projects:projects:c04-project-1",
    },
    {
      stage: "invoice",
      dbKey: "accounting:invoices-and-payments",
      id: "c04-invoice-1",
      title: "Fictional Harbor Clinic diagnostic invoice",
      entity: E3,
      prevId: "c04-project-1",
      status: "Paid",
      amount: 1000,
      open: "seed:accounting:invoices-and-payments:c04-invoice-1",
    },
    {
      stage: "payment",
      dbKey: "accounting:payments",
      id: "c04-payment-1",
      title: "Fictional Harbor Clinic diagnostic payment",
      entity: E3,
      prevId: "c04-invoice-1",
      status: "Recorded",
      amount: 1000,
      open: "seed:accounting:payments:c04-payment-1",
    },
  ];

  const workflow: FixtureRecord = {
    stage: "workflow",
    dbKey: "workflows:workflows",
    id: "c04-workflow-1",
    title: "Fictional Harbor Clinic diagnostic workflow",
    entity: E3,
    prevId: "c04-diagnostic-1",
    status: "Active",
    due: "2026-12-17",
    open: "seed:workflows:workflows:c04-workflow-1",
  };

  const otherRecords: FixtureRecord[] = [
    {
      stage: "other",
      dbKey: "crm:deals",
      id: "c04-other-e1",
      title: "Fictional Harbor Demo deal",
      entity: E1,
      prevId: null,
      status: "Open",
      amount: 5000,
      open: "crm:deals:c04-other-e1",
    },
    {
      stage: "other",
      dbKey: "accounting:invoices-and-payments",
      id: "c04-other-e2",
      title: "Fictional Harbor Other invoice",
      entity: E2,
      prevId: null,
      status: "Sent",
      amount: 7000,
      open: "seed:accounting:invoices-and-payments:c04-other-e2",
    },
  ];

  // Baseline: 6 projects and 50 tasks in the BPIC business. The
  // trace project is one of the six. A Doctor preview (dry run)
  // must leave these counts and rows exactly as they are.
  const projects = [
    { id: "c04-project-1", title: "Fictional Harbor Clinic diagnostic project", entity: E3 },
    ...[2, 3, 4, 5, 6].map((n) => ({
      id: `c04-project-${n}`,
      title: `Fictional baseline project ${n}`,
      entity: E3,
    })),
  ];
  const tasks = Array.from({ length: 50 }, (_, i) => ({
    id: `c04-task-${i + 1}`,
    title: `Fictional baseline task ${i + 1}`,
    projectId: projects[i % projects.length].id,
    entity: E3,
  }));

  return {
    businesses: [
      { entity: E1, legalName: "Fictional Demo Company" },
      { entity: E2, legalName: "Fictional Other Company" },
      { entity: E3, legalName: "Business Process Improvement Consultant" },
    ],
    bpicEntity: E3,
    trace,
    workflow,
    otherRecords,
    projects,
    tasks,
    journal: { debit: 1000, credit: 1000 },
  };
}

export type TraceCheck = { ok: boolean; problems: string[] };

/** The chain is linked, in order, in one business, at one amount. */
export function validateBpicOrderTrace(fixture: BpicOrderFixture): TraceCheck {
  const problems: string[] = [];
  if (fixture.businesses[2]?.entity !== fixture.bpicEntity) {
    problems.push("The BPIC business must be the third business in the fixture.");
  }
  if (fixture.trace.length !== ORDER_STAGES.length) {
    problems.push(`Trace has ${fixture.trace.length} stages, expected ${ORDER_STAGES.length}.`);
  }
  fixture.trace.forEach((record, i) => {
    if (record.stage !== ORDER_STAGES[i]) {
      problems.push(`Stage ${i + 1} is ${record.stage}, expected ${ORDER_STAGES[i]}.`);
    }
    if (record.entity !== fixture.bpicEntity) {
      problems.push(`${record.id} belongs to ${record.entity}, not the BPIC business.`);
    }
    const expectedPrev = i === 0 ? null : fixture.trace[i - 1].id;
    if (record.prevId !== expectedPrev) {
      problems.push(`${record.id} links to ${record.prevId ?? "nothing"}, expected ${expectedPrev ?? "nothing"}.`);
    }
  });
  for (const stage of ["lead", "diagnostic", "proposal", "project", "invoice", "payment"] as const) {
    const record = fixture.trace.find((r) => r.stage === stage);
    if (record?.amount !== 1000) problems.push(`${stage} amount is ${record?.amount}, expected the $1,000 diagnostic.`);
  }
  if (fixture.projects.length !== 6) problems.push(`Baseline has ${fixture.projects.length} projects, expected 6.`);
  if (fixture.tasks.length !== 50) problems.push(`Baseline has ${fixture.tasks.length} tasks, expected 50.`);
  if (fixture.journal.debit !== fixture.journal.credit) problems.push("Payment journal does not balance.");
  return { ok: problems.length === 0, problems };
}

/* ------------------------------------------------------------------ */
/* Cross-business isolation surfaces                                   */
/* ------------------------------------------------------------------ */

function allRecords(fixture: BpicOrderFixture): FixtureRecord[] {
  return [...fixture.trace, fixture.workflow, ...fixture.otherRecords];
}

function forBusiness(fixture: BpicOrderFixture, entity: string): FixtureRecord[] {
  return allRecords(fixture).filter((r) => r.entity === entity);
}

const csvCell = (v: string) => (/[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v);

export type IsolatedSurfaces = {
  dashboard: { records: number; invoiceTotal: number; openIssues: number };
  search: FixtureRecord[];
  exportCsv: string;
  assistantContext: string;
};

/**
 * The four surfaces that must never leak across businesses, run for
 * one active business. Other businesses hold same-keyword records,
 * so a leak is visible in every surface if filtering is dropped.
 */
export function isolatedSurfaces(
  fixture: BpicOrderFixture,
  entity: string,
  keyword: string = FIXTURE_KEYWORD
): IsolatedSurfaces {
  const mine = forBusiness(fixture, entity);
  const search = mine.filter((r) =>
    r.title.toLowerCase().includes(keyword.toLowerCase())
  );
  const exportCsv =
    ["id,stage,title,entity,amount"]
      .concat(
        mine.map((r) =>
          [r.id, r.stage, r.title, r.entity, String(r.amount ?? "")].map(csvCell).join(",")
        )
      )
      .join("\r\n") + "\r\n";
  return {
    dashboard: {
      records: mine.length,
      invoiceTotal: mine
        .filter((r) => r.stage === "invoice")
        .reduce((sum, r) => sum + (r.amount ?? 0), 0),
      openIssues: mine.filter((r) => r.stage === "issue" && r.status === "Open").length,
    },
    search,
    exportCsv,
    assistantContext: [
      `Records for ${entity} matching ${keyword}:`,
      ...search.map((r) => `- ${r.dbKey} / ${r.id}: ${r.title} (${r.status})`),
    ].join("\n"),
  };
}

/** My Day shortcuts: the active workflow and the open issue, each
 *  with the open link crm-app.js routes (workflow builder for the
 *  workflow, record panel for the issue). */
export function myDayShortcuts(fixture: BpicOrderFixture): {
  workflow: FixtureRecord;
  issue: FixtureRecord;
} {
  const issue = fixture.trace.find((r) => r.stage === "issue");
  if (!issue) throw new Error("Fixture trace has no issue stage.");
  return { workflow: fixture.workflow, issue };
}

/* ------------------------------------------------------------------ */
/* Stripe: test mode pending without keys, mock idempotency            */
/* ------------------------------------------------------------------ */

export type StripeTestMode =
  | { status: "pending"; reason: string }
  | { status: "configured-test" }
  | { status: "refused-live"; reason: string };

/** No test keys means test mode is pending, never silently live. */
export function stripeTestModeStatus(env: Record<string, string | undefined>): StripeTestMode {
  const key = String(env.STRIPE_SECRET_KEY || "").trim();
  if (!key) {
    return {
      status: "pending",
      reason:
        "No Stripe test keys configured. Test mode is pending; " +
        "mock idempotency only, no charge was attempted.",
    };
  }
  if (key.startsWith("sk_live_") || key.startsWith("rk_live_")) {
    return {
      status: "refused-live",
      reason: "A live Stripe key must never run the fixture. Use test keys.",
    };
  }
  return { status: "configured-test" };
}

export type MockStripeState = {
  invoiceId: string;
  amountPaid: number;
  payments: { id: string; stripePaymentId: string; amount: number }[];
  journalEntries: { id: string; debit: number; credit: number }[];
  processedEventIds: string[];
};

export function emptyMockStripeState(invoiceId: string): MockStripeState {
  return { invoiceId, amountPaid: 0, payments: [], journalEntries: [], processedEventIds: [] };
}

export type MockWebhookEvent = {
  eventId: string;
  stripePaymentId: string;
  invoiceId: string;
  amountCents: number;
};

/**
 * Mock of the real recordStripePayment contract: a duplicate
 * webhook delivery (same event id) or the same Stripe payment
 * under a second event records nothing twice. No double payment,
 * no double journal posting.
 */
export function applyMockStripeWebhook(
  state: MockStripeState,
  event: MockWebhookEvent
): { state: MockStripeState; alreadyRecorded: boolean; duplicateEvent: boolean } {
  if (event.invoiceId !== state.invoiceId) {
    throw new Error(`Webhook names invoice ${event.invoiceId}, expected ${state.invoiceId}.`);
  }
  if (state.processedEventIds.includes(event.eventId)) {
    return { state, alreadyRecorded: true, duplicateEvent: true };
  }
  if (state.payments.some((p) => p.stripePaymentId === event.stripePaymentId)) {
    return {
      state: { ...state, processedEventIds: [...state.processedEventIds, event.eventId] },
      alreadyRecorded: true,
      duplicateEvent: false,
    };
  }
  const amount = Math.round(event.amountCents) / 100;
  const n = state.payments.length + 1;
  return {
    state: {
      ...state,
      amountPaid: Math.round((state.amountPaid + amount) * 100) / 100,
      payments: [...state.payments, { id: `mock-pay-${n}`, stripePaymentId: event.stripePaymentId, amount }],
      journalEntries: [
        ...state.journalEntries,
        { id: `mock-je-${n}`, debit: amount, credit: amount },
      ],
      processedEventIds: [...state.processedEventIds, event.eventId],
    },
    alreadyRecorded: false,
    duplicateEvent: false,
  };
}
