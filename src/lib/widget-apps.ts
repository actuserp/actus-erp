// Three requests, three applications (W02, Dec 16, 2026).
//
// Deterministic templates, clearly labeled offline: Dispatch
// Approval, Invoice Review, and Retainer Exceptions are different
// manifests with different sources, roles, and actions. None of
// them substitutes another record type: Invoice Review with no
// supplier-invoice binding shows a binding step, never sales
// orders. The built-in assistant may only propose a structured
// manifest (provider mode, when enabled); a human approves the
// install, drafts persist privately, and no provider key ever
// enters the package. Money is integer minor units (cents).

import type { WidgetActionDecl, WidgetDataSource } from "./widget-contract";

export type WidgetAppKind = "dispatch-approval" | "invoice-review" | "retainer-exceptions";

export type WidgetAppManifest = {
  manifestVersion: 2;
  slug: string;
  name: string;
  version: string;
  description: string;
  category: string;
  icon: string;
  author: string;
  permissions: string[];
  parentKey: string;
  changeSummary: string;
  dataSchemaVersion: number;
  teamQueue: boolean;
  blocks: Record<string, unknown>[];
  dataSources: WidgetDataSource[];
  actions: WidgetActionDecl[];
  aiPrompt?: string;
};

export const INVOICE_REVIEW_THRESHOLD_CENTS = 100_000; // $1,000.00, strict greater-than

export function dispatchApprovalManifest(author: string): WidgetAppManifest {
  return {
    manifestVersion: 2,
    slug: "dispatch-approval",
    name: "Dispatch Approval",
    version: "1.0.0",
    description: "Eligible sales orders with due date, customer, staffing, and status. Staff request a Dispatcher or Operations Lead review; approval starts exactly one selected published installation workflow linked to the order.",
    category: "Operations",
    icon: "checksq",
    author,
    permissions: ["records:read", "approvals:request", "approvals:decide", "workflows:start", "notifications:send", "data:read-own", "data:write-own", "network:none"],
    parentKey: "workflows",
    changeSummary: "Dispatch approval queue over eligible sales orders.",
    dataSchemaVersion: 1,
    teamQueue: true,
    blocks: [
      { type: "heading", title: "Dispatch Approval" },
      { type: "approval-queue", title: "Dispatch approval", sourceDb: "sales:sales-orders", appKind: "dispatch-approval", eligibleStatuses: ["Confirmed", "In production", "Awaiting parts"] },
      { type: "list", title: "Approval history" },
    ],
    dataSources: [{
      id: "orders", kind: "sales-orders", binding: "salesOrders",
      fields: ["id", "title", "customer", "status", "due", "staffing", "totalCents", "currency"],
      operations: ["list", "pick"], pickerLabel: "title",
      filter: { field: "status", op: "in", value: ["Confirmed", "In production", "Awaiting parts"] },
      sort: { field: "due", dir: "asc" }, pageSize: 50,
    }],
    actions: [
      { id: "request-dispatch", kind: "approval:request", sourceId: "orders", requireReasonOnReject: true },
      { id: "decide-dispatch", kind: "approval:decide", role: "Dispatcher", sourceId: "orders", excludeRequester: true, requireReasonOnReject: true },
      { id: "start-installation", kind: "workflow:start", role: "Dispatcher", sourceId: "orders", excludeRequester: true },
      { id: "alert-requester", kind: "notification:send", sourceId: "orders" },
    ],
  };
}

export function invoiceReviewManifest(author: string, thresholdCents = INVOICE_REVIEW_THRESHOLD_CENTS): WidgetAppManifest {
  return {
    manifestVersion: 2,
    slug: "invoice-review",
    name: "Invoice Review",
    version: "1.0.0",
    description: "Supplier invoices strictly over the threshold, in the business currency, routed to the assigned Accounting Reviewer. Review only: no payment is issued.",
    category: "Finance",
    icon: "doc",
    author,
    permissions: ["records:read", "approvals:request", "approvals:decide", "notifications:send", "data:read-own", "data:write-own", "network:none"],
    parentKey: "accounting",
    changeSummary: "Supplier invoice review over threshold.",
    dataSchemaVersion: 1,
    teamQueue: true,
    blocks: [
      { type: "heading", title: "Invoice Review" },
      { type: "record-queue", title: "Invoices over threshold", appKind: "invoice-review", thresholdCents },
      { type: "list", title: "Review history" },
    ],
    dataSources: [{
      id: "supplier-invoices", kind: "supplier-invoices", binding: "supplierInvoices",
      fields: ["id", "title", "supplier", "status", "due", "amountCents", "currency"],
      operations: ["list", "pick"], pickerLabel: "title",
      filter: { field: "amountCents", op: "gt", value: thresholdCents },
      sort: { field: "amountCents", dir: "desc" }, pageSize: 50,
    }],
    actions: [
      { id: "request-review", kind: "approval:request", sourceId: "supplier-invoices", requireReasonOnReject: true },
      { id: "decide-review", kind: "approval:decide", role: "Accounting Reviewer", sourceId: "supplier-invoices", excludeRequester: true, requireReasonOnReject: true },
      { id: "alert-requester", kind: "notification:send", sourceId: "supplier-invoices" },
    ],
  };
}

export function retainerExceptionsManifest(author: string): WidgetAppManifest {
  return {
    manifestVersion: 2,
    slug: "retainer-exceptions",
    name: "Retainer Exceptions",
    version: "1.0.0",
    description: "Approved project hours joined to the client agreement and reporting week: revenue allocation, actual labor cost, and margin with a source link. Unapproved time is excluded; missing rates and currencies are flagged. Nothing is written until a person confirms a follow-up task.",
    category: "Finance",
    icon: "pie",
    author,
    permissions: ["records:read", "tasks:create", "data:read-own", "data:write-own", "network:none"],
    parentKey: "reporting",
    changeSummary: "Weekly retainer margin exceptions.",
    dataSchemaVersion: 1,
    teamQueue: true,
    blocks: [
      { type: "heading", title: "Retainer Exceptions" },
      { type: "exception-report", title: "Retainer margin by client and week", appKind: "retainer-exceptions" },
    ],
    dataSources: [
      {
        id: "approved-time", kind: "retainer-time", binding: "retainerTime",
        fields: ["id", "client", "agreementId", "weekStart", "hours", "approved", "rateCentsPerHour", "currency"],
        operations: ["list", "aggregate"],
        filter: { field: "approved", op: "eq", value: true },
        sort: { field: "weekStart", dir: "desc" }, pageSize: 200,
        aggregate: { fn: "sum", field: "hours", groupBy: "client" },
      },
      {
        id: "agreements", kind: "retainer-agreements", binding: "retainerAgreements",
        fields: ["id", "client", "allocationCents", "currency"],
        operations: ["list", "pick"], pickerLabel: "client", pageSize: 200,
      },
    ],
    actions: [
      { id: "follow-up-task", kind: "task:create", sourceId: "approved-time", fields: ["title", "client", "agreementId", "weekStart"] },
    ],
  };
}

export const WIDGET_APP_TEMPLATES: Record<WidgetAppKind, (author: string) => WidgetAppManifest> = {
  "dispatch-approval": dispatchApprovalManifest,
  "invoice-review": invoiceReviewManifest,
  "retainer-exceptions": retainerExceptionsManifest,
};

/** Which of the three applications a prompt asks for, or null. */
export function classifyWidgetAppPrompt(prompt: string): WidgetAppKind | null {
  const lower = prompt.toLowerCase();
  if (/retainer/.test(lower) && /exception|margin|profit|hours|report|review|weekly|week/.test(lower)) {
    return "retainer-exceptions";
  }
  if (/supplier invoice|invoice/.test(lower) && /review|approv|over|above|threshold|sign[- ]?off/.test(lower)) {
    return "invoice-review";
  }
  if ((/dispatch/.test(lower) || /\border/.test(lower)) && /approv|sign[- ]?off|manager decision|review/.test(lower)) {
    return "dispatch-approval";
  }
  return null;
}

/** Threshold in a prompt like "over $1,000" as minor units, or null. */
export function promptThresholdCents(prompt: string): number | null {
  const m = prompt.match(/(?:over|above|more than|greater than|>)\s*\$?\s*([\d,]+(?:\.\d{1,2})?)/i);
  if (!m) return null;
  const dollars = Number(m[1].replace(/,/g, ""));
  return Number.isFinite(dollars) ? Math.round(dollars * 100) : null;
}

export type WidgetProposalSummary = {
  mode: "deterministic-template" | "provider";
  appKind: WidgetAppKind | "follow-up-queue" | null;
  manifest: WidgetAppManifest | null;
  data: string[];
  roles: string[];
  actions: string[];
  costs: string;
  unsupported: string[];
  requiresHumanInstallApproval: true;
};

/**
 * Proposal shown before validation/install: proposed data, roles,
 * actions, costs, and unsupported requests. Deterministic templates
 * work offline and are labeled as such. Provider mode only proposes
 * a structured manifest and only when the assistant is enabled;
 * the proposal itself never installs anything.
 */
export function matchesWarrantyInspection(prompt:string) {
  return /\bwarranty\b/i.test(prompt) && /\bclaims?\b/i.test(prompt) && /inspect|follow.up/i.test(prompt);
}

export function proposeWidgetFromPrompt(
  prompt: string,
  author: string,
  options: { providerEnabled?: boolean; providerManifest?: unknown } = {}
): WidgetProposalSummary {
  if (matchesWarrantyInspection(prompt)) {
    return {
      mode:"deterministic-template",appKind:"follow-up-queue",manifest:null,
      data:["Warranty and returns. Add a Last activity date column."],
      roles:["Manager","Admin"],actions:["Confirm a quality inspection task for Returns"],
      costs:"Local template",unsupported:["No automatic task creation. A manager must confirm each task."],
      requiresHumanInstallApproval:true,
    };
  }
  const kind = classifyWidgetAppPrompt(prompt);
  if (!kind) {
    return {
      mode: "deterministic-template", appKind: null, manifest: null,
      data: [], roles: [], actions: [], costs: "No provider cost: deterministic template matching runs offline.",
      unsupported: ["No supported application matches that request yet. Supported: dispatch approval, supplier invoice review over a threshold, retainer exceptions."],
      requiresHumanInstallApproval: true,
    };
  }
  const threshold = promptThresholdCents(prompt);
  const manifest = kind === "invoice-review" && threshold !== null
    ? invoiceReviewManifest(author, threshold)
    : WIDGET_APP_TEMPLATES[kind](author);
  manifest.aiPrompt = prompt.trim().slice(0, 1000);
  const unsupported: string[] = [];
  if (/pay|payment|send money|transfer/.test(prompt.toLowerCase()) && kind === "invoice-review") {
    unsupported.push("Issuing payment is not a widget action. Invoice Review routes for review only; payment stays in Accounting.");
  }
  if (/email|slack|text message|sms/.test(prompt.toLowerCase())) {
    unsupported.push("External messaging is not a widget action. Internal notifications only.");
  }
  return {
    mode: options.providerEnabled && options.providerManifest ? "provider" : "deterministic-template",
    appKind: kind,
    manifest,
    data: manifest.dataSources.map((s) => `${s.id}: ${s.kind} via binding "${s.binding}" (${s.fields.join(", ")})`),
    roles: [...new Set(manifest.actions.map((a) => a.role).filter(Boolean) as string[])],
    actions: manifest.actions.map((a) => `${a.id} (${a.kind}${a.role ? ", " + a.role : ""})`),
    costs: options.providerEnabled
      ? "Provider proposal uses the business's selected AI provider; the manifest carries no provider key."
      : "No provider cost: deterministic template, works offline.",
    unsupported,
    requiresHumanInstallApproval: true,
  };
}

/* ---------------- pure adapter math (fixture-tested) ---------------- */

export type SupplierInvoice = {
  id: string; title: string; supplier: string; status: string; due: string;
  amountCents: number; currency: string; entity: string;
};

/**
 * Strict greater-than in minor units, business currency only.
 * $1,000.01 routes; exactly $1,000.00 does not. No payment issued.
 */
export function invoicesOverThreshold(
  invoices: SupplierInvoice[],
  input: { thresholdCents: number; currency: string; entity: string }
): SupplierInvoice[] {
  return invoices.filter((inv) =>
    inv.entity === input.entity &&
    inv.currency === input.currency &&
    Number.isInteger(inv.amountCents) &&
    inv.amountCents > input.thresholdCents);
}

export type RetainerTimeEntry = {
  id: string; client: string; agreementId: string; weekStart: string;
  hours: number; approved: boolean;
  rateCentsPerHour: number | null; currency: string;
};
export type RetainerAgreement = {
  id: string; client: string; allocationCents: number; currency: string;
};
export type RetainerException = {
  client: string;
  agreementId: string;
  weekStart: string;
  approvedHours: number;
  allocationCents: number;
  laborCostCents: number;
  marginCents: number;
  currency: string;
  sourceLink: string;
  flags: string[];
  taskKey: string;
};

/**
 * Join approved hours to the correct agreement and reporting week.
 * Unapproved time never counts. Missing rates/currencies and
 * agreement mismatches are flagged for review, not guessed.
 * Read-only: creating the follow-up task is a separate confirmed
 * action, one per client + agreement + period (taskKey).
 */
export function computeRetainerExceptions(input: {
  time: RetainerTimeEntry[];
  agreements: RetainerAgreement[];
  currency: string;
}): RetainerException[] {
  const agreements = new Map(input.agreements.map((a) => [a.id, a]));
  const groups = new Map<string, RetainerException & { missingRate: boolean }>();
  for (const entry of input.time) {
    if (!entry.approved) continue;
    const key = `${entry.client}|${entry.agreementId}|${entry.weekStart}`;
    let group = groups.get(key);
    if (!group) {
      const agreement = agreements.get(entry.agreementId);
      const flags: string[] = [];
      if (!agreement) flags.push("No matching client agreement; allocation unknown.");
      else if (agreement.client !== entry.client) flags.push("Agreement belongs to a different client.");
      if (agreement && agreement.currency !== input.currency) flags.push(`Agreement currency ${agreement.currency || "missing"} is not ${input.currency}.`);
      group = {
        client: entry.client,
        agreementId: entry.agreementId,
        weekStart: entry.weekStart,
        approvedHours: 0,
        allocationCents: agreement && agreement.client === entry.client ? agreement.allocationCents : 0,
        laborCostCents: 0,
        marginCents: 0,
        currency: input.currency,
        sourceLink: `retainer:${entry.agreementId}:${entry.weekStart}`,
        flags,
        taskKey: `retainer-followup:${entry.client}:${entry.agreementId}:${entry.weekStart}`,
        missingRate: false,
      };
      groups.set(key, group);
    }
    group.approvedHours += Number(entry.hours) || 0;
    if (entry.rateCentsPerHour === null || entry.rateCentsPerHour === undefined || !Number.isFinite(entry.rateCentsPerHour)) {
      group.missingRate = true;
    } else {
      group.laborCostCents += Math.round((Number(entry.hours) || 0) * entry.rateCentsPerHour);
    }
    if (!entry.currency) {
      if (!group.flags.some((f) => f.includes("currency missing"))) group.flags.push("Time entry currency missing; flagged for review.");
    } else if (entry.currency !== input.currency) {
      const flag = `Time entry currency ${entry.currency} is not ${input.currency}; flagged for review.`;
      if (!group.flags.includes(flag)) group.flags.push(flag);
    }
  }
  return [...groups.values()]
    .map(({ missingRate, ...group }) => ({
      ...group,
      flags: missingRate ? [...group.flags, "Missing labor rate; cost is understated until a rate is set."] : group.flags,
      marginCents: group.allocationCents - group.laborCostCents,
    }))
    .sort((a, b) => a.weekStart.localeCompare(b.weekStart) || a.client.localeCompare(b.client));
}
