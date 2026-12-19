// Complete business operating cycle demo (Dec 18, 2026).
//
// One runner, two industries, same codebase. Each run walks the
// whole loop a business actually lives in:
//
//   website visitor form -> CRM lead -> quote -> order ->
//   process tree delay -> constraint finder (labor minutes versus
//   available weekly capacity) -> manager reallocation -> My Day ->
//   custom widget exception review -> invoice -> failed payment ->
//   retry succeeds -> accounting reconciles exactly once.
//
// This is fixture wiring over the real pure cores, not a parallel
// demo engine: form idempotency from website/visitor-action, the
// work-queue projection and constraint ranking from work-queue,
// the invoice-review widget math from widget-apps, and the mock
// Stripe webhook contract from bpic-order-fixture (which mirrors
// recordStripePayment idempotency). Nothing here writes to a
// database, publishes a page, or charges a card. All names are
// clearly fictional.

import {
  idempotentSubmissionId,
  normalizeEmail,
  normalizeName,
  submissionMeta,
} from "./website/visitor-action";
import {
  projectWorkQueue,
  rankConstraintCandidates,
  workQueueForUser,
  type WorkQueueProjection,
} from "./work-queue";
import type { ProcessGraph, ProcessUser } from "./process-execution";
import {
  invoiceReviewManifest,
  invoicesOverThreshold,
  INVOICE_REVIEW_THRESHOLD_CENTS,
} from "./widget-apps";
import {
  applyMockStripeWebhook,
  emptyMockStripeState,
  type MockStripeState,
} from "./bpic-order-fixture";

export const CYCLE_STAGES = [
  "visitor-form",
  "crm-lead",
  "quote",
  "order",
  "process-delay",
  "constraint",
  "reallocation",
  "my-day",
  "widget-review",
  "invoice",
  "payment-failed",
  "payment-retry",
  "reconciled",
] as const;
export type CycleStage = (typeof CYCLE_STAGES)[number];

export type CycleScenario = {
  key: string;
  industry: string;
  entity: string;
  businessName: string;
  customerName: string;
  supplierName: string;
  visitorName: string;
  visitorEmail: string;
  serviceTitle: string;
  stepTitle: string;
  roleTitle: string;
  amountCents: number;
  /** Remaining labor on the delayed step, in minutes. */
  laborMinutes: number;
  primary: { id: string; name: string; availableHours: number };
  backup: { id: string; name: string; availableHours: number };
  manager: { id: string; name: string };
};

export const CYCLE_SCENARIOS: CycleScenario[] = [
  {
    key: "dental",
    industry: "Dental clinic",
    entity: "Entity 11",
    businessName: "Fictional Harbor Dental",
    customerName: "Fictional Harbor Dental Group",
    supplierName: "Fictional BrightLab Supply",
    visitorName: "Jamie Example",
    visitorEmail: "Jamie@Example.invalid",
    serviceTitle: "Implant treatment plan",
    stepTitle: "Lab case preparation",
    roleTitle: "Lab coordinator",
    amountCents: 240_000,
    laborMinutes: 2400,
    primary: { id: "u-cycle-dental-primary", name: "Priya Example", availableHours: 20 },
    backup: { id: "u-cycle-dental-backup", name: "Sam Example", availableHours: 40 },
    manager: { id: "u-cycle-dental-manager", name: "Morgan Example" },
  },
  {
    key: "manufacturing",
    industry: "Manufacturing",
    entity: "Entity 12",
    businessName: "Fictional Maple Manufacturing",
    customerName: "Fictional Maple Retail Fixtures",
    supplierName: "Fictional NorthSteel Supply",
    visitorName: "Robin Example",
    visitorEmail: "Robin@Example.invalid",
    serviceTitle: "Custom fixture production run",
    stepTitle: "CNC finishing",
    roleTitle: "Finishing lead",
    amountCents: 480_000,
    laborMinutes: 1800,
    primary: { id: "u-cycle-mfg-primary", name: "Alex Example", availableHours: 15 },
    backup: { id: "u-cycle-mfg-backup", name: "Taylor Example", availableHours: 30 },
    manager: { id: "u-cycle-mfg-manager", name: "Jordan Example" },
  },
];

export type CycleRecord = {
  stage: CycleStage;
  dbKey: string;
  id: string;
  title: string;
  entity: string;
  prevId: string | null;
  status: string;
  amountCents?: number;
};

export type BusinessCycleResult = {
  scenario: CycleScenario;
  records: CycleRecord[];
  form: { submissionId: string; retrySubmissionId: string; leadsCreated: number; consent: boolean; source: string };
  delay: { visitKey: string; waitMinutes: number; slaOverdueMinutes: number; linkedOrderId: string };
  constraint: {
    winnerTitle: string;
    role: string;
    eligibleLaborMinutes: number;
    availableMinutes: number | null;
    loadRatio: number | null;
    overdueJobsAffected: number;
  };
  reallocation: {
    managerName: string;
    fromName: string;
    toName: string;
    loadRatioAfter: number | null;
    myDayBefore: string[];
    myDayAfter: string[];
  };
  widget: { manifestSlug: string; flaggedInvoiceIds: string[]; decision: string };
  payment: {
    failedAttempts: number;
    retryRecorded: boolean;
    duplicateWebhookRecorded: boolean;
    amountPaidCents: number;
    paymentsRecorded: number;
    journalEntries: number;
    journalDebitCents: number;
    journalCreditCents: number;
    reconciledExactlyOnce: boolean;
  };
};

const NOW = "2026-12-18T17:00:00.000Z";
const QUEUED_AT = "2026-12-16T17:00:00.000Z";

function usersFor(s: CycleScenario): ProcessUser[] {
  return [
    { id: s.primary.id, name: s.primary.name, role: s.roleTitle, status: "Active" },
    { id: s.backup.id, name: s.backup.name, role: s.roleTitle, status: "Active" },
    { id: s.manager.id, name: s.manager.name, role: "Manager", status: "Active" },
  ];
}

function graphFor(s: CycleScenario, assigneeUserId: string): ProcessGraph {
  return {
    nodes: [
      { id: "n-start", kind: "start", title: "Start", x: 0, y: 0 },
      { id: "n-step", kind: "task", title: s.stepTitle, x: 1, y: 0, stepId: "s-step" },
      { id: "n-end", kind: "end", title: "End", x: 2, y: 0 },
    ],
    edges: [
      { id: "e-1", from: "n-start", to: "n-step" },
      { id: "e-2", from: "n-step", to: "n-end" },
    ],
    steps: [
      {
        id: "s-step",
        title: s.stepTitle,
        role: s.roleTitle,
        assigneeUserId,
        backupUserId: s.backup.id,
        responseMinutes: 60,
        minutesPerRun: s.laborMinutes,
        reworkMinutesPerRun: 0,
      },
    ],
  };
}

function queueFor(s: CycleScenario, assigneeUserId: string, orderId: string): WorkQueueProjection {
  return projectWorkQueue({
    entity: s.entity,
    now: NOW,
    runs: [
      {
        id: `run-${s.key}-1`,
        entity: s.entity,
        version_id: `ver-${s.key}-1`,
        map_id: `map-${s.key}`,
        workflow_id: `wf-${s.key}`,
        status: "queued",
        current_node_id: "n-step",
        linked_db_key: "sales:sales-orders",
        linked_record_id: orderId,
        linked_title: `${s.customerName} order`,
        started_at: QUEUED_AT,
      },
    ],
    versions: [{ id: `ver-${s.key}-1`, map_id: `map-${s.key}`, version_no: 1, graph: graphFor(s, assigneeUserId) }],
    events: [
      {
        id: `ev-${s.key}-1`,
        run_id: `run-${s.key}-1`,
        entity: s.entity,
        node_id: "n-step",
        step_id: "s-step",
        event_type: "queued",
        actor: "",
        actor_id: "",
        created_at: QUEUED_AT,
      },
    ],
    users: usersFor(s),
    mapMeta: { [`map-${s.key}`]: { workflowId: `wf-${s.key}`, category: "Supply" } },
    linkedDue: { [`sales:sales-orders:${orderId}`]: "2026-12-17" },
  });
}

function rankingFor(s: CycleScenario, queue: WorkQueueProjection) {
  return rankConstraintCandidates(queue, {
    verdict: "supply",
    asOf: "2026-12-18",
    users: usersFor(s),
    capacity: [
      { person: s.primary.id, availableHours: s.primary.availableHours },
      { person: s.backup.id, availableHours: s.backup.availableHours },
    ],
  });
}

/** Run one industry through the complete cycle. Pure and repeatable. */
export function runBusinessCycle(s: CycleScenario): BusinessCycleResult {
  const id = (part: string) => `cycle-${s.key}-${part}`;

  // 1. Website visitor form. A retry with the same idempotency key
  // resolves to the same submission, so exactly one lead is created.
  const formId = id("form");
  const meta = submissionMeta({
    values: { consent: "yes", source: "website form" },
    idempotencyKey: id("submit-1"),
    now: new Date(NOW),
  });
  const submissionId = idempotentSubmissionId(formId, meta.idempotencyKey) ?? "";
  const retrySubmissionId = idempotentSubmissionId(formId, meta.idempotencyKey) ?? "";
  const visitorName = normalizeName(s.visitorName);
  const visitorEmail = normalizeEmail(s.visitorEmail);

  // 2-4. CRM lead, quote, order: one chain, one business, one amount.
  const leadId = id("lead");
  const quoteId = id("quote");
  const orderId = id("order");
  const invoiceId = id("invoice");

  // 5. Process tree delay: the order sits waiting on one step,
  // past its response target, linked back to the order.
  const queueBefore = queueFor(s, s.primary.id, orderId);
  const visit = queueBefore.summary.topDelay;
  if (!visit) throw new Error(`Cycle ${s.key}: no delayed visit projected.`);

  // 6. Constraint finder: waiting labor against the staffed
  // person's available weekly capacity.
  const rankingBefore = rankingFor(s, queueBefore);
  const winner = rankingBefore.winner;
  if (!winner) throw new Error(`Cycle ${s.key}: constraint finder named no winner.`);

  // 7-8. Manager reallocation: the step is reassigned to the backup
  // person, the queue is reprojected, and My Day moves with it.
  const queueAfter = queueFor(s, s.backup.id, orderId);
  const rankingAfter = rankingFor(s, queueAfter);
  const myDayBefore = workQueueForUser(queueBefore, { id: s.primary.id }).mine.map((v) => v.key);
  const myDayAfter = workQueueForUser(queueAfter, { id: s.backup.id }).mine.map((v) => v.key);
  const myDayPrimaryAfter = workQueueForUser(queueAfter, { id: s.primary.id }).mine.map((v) => v.key);

  // 9. Custom widget exception review: the supplier invoice for
  // this job is strictly over the review threshold, so the
  // invoice-review widget flags it and a person approves it
  // before the customer invoice goes out.
  const manifest = invoiceReviewManifest(s.manager.name);
  const flagged = invoicesOverThreshold(
    [
      {
        id: id("supplier-invoice"),
        title: `${s.serviceTitle} supplier invoice`,
        supplier: s.supplierName,
        status: "Draft",
        due: "2026-12-24",
        amountCents: s.amountCents,
        currency: "USD",
        entity: s.entity,
      },
    ],
    { thresholdCents: INVOICE_REVIEW_THRESHOLD_CENTS, currency: "USD", entity: s.entity }
  );

  // 10-13. Invoice, failed payment, retry, reconciliation. The
  // failed attempt records no payment and no journal entry. The
  // retry records once; a duplicate webhook delivery of the same
  // payment records nothing twice.
  let stripe: MockStripeState = emptyMockStripeState(invoiceId);
  const failedAttempts = 1;
  const retry = applyMockStripeWebhook(stripe, {
    eventId: id("evt-retry"),
    stripePaymentId: id("pay-1"),
    invoiceId,
    amountCents: s.amountCents,
  });
  stripe = retry.state;
  const duplicate = applyMockStripeWebhook(stripe, {
    eventId: id("evt-duplicate"),
    stripePaymentId: id("pay-1"),
    invoiceId,
    amountCents: s.amountCents,
  });
  stripe = duplicate.state;
  const journalDebitCents = stripe.journalEntries.reduce((sum, j) => sum + Math.round(j.debit * 100), 0);
  const journalCreditCents = stripe.journalEntries.reduce((sum, j) => sum + Math.round(j.credit * 100), 0);
  const amountPaidCents = Math.round(stripe.amountPaid * 100);

  const records: CycleRecord[] = [
    { stage: "visitor-form", dbKey: "website:form-submissions", id: submissionId, title: `${visitorName} website inquiry (${visitorEmail})`, entity: s.entity, prevId: null, status: "Submitted" },
    { stage: "crm-lead", dbKey: "crm:deals", id: leadId, title: `${s.customerName} new lead`, entity: s.entity, prevId: submissionId, status: "New lead", amountCents: s.amountCents },
    { stage: "quote", dbKey: "sales:quotes-and-proposals", id: quoteId, title: `${s.serviceTitle} quote`, entity: s.entity, prevId: leadId, status: "Accepted", amountCents: s.amountCents },
    { stage: "order", dbKey: "sales:sales-orders", id: orderId, title: `${s.customerName} order`, entity: s.entity, prevId: quoteId, status: "In progress", amountCents: s.amountCents },
    { stage: "process-delay", dbKey: "workflows:workflows", id: visit.key, title: `${s.stepTitle} waiting`, entity: s.entity, prevId: orderId, status: "Waiting" },
    { stage: "constraint", dbKey: "processes:constraint-finder", id: winner.id, title: `${winner.title} is the constraint`, entity: s.entity, prevId: visit.key, status: "Named" },
    { stage: "reallocation", dbKey: "projects:tasks", id: id("reallocation"), title: `${s.manager.name} moved ${s.stepTitle} to ${s.backup.name}`, entity: s.entity, prevId: winner.id, status: "Reassigned" },
    { stage: "my-day", dbKey: "reporting:my-day", id: myDayAfter[0] ?? "", title: `${s.stepTitle} on ${s.backup.name} My Day`, entity: s.entity, prevId: id("reallocation"), status: "Open" },
    { stage: "widget-review", dbKey: "widgets:invoice-review", id: id("widget-review"), title: `Supplier invoice review approved by ${s.manager.name}`, entity: s.entity, prevId: myDayAfter[0] ?? "", status: "Approved" },
    { stage: "invoice", dbKey: "accounting:invoices-and-payments", id: invoiceId, title: `${s.serviceTitle} invoice`, entity: s.entity, prevId: id("widget-review"), status: "Paid", amountCents: s.amountCents },
    { stage: "payment-failed", dbKey: "accounting:payments", id: id("payment-attempt-1"), title: "First payment attempt failed", entity: s.entity, prevId: invoiceId, status: "Failed", amountCents: s.amountCents },
    { stage: "payment-retry", dbKey: "accounting:payments", id: stripe.payments[0]?.id ?? "", title: "Payment retry succeeded", entity: s.entity, prevId: id("payment-attempt-1"), status: "Recorded", amountCents: s.amountCents },
    { stage: "reconciled", dbKey: "accounting:journal-entries", id: stripe.journalEntries[0]?.id ?? "", title: "Journal reconciled exactly once", entity: s.entity, prevId: stripe.payments[0]?.id ?? "", status: "Reconciled", amountCents: s.amountCents },
  ];

  return {
    scenario: s,
    records,
    form: {
      submissionId,
      retrySubmissionId,
      leadsCreated: submissionId && submissionId === retrySubmissionId ? 1 : 2,
      consent: meta.consent,
      source: meta.source,
    },
    delay: {
      visitKey: visit.key,
      waitMinutes: visit.waitMinutes,
      slaOverdueMinutes: visit.slaOverdueMinutes,
      linkedOrderId: visit.linked?.recordId ?? "",
    },
    constraint: {
      winnerTitle: winner.title,
      role: winner.role,
      eligibleLaborMinutes: winner.eligibleLaborMinutes,
      availableMinutes: winner.availableMinutes ?? null,
      loadRatio: winner.loadRatio,
      overdueJobsAffected: winner.overdueJobsAffected,
    },
    reallocation: {
      managerName: s.manager.name,
      fromName: s.primary.name,
      toName: s.backup.name,
      loadRatioAfter: rankingAfter.winner?.loadRatio ?? null,
      myDayBefore,
      myDayAfter: myDayPrimaryAfter.length === 0 ? myDayAfter : [],
    },
    widget: {
      manifestSlug: manifest.slug,
      flaggedInvoiceIds: flagged.map((f) => f.id),
      decision: "Approved",
    },
    payment: {
      failedAttempts,
      retryRecorded: !retry.alreadyRecorded,
      duplicateWebhookRecorded: !duplicate.alreadyRecorded,
      amountPaidCents,
      paymentsRecorded: stripe.payments.length,
      journalEntries: stripe.journalEntries.length,
      journalDebitCents,
      journalCreditCents,
      reconciledExactlyOnce:
        stripe.payments.length === 1 &&
        stripe.journalEntries.length === 1 &&
        amountPaidCents === s.amountCents &&
        journalDebitCents === s.amountCents &&
        journalCreditCents === s.amountCents,
    },
  };
}

/** Both industries, same runner, same codebase. */
export function runBusinessCycles(): BusinessCycleResult[] {
  return CYCLE_SCENARIOS.map(runBusinessCycle);
}

export type CycleCheck = { ok: boolean; problems: string[] };

/** The chain is linked, in order, in one business, at one amount,
 *  and every proof point in the loop holds. */
export function validateBusinessCycle(result: BusinessCycleResult): CycleCheck {
  const problems: string[] = [];
  const s = result.scenario;
  if (result.records.length !== CYCLE_STAGES.length) {
    problems.push(`Cycle has ${result.records.length} stages, expected ${CYCLE_STAGES.length}.`);
  }
  result.records.forEach((record, i) => {
    if (record.stage !== CYCLE_STAGES[i]) problems.push(`Stage ${i + 1} is ${record.stage}, expected ${CYCLE_STAGES[i]}.`);
    if (record.entity !== s.entity) problems.push(`${record.id} belongs to ${record.entity}, not ${s.entity}.`);
    const expectedPrev = i === 0 ? null : result.records[i - 1].id;
    if (record.prevId !== expectedPrev) problems.push(`${record.id} links to ${record.prevId ?? "nothing"}, expected ${expectedPrev ?? "nothing"}.`);
    if (record.amountCents !== undefined && record.amountCents !== s.amountCents) {
      problems.push(`${record.stage} amount is ${record.amountCents}, expected ${s.amountCents}.`);
    }
  });
  if (result.form.leadsCreated !== 1) problems.push("Form retry created more than one lead.");
  if (!result.form.consent) problems.push("Form consent was not captured.");
  if (result.delay.linkedOrderId !== `cycle-${s.key}-order`) problems.push("Delayed visit is not linked to the order.");
  if (result.delay.slaOverdueMinutes <= 0) problems.push("Delayed visit is not past its response target.");
  if (result.constraint.eligibleLaborMinutes !== s.laborMinutes) problems.push("Constraint labor does not match the delayed step.");
  if (result.constraint.availableMinutes !== s.primary.availableHours * 60) problems.push("Constraint capacity does not match the primary person.");
  if (result.constraint.loadRatio === null || result.constraint.loadRatio <= 1) problems.push("Constraint load does not exceed capacity before reallocation.");
  if (result.reallocation.loadRatioAfter === null || result.reallocation.loadRatioAfter > 1) problems.push("Load still exceeds capacity after reallocation.");
  if (result.reallocation.myDayBefore.length !== 1) problems.push("Delayed work was not on the primary My Day before reallocation.");
  if (result.reallocation.myDayAfter.length !== 1) problems.push("Delayed work did not move to the backup My Day only.");
  if (result.widget.flaggedInvoiceIds.length !== 1) problems.push("Invoice-review widget did not flag the supplier invoice.");
  if (!result.payment.retryRecorded) problems.push("Payment retry was not recorded.");
  if (result.payment.duplicateWebhookRecorded) problems.push("Duplicate webhook recorded a second payment.");
  if (!result.payment.reconciledExactlyOnce) problems.push("Accounting did not reconcile exactly once.");
  return { ok: problems.length === 0, problems };
}
