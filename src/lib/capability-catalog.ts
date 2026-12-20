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
  route: string;
};

export const CAPABILITY_CATALOG: CapabilityEntry[] = [
  { moduleId: "crm", route: "/erp?tab=crm", label: "CRM", owner: "Operations lead", launchState: "available", dataFootprint: "crm_records (deals, contacts, companies) plus crm:* seed databases", permissionTests: ["tests/auth-gaps.test.mjs", "tests/security-highs-min-b.test.mjs"], uiProof: "CRM tab in the ERP shell", backupCoverage: "crm_records and seed_rows in backup" },
  { moduleId: "projects", route: "/erp?tab=projects", label: "Projects / jobs", owner: "Operations lead", launchState: "available", dataFootprint: "projects:* seed databases including projects:projects and projects:tasks", permissionTests: ["tests/workspace-tabs.test.mjs"], uiProof: "Projects tab with jobs and tasks boards", backupCoverage: "seed_rows and custom values in backup" },
  { moduleId: "workflows", route: "/erp?tab=workflows", label: "Processes", owner: "Operations lead", launchState: "available", dataFootprint: "process_maps, process_versions, process_runs, process_step_events, event_outbox", permissionTests: ["tests/r03-r05-work-queue-outbox.test.mjs", "tests/business-roles-handoff.test.mjs"], uiProof: "One process tree and My Day in the ERP shell", backupCoverage: "process_* and event_* tables in backup" },
  { moduleId: "sales", route: "/erp?tab=sales", label: "Sales / orders", owner: "Finance", launchState: "available", dataFootprint: "sales:* seed databases, quote to cash records", permissionTests: ["tests/quote-to-cash.test.mjs"], uiProof: "Sales tab with quotes and orders", backupCoverage: "seed_rows in backup" },
  { moduleId: "accounting", route: "/erp?tab=accounting", label: "Accounting", owner: "Finance", launchState: "available", dataFootprint: "accounting:* seed databases, journal and bank feed tables", permissionTests: ["tests/accounting-core.test.mjs", "tests/collect11-accounting.test.mjs"], uiProof: "Accounting tab with reports", backupCoverage: "journal, bank feed, and seed_rows in backup" },
  { moduleId: "purchasing", route: "/erp?tab=purchasing", label: "Purchasing", owner: "Operations lead", launchState: "available", dataFootprint: "purchasing:* seed databases", permissionTests: ["tests/workspace-tabs.test.mjs", "tests/a18-32-guards.test.mjs"], uiProof: "Purchasing tab", backupCoverage: "seed_rows in backup" },
  { moduleId: "reporting", route: "/erp?tab=reporting", label: "Reporting", owner: "Operations lead", launchState: "available", dataFootprint: "saved_searches, dashboard_layouts, constraint_stage_meanings", permissionTests: ["tests/reporting-dashboards.test.mjs", "tests/constraints.test.mjs"], uiProof: "Reporting tab and constraint finder", backupCoverage: "saved searches and layouts in backup" },
  { moduleId: "users", route: "/erp?tab=settings", label: "Users / roles / audit", owner: "Admin", launchState: "available", dataFootprint: "users:* seed databases, business_roles, page_visibility, column_access, audit log", permissionTests: ["tests/auth-gaps.test.mjs", "tests/business-roles-handoff.test.mjs"], uiProof: "Settings and roles screens", backupCoverage: "roles, visibility, and audit tables in backup" },
  { moduleId: "channels", route: "/erp?tab=channels", label: "Channels", owner: "Operations lead", launchState: "available", dataFootprint: "team channel tables", permissionTests: ["tests/team-channels.test.mjs"], uiProof: "Channels tab", backupCoverage: "team_channel tables in backup" },
  { moduleId: "hr", route: "/erp?tab=hr", label: "HR basics", owner: "Admin", launchState: "available", dataFootprint: "hr:* seed databases", permissionTests: ["tests/workspace-tabs.test.mjs"], uiProof: "HR tab", backupCoverage: "seed_rows in backup" },
  { moduleId: "databases", route: "/erp?tab=databases", label: "Databases / views", owner: "Operations lead", launchState: "available", dataFootprint: "seed_dbs, seed_rows, custom_cols, custom_values, views", permissionTests: ["tests/batch-d-templates.test.mjs"], uiProof: "Database tables, boards, calendars, maps", backupCoverage: "schema and row tables in backup" },
  { moduleId: "integrations", route: "/erp?tab=ai", label: "Integrations", owner: "Admin", launchState: "preview", dataFootprint: "ai_* tables, MCP tokens, provider connections; credentials encrypted, never exported", permissionTests: ["tests/ai-section.test.mjs", "tests/mcp-tokens.test.mjs", "tests/a01-v01.test.mjs"], uiProof: "AI tab and MCP settings", backupCoverage: "AI skills, settings, and proposals in backup; keys never backed up" },
  { moduleId: "marketing", route: "/erp?tab=marketing", label: "Marketing", owner: "Marketing", launchState: "preview", dataFootprint: "marketing:* seed databases, social tables", permissionTests: ["tests/social-publishing.test.mjs"], uiProof: "Marketing tab", backupCoverage: "seed_rows and social tables in backup" },
  { moduleId: "website", route: "/erp?tab=website", label: "Website", owner: "Marketing", launchState: "available", dataFootprint: "website:* seed databases including website:post-types, website pages and proposals", permissionTests: ["tests/website-builder.test.mjs", "tests/website-page-scoping.test.mjs"], uiProof: "Website section with post types in its own sidebar", backupCoverage: "website seed_rows and proposals in backup" },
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

// A-plan 31 guards (Dec 20, 2026): a catalog entry counts only with
// linked proof, and vertical packs are configuration only.

/** Proof status for one catalog entry. Available requires a route,
 * permission tests, UI proof, and backup coverage; anything missing
 * reads as preview or planned, never as delivered. */
export function capabilityProofStatus(entry: CapabilityEntry & { route?: string }) {
  const missing: string[] = [];
  if (!entry.route?.trim()) missing.push("route");
  if (!entry.owner?.trim()) missing.push("owner");
  if (!entry.permissionTests?.length) missing.push("permission tests");
  if (!entry.uiProof?.trim()) missing.push("ui proof");
  if (!entry.backupCoverage?.trim()) missing.push("backup coverage");
  if (!entry.dataFootprint?.trim()) missing.push("data footprint");
  const proven = missing.length === 0;
  return {
    moduleId: entry.moduleId,
    declared: entry.launchState,
    proven,
    missing,
    countsAsDelivered: proven && entry.launchState === "available",
    label: proven ? entry.launchState : "preview",
  };
}

/** Count only modules with linked proof. The catalog total is a
 * configuration map, not a delivered-module count. */
export function catalogProofSummary(
  catalog: (CapabilityEntry & { route?: string })[] = CAPABILITY_CATALOG
) {
  const statuses = catalog.map(capabilityProofStatus);
  return {
    catalogEntries: catalog.length,
    provenAvailable: statuses.filter((s) => s.countsAsDelivered).length,
    preview: statuses.filter((s) => s.label === "preview").length,
    unproven: statuses.filter((s) => !s.proven).map((s) => s.moduleId),
    statuses,
  };
}

/** A vertical pack installs configuration only: zero customer rows,
 * zero credentials, and no ids from another business. */
export function verticalPackCheck(pack: {
  templateId: string;
  configKeys: string[];
  customerRows?: unknown[];
  credentials?: Record<string, string>;
  foreignIds?: string[];
}) {
  const errors: string[] = [];
  if (!pack.templateId.trim()) errors.push("pack needs a template id");
  if ((pack.customerRows ?? []).length > 0) errors.push("pack contains customer rows");
  if (Object.keys(pack.credentials ?? {}).length > 0) errors.push("pack contains credentials");
  if ((pack.foreignIds ?? []).length > 0) errors.push("pack contains ids from another business");
  if (pack.configKeys.some((k) => /secret|token|password|api[-_]?key/i.test(k))) {
    errors.push("pack config carries a secret-shaped key");
  }
  return { ok: errors.length === 0, errors, configurationOnly: errors.length === 0 };
}
