// V01 capability catalog (Dec 16, 2026).
//
// One honest map of what Actus can be configured to do: every
// shipped module with its owner role, launch state, data
// footprint, permission tests, UI proof, and backup coverage.
// Loadable configurations (templates a business can install today)
// are listed separately from industry names that are only future
// research, so a name on a list never reads as a shipped setup.
// The same application build serves every configuration; nothing
// here forks the product per industry.

export type CapabilityEntry = {
  moduleId: string;
  label: string;
  owner: string;
  launchState: "available" | "preview";
  dataFootprint: string;
  permissionTests: string[];
  uiProof: string;
  backupCoverage: string;
};

export const CAPABILITY_CATALOG: CapabilityEntry[] = [
  { moduleId: "crm", label: "CRM", owner: "Operations lead", launchState: "available", dataFootprint: "crm_records (deals, contacts, companies) plus crm:* seed databases", permissionTests: ["tests/auth-gaps.test.mjs", "tests/security-highs-min-b.test.mjs"], uiProof: "CRM tab in the ERP shell", backupCoverage: "crm_records and seed_rows in backup" },
  { moduleId: "projects", label: "Projects / jobs", owner: "Operations lead", launchState: "available", dataFootprint: "projects:* seed databases including projects:projects and projects:tasks", permissionTests: ["tests/workspace-tabs.test.mjs"], uiProof: "Projects tab with jobs and tasks boards", backupCoverage: "seed_rows and custom values in backup" },
  { moduleId: "workflows", label: "Processes", owner: "Operations lead", launchState: "available", dataFootprint: "process_maps, process_versions, process_runs, process_step_events, event_outbox", permissionTests: ["tests/r03-r05-work-queue-outbox.test.mjs", "tests/business-roles-handoff.test.mjs"], uiProof: "One process tree and My Day in the ERP shell", backupCoverage: "process_* and event_* tables in backup" },
  { moduleId: "sales", label: "Sales / orders", owner: "Finance", launchState: "available", dataFootprint: "sales:* seed databases, quote to cash records", permissionTests: ["tests/quote-to-cash.test.mjs"], uiProof: "Sales tab with quotes and orders", backupCoverage: "seed_rows in backup" },
  { moduleId: "accounting", label: "Accounting", owner: "Finance", launchState: "available", dataFootprint: "accounting:* seed databases, journal and bank feed tables", permissionTests: ["tests/accounting-core.test.mjs", "tests/collect11-accounting.test.mjs"], uiProof: "Accounting tab with reports", backupCoverage: "journal, bank feed, and seed_rows in backup" },
  { moduleId: "purchasing", label: "Purchasing", owner: "Operations lead", launchState: "available", dataFootprint: "purchasing:* seed databases", permissionTests: ["tests/workspace-tabs.test.mjs"], uiProof: "Purchasing tab", backupCoverage: "seed_rows in backup" },
  { moduleId: "reporting", label: "Reporting", owner: "Operations lead", launchState: "available", dataFootprint: "saved_searches, dashboard_layouts, constraint_stage_meanings", permissionTests: ["tests/reporting-dashboards.test.mjs", "tests/constraints.test.mjs"], uiProof: "Reporting tab and constraint finder", backupCoverage: "saved searches and layouts in backup" },
  { moduleId: "users", label: "Users / roles / audit", owner: "Admin", launchState: "available", dataFootprint: "users:* seed databases, business_roles, page_visibility, column_access, audit log", permissionTests: ["tests/auth-gaps.test.mjs", "tests/business-roles-handoff.test.mjs"], uiProof: "Settings and roles screens", backupCoverage: "roles, visibility, and audit tables in backup" },
  { moduleId: "channels", label: "Channels", owner: "Operations lead", launchState: "available", dataFootprint: "team channel tables", permissionTests: ["tests/team-channels.test.mjs"], uiProof: "Channels tab", backupCoverage: "team_channel tables in backup" },
  { moduleId: "hr", label: "HR basics", owner: "Admin", launchState: "available", dataFootprint: "hr:* seed databases", permissionTests: ["tests/workspace-tabs.test.mjs"], uiProof: "HR tab", backupCoverage: "seed_rows in backup" },
  { moduleId: "databases", label: "Databases / views", owner: "Operations lead", launchState: "available", dataFootprint: "seed_dbs, seed_rows, custom_cols, custom_values, views", permissionTests: ["tests/batch-d-templates.test.mjs"], uiProof: "Database tables, boards, calendars, maps", backupCoverage: "schema and row tables in backup" },
  { moduleId: "integrations", label: "Integrations", owner: "Admin", launchState: "preview", dataFootprint: "ai_* tables, MCP tokens, provider connections; credentials encrypted, never exported", permissionTests: ["tests/ai-section.test.mjs", "tests/mcp-tokens.test.mjs", "tests/a01-v01.test.mjs"], uiProof: "AI tab and MCP settings", backupCoverage: "AI skills, settings, and proposals in backup; keys never backed up" },
  { moduleId: "marketing", label: "Marketing", owner: "Marketing", launchState: "preview", dataFootprint: "marketing:* seed databases, social tables", permissionTests: ["tests/social-publishing.test.mjs"], uiProof: "Marketing tab", backupCoverage: "seed_rows and social tables in backup" },
  { moduleId: "website", label: "Website", owner: "Marketing", launchState: "available", dataFootprint: "website:* seed databases including website:post-types, website pages and proposals", permissionTests: ["tests/website-builder.test.mjs", "tests/website-page-scoping.test.mjs"], uiProof: "Website section with post types in its own sidebar", backupCoverage: "website seed_rows and proposals in backup" },
];

/** Configurations a business can actually install today. */
export const LOADABLE_CONFIGURATIONS = [
  { templateId: "service-business", industry: "Local service business", state: "loadable" as const },
  { templateId: "agency", industry: "Agency", state: "loadable" as const },
];

/** Industry names for future research only. These are not loadable
 *  configurations and must never be presented as available setups. */
export const FUTURE_INDUSTRY_RESEARCH = [
  "Restaurants", "Contractors", "Cleaning", "HVAC", "Plumbing", "Landscaping",
] as const;

export function capabilityFor(moduleId: string): CapabilityEntry | undefined {
  return CAPABILITY_CATALOG.find((c) => c.moduleId === moduleId);
}
