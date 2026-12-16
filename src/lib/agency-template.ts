// The included agency template (V01, Dec 16, 2026).
//
// The second reference configuration beside the local service
// business template: same application build, same portable
// template format, different setup. Client work runs as projects
// and tasks (the existing projects:projects and projects:tasks
// databases, schema only here, records never carried), retainers
// and deliverables are custom databases with two-way relations,
// and the website carries a Case studies post type in its own
// sidebar. Blank process definition, SOP structure, roles with no
// occupants, a configurable retainer widget binding, and an AI
// status-draft skill with an approved version. Setup only: no
// customer rows, no credentials, no personal widgets.

import type { PortableTemplate } from "./portable-templates";

const rel = (target: string, reciprocalLabel: string, reciprocalColId: string) => [
  target,
  "relcfg:" + JSON.stringify({ limit: "many", twoWay: true, reciprocalLabel, reciprocalColId, reciprocalOf: "" }),
];

const graph = {
  nodes: [
    { id: "n-start", kind: "start", title: "Start", x: 60, y: 300 },
    { id: "n-brief", kind: "task", title: "Take the brief and confirm scope", x: 300, y: 300, stepId: "s-brief" },
    { id: "n-plan", kind: "task", title: "Plan deliverables and assign roles", x: 540, y: 300, stepId: "s-plan" },
    { id: "n-produce", kind: "task", title: "Produce the work", x: 780, y: 300, stepId: "s-produce" },
    { id: "n-review", kind: "gateway-if", title: "Decision: client approved?", x: 1020, y: 300 },
    { id: "n-revise", kind: "task", title: "Revise from client feedback", x: 1020, y: 520, stepId: "s-revise" },
    { id: "n-report", kind: "task", title: "Report results and invoice", x: 1260, y: 180, stepId: "s-report" },
    { id: "n-end", kind: "end", title: "End", x: 1500, y: 300 },
  ],
  edges: [
    { id: "e1", from: "n-start", to: "n-brief" },
    { id: "e2", from: "n-brief", to: "n-plan" },
    { id: "e3", from: "n-plan", to: "n-produce" },
    { id: "e4", from: "n-produce", to: "n-review" },
    { id: "e5", from: "n-review", to: "n-report", label: "Approved", share: 70 },
    { id: "e6", from: "n-review", to: "n-revise", label: "Changes", share: 30 },
    { id: "e7", from: "n-revise", to: "n-produce" },
    { id: "e8", from: "n-report", to: "n-end" },
  ],
  steps: [
    { id: "s-brief", title: "Take the brief and confirm scope", role: "Account lead", assigneeKind: "person", executionMode: "human", queue: "Account queue", backupRole: "Owner", responseMinutes: 480, minutesPerRun: 45, reworkMinutesPerRun: 5, waitMinutesPerRun: 1440, hourlyRate: 75, timesPerMonth: 8, sopId: "ag-sop-brief", sopVersion: "v1", verified: false },
    { id: "s-plan", title: "Plan deliverables and assign roles", role: "Strategist", assigneeKind: "person", executionMode: "human", queue: "Strategy queue", backupRole: "Account lead", responseMinutes: 1440, minutesPerRun: 60, reworkMinutesPerRun: 10, waitMinutesPerRun: 2880, hourlyRate: 85, timesPerMonth: 8, verified: false },
    { id: "s-produce", title: "Produce the work", role: "Designer", assigneeKind: "person", executionMode: "human", queue: "Production queue", backupRole: "Strategist", responseMinutes: 1440, minutesPerRun: 480, reworkMinutesPerRun: 60, waitMinutesPerRun: 7200, hourlyRate: 65, timesPerMonth: 12, sopId: "ag-sop-produce", sopVersion: "v1", verified: false },
    { id: "s-revise", title: "Revise from client feedback", role: "Designer", assigneeKind: "person", executionMode: "human", queue: "Production queue", backupRole: "Account lead", responseMinutes: 1440, minutesPerRun: 120, reworkMinutesPerRun: 15, waitMinutesPerRun: 2880, hourlyRate: 65, timesPerMonth: 6, verified: false },
    { id: "s-report", title: "Report results and invoice", role: "Account lead", assigneeKind: "ai", executionMode: "ai-assisted", queue: "Account queue", backupRole: "Finance", responseMinutes: 1440, minutesPerRun: 30, reworkMinutesPerRun: 5, waitMinutesPerRun: 1440, hourlyRate: 75, timesPerMonth: 10, aiInputTokens: 5000, aiOutputTokens: 1200, skillId: "ag-skill-status", sopId: "ag-sop-report", sopVersion: "v1", verified: false },
  ],
};

export const AGENCY_TEMPLATE: PortableTemplate = {
  kind: "actus-template",
  version: 1,
  id: "agency",
  name: "Agency",
  description:
    "Client projects, deliverables, and retainers on the same Actus build: starter sidebar, " +
    "two-way relations between projects and deliverables, a brief-to-report process map, SOPs, " +
    "automations, an AI status skill, roles, an agency dashboard, a Case studies website post " +
    "type, and a retainer widget binding. Setup only, no records.",
  industry: "Agency",
  exportedAt: "2026-12-16T00:00:00.000Z",
  sidebar: {
    mode: "starter",
    modules: ["crm", "workflows", "projects", "reporting", "sales", "accounting", "marketing", "website"],
    tabs: [
      { id: "ag-tab-playbook", parentKey: "workflows", kind: "page", label: "Agency playbook", icon: "book", target: "", position: 10, visible: true,
        config: { blocks: [
          { type: "heading", text: "Agency playbook" },
          { type: "text", text: "Every brief gets a scope confirmation. Every deliverable has a role owner and a due date. Every retainer month ends with a report and an invoice." },
          { type: "todo", text: "Check deliverables due this week", done: false },
          { type: "todo", text: "Flag retainers over their hours", done: false },
        ] } },
      { id: "ag-tab-projects", parentKey: "projects", kind: "link", label: "Client projects", icon: "clipboard", target: "projects:projects", position: 11, visible: true, config: {} },
      { id: "ag-tab-deliverables", parentKey: "projects", kind: "database", label: "Deliverables", icon: "checksq", target: "custom:agency-deliverables", position: 12, visible: true, config: {} },
      { id: "ag-tab-retainers", parentKey: "sales", kind: "database", label: "Retainers", icon: "doc", target: "custom:agency-retainers", position: 13, visible: true, config: {} },
      { id: "ag-tab-ops", parentKey: "reporting", kind: "report", label: "Agency operations", icon: "pie", target: "dashboard:ag-dashboard-ops", position: 14, visible: true, config: {} },
    ],
  },
  schemas: {
    databases: [
      { key: "projects:projects", module: "projects", subKey: "projects",
        cols: [["Project"], ["Company"], ["Status", "chip"], ["Due", "date"], ["Location", "chip"], ["Department", "chip"], ["Budget", "money"], ["Entity"]] },
      { key: "projects:tasks", module: "projects", subKey: "tasks",
        cols: [["Task"], ["Status", "chip"], ["Due", "date"], ["Priority", "chip"], ["Assigned to"], ["Entity"]] },
      { key: "custom:agency-deliverables", module: "custom", subKey: "agency-deliverables",
        cols: [["Deliverable"], ["Status", "chip"], ["Due", "date"], ["Role owner"], ["Entity", "chip"]] },
      { key: "custom:agency-retainers", module: "custom", subKey: "agency-retainers",
        cols: [["Retainer"], ["Client"], ["Monthly hours"], ["Rate", "money"], ["Status", "chip"], ["Entity", "chip"]] },
      { key: "website:case-studies", module: "website", subKey: "case-studies",
        cols: [["Case study"], ["Client"], ["Status", "chip"], ["Summary"], ["Entity", "chip"]] },
      { key: "website:post-types", module: "website", subKey: "post-types",
        cols: [["Post type"], ["Database"], ["Slug pattern"], ["Public", "chip"], ["Single template"], ["Schema"], ["Settings"]] },
      { key: "workflows:automations", module: "workflows", subKey: "automations",
        cols: [["Automation"], ["When"], ["Action"], ["Status", "chip"], ["Trigger"], ["Condition"], ["Action type"], ["Last run", "date"], ["Runs"], ["Entity", "chip"]] },
      { key: "workflows:sop-library-and-knowledge-base", module: "workflows", subKey: "sop-library-and-knowledge-base",
        cols: [["Guide"], ["Category", "chip"], ["Updated", "date"], ["Views"], ["Entity"]] },
      { key: "users:roles-and-permissions", module: "users", subKey: "roles-and-permissions",
        cols: [["Role"], ["Members"], ["Access"], ["Notes"]] },
      { key: "users:role-tab-permissions", module: "users", subKey: "role-tab-permissions",
        cols: [["Role"], ["Permissions"], ["Notes"]] },
    ],
    userDbs: [
      { module: "custom", subKey: "agency-deliverables", label: "Deliverables", icon: "table", description: "Client deliverables with role owners and due dates" },
      { module: "custom", subKey: "agency-retainers", label: "Retainers", icon: "table", description: "Monthly client retainers and their hours" },
    ],
    customCols: [
      // Two-way relation: a deliverable belongs to a project, and
      // the project shows its deliverables back.
      { dbKey: "custom:agency-deliverables", colId: "ag-project", label: "Project", type: "relation", options: rel("projects:projects", "Deliverables", "ag-deliverables"), target: "projects:projects", multi: false, position: 20 },
      { dbKey: "projects:projects", colId: "ag-deliverables", label: "Deliverables", type: "relation", options: rel("custom:agency-deliverables", "Project", "ag-project"), target: "custom:agency-deliverables", multi: true, position: 20 },
      { dbKey: "custom:agency-retainers", colId: "ag-hours-used", label: "Hours used this month", type: "number", options: null, target: null, multi: false, position: 20 },
    ],
    labels: [{ dbKey: "projects:projects", colId: "c5", label: "Practice area" }],
    hiddenCols: [],
    columnOrders: [
      { dbKey: "custom:agency-deliverables", colIds: ["c0", "ag-project", "c1", "c2", "c3", "c4"] },
    ],
    views: [
      { dbKey: "projects:projects", viewId: "ag-v-board", name: "Projects by status", type: "board", groupBy: "c2", dateBy: null, endBy: null, coverBy: null, addressBy: null, settings: null, position: 20 },
      { dbKey: "custom:agency-deliverables", viewId: "ag-v-board", name: "Deliverables by status", type: "board", groupBy: "c1", dateBy: null, endBy: null, coverBy: null, addressBy: null, settings: null, position: 20 },
      { dbKey: "custom:agency-deliverables", viewId: "ag-v-cal", name: "Deliverable calendar", type: "calendar", groupBy: null, dateBy: "c2", endBy: null, coverBy: null, addressBy: null, settings: null, position: 21 },
      { dbKey: "custom:agency-retainers", viewId: "ag-v-table", name: "Table", type: "table", groupBy: null, dateBy: null, endBy: null, coverBy: null, addressBy: null, settings: null, position: 0 },
    ],
    activeViews: [{ dbKey: "custom:agency-retainers", viewId: "ag-v-table" }],
  },
  maps: [{ id: "ag-map-brief-to-report", title: "Brief to report", seedKey: "agency:brief-to-report", current: graph }],
  setupRows: [
    { dbKey: "workflows:sop-library-and-knowledge-base", id: "ag-sop-brief", cells: ["ag-sop-brief", "Brief intake: confirm scope, budget, and decision maker (v1)", "Accounts", "2026-12-16", 0, ""] },
    { dbKey: "workflows:sop-library-and-knowledge-base", id: "ag-sop-produce", cells: ["ag-sop-produce", "Production: role owner, due date, internal review before client review (v1)", "Production", "2026-12-16", 0, ""] },
    { dbKey: "workflows:sop-library-and-knowledge-base", id: "ag-sop-report", cells: ["ag-sop-report", "Monthly report: results, hours, next steps, invoice (v1)", "Accounts", "2026-12-16", 0, ""] },
    { dbKey: "workflows:automations", id: "ag-auto-due", cells: ["ag-auto-due", "Notify account lead when a deliverable is due tomorrow", "Deliverable due date", "Notify manager", "On", "task.due_soon", "{}", "notify.manager", "", 0, ""] },
    { dbKey: "users:roles-and-permissions", id: "ag-role-owner", cells: ["ag-role-owner", "Owner", "0", "Full access", "Owns the constraint call and the books"] },
    { dbKey: "users:roles-and-permissions", id: "ag-role-account", cells: ["ag-role-account", "Account lead", "0", "Assigned modules", "Briefs, client reviews, reporting"] },
    { dbKey: "users:roles-and-permissions", id: "ag-role-designer", cells: ["ag-role-designer", "Designer", "0", "Assigned modules", "Production deliverables"] },
    { dbKey: "users:role-tab-permissions", id: "ag-perm-designer", cells: ["ag-perm-designer", "Designer",
      JSON.stringify({ projects: { view: true, edit: true }, "projects:tasks": { view: true, edit: true }, workflows: { view: true, edit: false }, accounting: { view: false, edit: false }, sales: { view: false, edit: false } }),
      "Agency template: designers see projects and tasks, not retainers or books"] },
  ],
  skills: [{
    id: "ag-skill-status", name: "Draft a client status update",
    instructions: "Draft a short client status update from project and deliverable records: done this period, in progress, blocked, next steps. Cite only records given; mark missing numbers instead of inventing them.",
    examples: "Good: three bullets done, one blocked item named, one clear next step with a date.",
    contextNotes: "", memoryNotes: "", tools: "Read project and deliverable records. Draft only; a person approves before sending.",
  }],
  skillVersions: [{
    id: "ag-skill-status-v1", skillId: "ag-skill-status", versionNo: 1, approved: true,
    snapshot: { name: "Draft a client status update", instructions: "Draft from project records: done, in progress, blocked, next steps. Never invent numbers." },
    examples: [{ input: "Homepage approved, landing page in review", expected: "Status draft naming both, with the review as the next step" }],
  }],
  taskLinks: [{ taskId: "s-report", skillId: "ag-skill-status" }],
  aiSettings: { approvalMode: "ask" },
  roles: {
    columnAccess: [
      { dbKey: "custom:agency-retainers", colId: "c3", viewRoles: ["Admin", "Manager", "Finance", "Account lead"], editRoles: ["Admin", "Manager", "Finance"] },
    ],
    pageVisibility: [
      { itemKey: "backup", role: "Staff", visible: false },
      { itemKey: "health", role: "Staff", visible: false },
    ],
  },
  dashboards: {
    savedSearches: [
      { id: "ag-chart-projects-status", kind: "chart", name: "Projects by status", schedule: "None", position: 20, definition: { dbKey: "projects:projects", filters: [], groupBy: "c2", metric: null, chartType: "bar" } },
      { id: "ag-chart-deliverables-status", kind: "chart", name: "Deliverables by status", schedule: "None", position: 21, definition: { dbKey: "custom:agency-deliverables", filters: [], groupBy: "c1", metric: null, chartType: "bar" } },
    ],
    layouts: [{ id: "ag-dashboard-ops", name: "Agency operations", position: 20, chartIds: ["ag-chart-projects-status", "ag-chart-deliverables-status"],
      blocks: [{ id: "ag-block-projects", chartId: "ag-chart-projects-status", size: "medium" }, { id: "ag-block-deliverables", chartId: "ag-chart-deliverables-status", size: "medium" }] }],
  },
  constraintMappings: [
    { source: "deals", stageKey: "new lead", stageLabel: "New lead", meaning: "open" },
    { source: "deals", stageKey: "proposal", stageLabel: "Proposal", meaning: "open" },
    { source: "deals", stageKey: "won", stageLabel: "Won", meaning: "committed" },
    { source: "deals", stageKey: "lost", stageLabel: "Lost", meaning: "cancelled" },
    { source: "tasks", stageKey: "to do", stageLabel: "To do", meaning: "open" },
    { source: "tasks", stageKey: "in progress", stageLabel: "In progress", meaning: "open" },
    { source: "tasks", stageKey: "done", stageLabel: "Done", meaning: "completed" },
  ],
  websitePostTypes: [
    { id: "ag-pt-case-studies", label: "Case studies", dbKey: "website:case-studies", slugPattern: "/case-studies/:slug", public: true, schema: "", showInSidebar: true },
  ],
  widgetBindings: [
    { id: "ag-bind-retainer-exceptions", label: "Retainer exceptions", parentKey: "sales", sourceDbKey: "custom:agency-retainers",
      allowedFields: ["Retainer", "Client", "Monthly hours", "Hours used this month", "Status"], operations: ["read", "create-task"], position: 31 },
  ],
};
