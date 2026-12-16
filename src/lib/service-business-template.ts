// The included service business template (Batch D, Dec 14, 2026).
//
// One complete industry setup for a local service business that
// quotes work, schedules crews, does the job, and invoices it:
// starter sidebar with Jobs, Quotes, Dispatch, checklists, and an
// operations dashboard; the schemas, fields, and views those tabs
// need; a lead-to-paid process map with an AI-assisted quote step;
// SOPs; automation rules; an AI quote-drafting skill; roles and
// permissions; dashboard charts; and constraint stage mappings so
// the constraint finder reads service stages correctly on day one.
//
// It is a plain portable template in the same format export
// produces, so installing it exercises the same path as importing
// a file. Setup only: no customer rows, no credentials. Installing
// it twice into one business creates nothing the second time.

import type { PortableTemplate } from "./portable-templates";
import { AGENCY_TEMPLATE } from "./agency-template";

const graph = {
  nodes: [
    { id: "n-start", kind: "start", title: "Start", x: 60, y: 300 },
    { id: "n-intake", kind: "task", title: "Intake call and qualify", x: 300, y: 300, stepId: "s-intake" },
    { id: "n-quote", kind: "task", title: "Draft quote with AI", x: 540, y: 300, stepId: "s-quote" },
    { id: "n-decide", kind: "gateway-if", title: "Decision: quote accepted?", x: 780, y: 300 },
    { id: "n-schedule", kind: "task", title: "Schedule crew and materials", x: 1020, y: 180, stepId: "s-schedule" },
    { id: "n-followup", kind: "task", title: "Follow up on open quote", x: 1020, y: 420, stepId: "s-followup" },
    { id: "n-job", kind: "task", title: "Do the job", x: 1260, y: 180, stepId: "s-job" },
    { id: "n-invoice", kind: "task", title: "Invoice and ask for review", x: 1500, y: 180, stepId: "s-invoice" },
    { id: "n-end", kind: "end", title: "End", x: 1740, y: 300 },
  ],
  edges: [
    { id: "e1", from: "n-start", to: "n-intake" },
    { id: "e2", from: "n-intake", to: "n-quote" },
    { id: "e3", from: "n-quote", to: "n-decide" },
    { id: "e4", from: "n-decide", to: "n-schedule", label: "Accepted", share: 60 },
    { id: "e5", from: "n-decide", to: "n-followup", label: "Not yet", share: 40 },
    { id: "e6", from: "n-schedule", to: "n-job" },
    { id: "e7", from: "n-job", to: "n-invoice" },
    { id: "e8", from: "n-invoice", to: "n-end" },
    { id: "e9", from: "n-followup", to: "n-end" },
  ],
  steps: [
    {
      id: "s-intake", title: "Intake call and qualify", role: "Office", assigneeKind: "person",
      executionMode: "human", queue: "Office queue", backupRole: "Owner", responseMinutes: 60,
      minutesPerRun: 15, reworkMinutesPerRun: 2, waitMinutesPerRun: 120, hourlyRate: 35,
      timesPerMonth: 40, sopId: "svc-sop-intake", sopVersion: "v1", verified: false,
    },
    {
      id: "s-quote", title: "Draft quote with AI", role: "Estimator", assigneeKind: "ai",
      executionMode: "ai-assisted", queue: "Estimating queue", backupRole: "Owner", responseMinutes: 240,
      minutesPerRun: 20, reworkMinutesPerRun: 5, waitMinutesPerRun: 480, hourlyRate: 55,
      timesPerMonth: 30, aiInputTokens: 6000, aiOutputTokens: 1500,
      skillId: "svc-skill-quote", sopId: "svc-sop-quote", sopVersion: "v1", verified: false,
    },
    {
      id: "s-schedule", title: "Schedule crew and materials", role: "Office", assigneeKind: "person",
      executionMode: "human", queue: "Dispatch queue", backupRole: "Field lead", responseMinutes: 480,
      minutesPerRun: 20, reworkMinutesPerRun: 5, waitMinutesPerRun: 1440, hourlyRate: 35,
      timesPerMonth: 18, verified: false,
    },
    {
      id: "s-followup", title: "Follow up on open quote", role: "Office", assigneeKind: "person",
      executionMode: "human", queue: "Office queue", backupRole: "Owner", responseMinutes: 1440,
      minutesPerRun: 10, reworkMinutesPerRun: 0, waitMinutesPerRun: 2880, hourlyRate: 35,
      timesPerMonth: 12, sopId: "svc-sop-quote", sopVersion: "v1", verified: false,
    },
    {
      id: "s-job", title: "Do the job", role: "Field lead", assigneeKind: "person",
      executionMode: "human", queue: "Crew queue", backupRole: "Owner", responseMinutes: 60,
      minutesPerRun: 360, reworkMinutesPerRun: 30, waitMinutesPerRun: 4320, hourlyRate: 50,
      timesPerMonth: 18, sopId: "svc-sop-jobday", sopVersion: "v1", verified: false,
    },
    {
      id: "s-invoice", title: "Invoice and ask for review", role: "Finance", assigneeKind: "person",
      executionMode: "human", queue: "Office queue", backupRole: "Owner", responseMinutes: 480,
      minutesPerRun: 15, reworkMinutesPerRun: 2, waitMinutesPerRun: 1440, hourlyRate: 40,
      timesPerMonth: 18, sopId: "svc-sop-invoice", sopVersion: "v1", verified: false,
    },
  ],
};

export const SERVICE_BUSINESS_TEMPLATE: PortableTemplate = {
  kind: "actus-template",
  version: 1,
  id: "service-business",
  name: "Service business",
  description:
    "Quote, schedule, do the job, and invoice it. Starter sidebar, jobs and dispatch, " +
    "a lead-to-paid process map, SOPs, automations, an AI quote skill, roles, an " +
    "operations dashboard, and constraint stage mappings. Setup only, no records.",
  industry: "Local service business",
  exportedAt: "2026-12-14T00:00:00.000Z",
  sidebar: {
    mode: "starter",
    modules: ["crm", "workflows", "projects", "reporting", "sales", "accounting"],
    tabs: [
      {
        id: "svc-tab-playbook", parentKey: "workflows", kind: "page", label: "Service playbook",
        icon: "book", target: "", position: 10, visible: true,
        config: {
          blocks: [
            { type: "heading", text: "Service playbook" },
            { type: "text", text: "Every lead gets a same-day response. Every quote gets a follow-up date. Every finished job gets an invoice and a review request the same day." },
            { type: "todo", text: "Check the dispatch board before 8am", done: false },
            { type: "todo", text: "Follow up every quote older than three days", done: false },
            { type: "todo", text: "Invoice finished jobs before end of day", done: false },
          ],
        },
      },
      {
        id: "svc-tab-jobs", parentKey: "projects", kind: "link", label: "Jobs board",
        icon: "clipboard", target: "projects:jobs", position: 11, visible: true, config: {},
      },
      {
        id: "svc-tab-dispatch", parentKey: "projects", kind: "link", label: "Dispatch",
        icon: "calendar", target: "projects:scheduling-and-dispatch", position: 12, visible: true, config: {},
      },
      {
        id: "svc-tab-checklists", parentKey: "projects", kind: "database", label: "Job checklists",
        icon: "checksq", target: "custom:service-checklists", position: 13, visible: true, config: {},
      },
      {
        id: "svc-tab-quotes", parentKey: "sales", kind: "link", label: "Quotes",
        icon: "doc", target: "sales:quotes-and-proposals", position: 14, visible: true, config: {},
      },
      {
        id: "svc-tab-ops", parentKey: "reporting", kind: "report", label: "Operations",
        icon: "pie", target: "dashboard:svc-dashboard-ops", position: 15, visible: true, config: {},
      },
    ],
  },
  schemas: {
    databases: [
      {
        key: "projects:jobs", module: "projects", subKey: "jobs",
        cols: [["Job"], ["Company"], ["Status", "chip"], ["Scheduled", "date"], ["Ends", "date"], ["Site address", "place"], ["Location", "chip"], ["Department", "chip"], ["Entity"]],
      },
      {
        key: "projects:tasks", module: "projects", subKey: "tasks",
        cols: [["Task"], ["Status", "chip"], ["Due", "date"], ["Priority", "chip"], ["Assigned to"], ["Entity"]],
      },
      {
        key: "projects:scheduling-and-dispatch", module: "projects", subKey: "scheduling-and-dispatch",
        cols: [["Assignment"], ["Job"], ["Crew"], ["When", "date"], ["Entity", "chip"]],
      },
      {
        key: "custom:service-checklists", module: "custom", subKey: "service-checklists",
        cols: [["Title"], ["Job"], ["Status", "chip"], ["Due", "date"], ["Place", "place"], ["Entity", "chip"]],
      },
      {
        key: "sales:quotes-and-proposals", module: "sales", subKey: "quotes-and-proposals",
        cols: [["Quote"], ["Company"], ["Deal"], ["Contact"], ["Subtotal", "money"], ["Tax", "money"], ["Total", "money"], ["Status", "chip"], ["Valid until", "date"], ["Terms"], ["Location", "chip"], ["Department", "chip"], ["Project", "chip"], ["Entity"]],
      },
      {
        key: "sales:sales-orders", module: "sales", subKey: "sales-orders",
        cols: [["Order"], ["Company"], ["Deal"], ["Quote"], ["Subtotal", "money"], ["Tax", "money"], ["Total", "money"], ["Delivery due", "date"], ["Status", "chip"], ["Location", "chip"], ["Department", "chip"], ["Project", "chip"], ["Entity", "chip"]],
      },
      {
        key: "crm:support-tickets", module: "crm", subKey: "support-tickets",
        cols: [["Ticket"], ["Company"], ["Contact"], ["Status", "chip"], ["Priority"], ["Due", "date"], ["Entity", "chip"]],
      },
      {
        key: "workflows:automations", module: "workflows", subKey: "automations",
        cols: [["Automation"], ["When"], ["Action"], ["Status", "chip"], ["Trigger"], ["Condition"], ["Action type"], ["Last run", "date"], ["Runs"], ["Entity", "chip"]],
      },
      {
        key: "workflows:sop-library-and-knowledge-base", module: "workflows", subKey: "sop-library-and-knowledge-base",
        cols: [["Guide"], ["Category", "chip"], ["Updated", "date"], ["Views"], ["Entity"]],
      },
      {
        key: "users:roles-and-permissions", module: "users", subKey: "roles-and-permissions",
        cols: [["Role"], ["Members"], ["Access"], ["Notes"]],
      },
      {
        key: "users:role-tab-permissions", module: "users", subKey: "role-tab-permissions",
        cols: [["Role"], ["Permissions"], ["Notes"]],
      },
    ],
    userDbs: [],
    customCols: [
      { dbKey: "projects:jobs", colId: "svc-crew-size", label: "Crew size", type: "number", options: null, target: null, multi: false, position: 20 },
      { dbKey: "projects:jobs", colId: "svc-booked-hours", label: "Booked hours", type: "number", options: null, target: null, multi: false, position: 21 },
      { dbKey: "sales:quotes-and-proposals", colId: "svc-follow-up", label: "Follow-up date", type: "date", options: null, target: null, multi: false, position: 20 },
    ],
    labels: [{ dbKey: "projects:jobs", colId: "c6", label: "Service area" }],
    hiddenCols: [],
    columnOrders: [
      { dbKey: "projects:jobs", colIds: ["c0", "c2", "c3", "c1", "c5", "c6", "svc-crew-size", "svc-booked-hours", "c4", "c7", "c8"] },
    ],
    views: [
      { dbKey: "projects:jobs", viewId: "svc-v-board", name: "Jobs by status", type: "board", groupBy: "c2", dateBy: null, endBy: null, coverBy: null, addressBy: null, settings: null, position: 20 },
      { dbKey: "projects:jobs", viewId: "svc-v-cal", name: "Job calendar", type: "calendar", groupBy: null, dateBy: "c3", endBy: "c4", coverBy: null, addressBy: null, settings: null, position: 21 },
      { dbKey: "projects:jobs", viewId: "svc-v-map", name: "Job map", type: "map", groupBy: null, dateBy: null, endBy: null, coverBy: null, addressBy: "c5", settings: null, position: 22 },
      { dbKey: "sales:quotes-and-proposals", viewId: "svc-v-board", name: "Quotes by status", type: "board", groupBy: "c7", dateBy: null, endBy: null, coverBy: null, addressBy: null, settings: null, position: 20 },
      { dbKey: "custom:service-checklists", viewId: "v-table", name: "Table", type: "table", groupBy: null, dateBy: null, endBy: null, coverBy: null, addressBy: null, settings: null, position: 0 },
      { dbKey: "custom:service-checklists", viewId: "v-board", name: "Board", type: "board", groupBy: "c2", dateBy: null, endBy: null, coverBy: null, addressBy: null, settings: null, position: 1 },
      { dbKey: "custom:service-checklists", viewId: "v-cal", name: "Calendar", type: "calendar", groupBy: null, dateBy: "c3", endBy: null, coverBy: null, addressBy: null, settings: null, position: 2 },
    ],
    activeViews: [{ dbKey: "custom:service-checklists", viewId: "v-table" }],
  },
  maps: [
    {
      id: "svc-map-lead-to-paid", title: "Lead to paid job", seedKey: "service-business:lead-to-paid",
      current: graph,
    },
  ],
  setupRows: [
    {
      dbKey: "workflows:sop-library-and-knowledge-base", id: "svc-sop-intake",
      cells: ["svc-sop-intake", "Intake call: qualify and book the visit (v1)", "Office", "2026-12-14", 0, ""],
    },
    {
      dbKey: "workflows:sop-library-and-knowledge-base", id: "svc-sop-quote",
      cells: ["svc-sop-quote", "Quote within one business day, follow up on day three (v1)", "Estimating", "2026-12-14", 0, ""],
    },
    {
      dbKey: "workflows:sop-library-and-knowledge-base", id: "svc-sop-jobday",
      cells: ["svc-sop-jobday", "Job day checklist: arrive, protect, do, walk through (v1)", "Field", "2026-12-14", 0, ""],
    },
    {
      dbKey: "workflows:sop-library-and-knowledge-base", id: "svc-sop-invoice",
      cells: ["svc-sop-invoice", "Invoice the same day and ask for the review (v1)", "Finance", "2026-12-14", 0, ""],
    },
    {
      dbKey: "workflows:automations", id: "svc-auto-leads",
      cells: ["svc-auto-leads", "Assign new leads round robin", "Lead created", "Set owner", "On", "lead.created", "{}", "assign.owner.round_robin", "", 0, ""],
    },
    {
      dbKey: "workflows:automations", id: "svc-auto-invoice",
      cells: ["svc-auto-invoice", "Draft invoice when a job completes", "Job status is Complete", "Create invoice draft", "On", "job.completed", "{}", "create.invoice.draft", "", 0, ""],
    },
    {
      dbKey: "workflows:automations", id: "svc-auto-won",
      cells: ["svc-auto-won", "Notify the manager when a deal is won", "Stage is Won", "Notify manager", "On", "deal.stage_changed", "{\"stage\":\"Won\"}", "notify.manager", "", 0, ""],
    },
    {
      dbKey: "users:roles-and-permissions", id: "svc-role-owner",
      cells: ["svc-role-owner", "Owner", "0", "Full access", "Owns the constraint call and the books"],
    },
    {
      dbKey: "users:roles-and-permissions", id: "svc-role-office",
      cells: ["svc-role-office", "Office", "0", "Assigned modules", "Intake, scheduling, dispatch, follow-up"],
    },
    {
      dbKey: "users:roles-and-permissions", id: "svc-role-estimator",
      cells: ["svc-role-estimator", "Estimator", "0", "Assigned modules", "Quotes and proposals"],
    },
    {
      dbKey: "users:role-tab-permissions", id: "svc-perm-office",
      cells: [
        "svc-perm-office", "Office",
        JSON.stringify({
          crm: { view: true, edit: true }, "crm:deals": { view: true, edit: true },
          projects: { view: true, edit: true }, "projects:jobs": { view: true, edit: true },
          "projects:scheduling-and-dispatch": { view: true, edit: true },
          workflows: { view: true, edit: false }, accounting: { view: false, edit: false },
        }),
        "Service business template: office runs intake and dispatch, not the books",
      ],
    },
    {
      dbKey: "users:role-tab-permissions", id: "svc-perm-field",
      cells: [
        "svc-perm-field", "Field lead",
        JSON.stringify({
          projects: { view: true, edit: true }, "projects:jobs": { view: true, edit: true },
          "projects:tasks": { view: true, edit: true },
          sales: { view: false, edit: false }, accounting: { view: false, edit: false },
        }),
        "Service business template: crews see jobs and tasks, not quotes or books",
      ],
    },
  ],
  skills: [
    {
      id: "svc-skill-quote", name: "Draft a service quote",
      instructions:
        "Draft a quote from the job notes: scope in plain words, line items with quantities, " +
        "what is included and excluded, the total, valid-until date, and the next step to accept. " +
        "Never invent prices: use only rates given in the notes and mark anything missing for the estimator.",
      examples: "Good: three line items, each with quantity and rate, exclusions named, one clear accept step.",
      contextNotes: "Needs the job notes, site measurements, and the rate card from the ERP.",
      memoryNotes: "Remember the business tone: direct, friendly, no jargon.",
      tools: "Read job and quote records. Draft only; a person approves before sending.",
    },
  ],
  skillVersions: [
    {
      id: "svc-skill-quote-v1", skillId: "svc-skill-quote", versionNo: 1, approved: true,
      snapshot: { name: "Draft a service quote", instructions: "Draft from job notes with line items, exclusions, total, and accept step. Never invent prices." },
      examples: [{ input: "Replace water heater, 50 gallon, attic access", expected: "Quote draft with removal, unit, install lines and exclusions" }],
    },
  ],
  taskLinks: [{ taskId: "s-quote", skillId: "svc-skill-quote" }],
  aiSettings: { approvalMode: "ask" },
  roles: {
    columnAccess: [
      {
        dbKey: "sales:quotes-and-proposals", colId: "c6",
        viewRoles: ["Admin", "Manager", "Finance", "Estimator"],
        editRoles: ["Admin", "Manager", "Estimator"],
      },
    ],
    pageVisibility: [
      { itemKey: "backup", role: "Staff", visible: false },
      { itemKey: "health", role: "Staff", visible: false },
    ],
  },
  dashboards: {
    savedSearches: [
      {
        id: "svc-chart-jobs-status", kind: "chart", name: "Jobs by status", schedule: "None", position: 20,
        definition: { dbKey: "projects:jobs", filters: [], groupBy: "c2", metric: null, chartType: "bar" },
      },
      {
        id: "svc-chart-quotes-status", kind: "chart", name: "Quotes by status", schedule: "None", position: 21,
        definition: { dbKey: "sales:quotes-and-proposals", filters: [], groupBy: "c7", metric: "sum:c6", chartType: "bar" },
      },
      {
        id: "svc-report-open-jobs", kind: "report", name: "Open jobs", schedule: "None", position: 22,
        definition: { dbKey: "projects:jobs", filters: [{ colId: "c2", op: "is_not", value: "Complete" }], columns: ["c0", "c1", "c2", "c3"] },
      },
    ],
    layouts: [
      {
        id: "svc-dashboard-ops", name: "Service operations", position: 20,
        chartIds: ["svc-chart-jobs-status", "svc-chart-quotes-status"],
        blocks: [
          { id: "svc-block-jobs", chartId: "svc-chart-jobs-status", size: "medium" },
          { id: "svc-block-quotes", chartId: "svc-chart-quotes-status", size: "medium" },
        ],
      },
    ],
  },
  constraintMappings: [
    { source: "deals", stageKey: "new lead", stageLabel: "New lead", meaning: "open" },
    { source: "deals", stageKey: "qualified", stageLabel: "Qualified", meaning: "open" },
    { source: "deals", stageKey: "proposal", stageLabel: "Proposal", meaning: "open" },
    { source: "deals", stageKey: "won", stageLabel: "Won", meaning: "committed" },
    { source: "deals", stageKey: "lost", stageLabel: "Lost", meaning: "cancelled" },
    { source: "quotes", stageKey: "sent", stageLabel: "Sent", meaning: "open" },
    { source: "quotes", stageKey: "accepted", stageLabel: "Accepted", meaning: "committed" },
    { source: "quotes", stageKey: "declined", stageLabel: "Declined", meaning: "cancelled" },
    { source: "orders", stageKey: "scheduled", stageLabel: "Scheduled", meaning: "committed" },
    { source: "orders", stageKey: "complete", stageLabel: "Complete", meaning: "completed" },
    { source: "orders", stageKey: "cancelled", stageLabel: "Cancelled", meaning: "cancelled" },
    { source: "tickets", stageKey: "open", stageLabel: "Open", meaning: "open" },
    { source: "tickets", stageKey: "resolved", stageLabel: "Resolved", meaning: "completed" },
    { source: "tasks", stageKey: "to do", stageLabel: "To do", meaning: "open" },
    { source: "tasks", stageKey: "in progress", stageLabel: "In progress", meaning: "open" },
    { source: "tasks", stageKey: "done", stageLabel: "Done", meaning: "completed" },
  ],
  websitePostTypes: [
    { id: "svc-pt-testimonials", label: "Testimonials", dbKey: "crm:referrals-and-reviews", slugPattern: "/testimonials/:slug", public: true, schema: "Review", showInSidebar: true },
  ],
  widgetBindings: [
    { id: "svc-bind-dispatch-approval", label: "Dispatch approval", parentKey: "projects", sourceDbKey: "sales:sales-orders",
      allowedFields: ["Order", "Company", "Delivery due", "Status"], operations: ["read", "request-approval", "start-workflow"], position: 31 },
  ],
};

export const BUILTIN_TEMPLATES: PortableTemplate[] = [SERVICE_BUSINESS_TEMPLATE, AGENCY_TEMPLATE];
