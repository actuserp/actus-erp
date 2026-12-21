// Permission matrix (A priority 03, Dec 20, 2026).
//
// Entity and location helpers existed, but no single matrix said
// what Admin, Manager, Staff, Viewer, and Contractor may do across
// list, detail, write, export, and background actions, so each route
// invented its own answer and some invented none. This module is
// that matrix plus the API route policy inventory: every route
// classifies to a surface, resource, and action, and a mutating
// session route must pass decidePermission for the server-resolved
// caller. Denied means no data and no write; the decision log entry
// is redacted (role, action, resource, outcome only: no names, no
// record IDs, no business legal names).

export const MATRIX_ROLES = ["Admin", "Owner", "Manager", "Staff", "Viewer", "Contractor"] as const;
export type MatrixRole = (typeof MATRIX_ROLES)[number];

export const MATRIX_ACTIONS = [
  "list",
  "detail",
  "create",
  "update",
  "delete",
  "export",
  "admin",
  "background",
] as const;
export type MatrixAction = (typeof MATRIX_ACTIONS)[number];

export const MATRIX_RESOURCES = [
  "records",
  "accounting",
  "reports",
  "search",
  "attachments",
  "widget-bridge",
  "ai",
  "mcp",
  "scheduled",
  "settings",
  "backup",
  "audit",
  "health",
  "website",
  "integrations",
] as const;
export type MatrixResource = (typeof MATRIX_RESOURCES)[number];

const READ_ACTIONS: MatrixAction[] = ["list", "detail"];
const WRITE_ACTIONS: MatrixAction[] = ["create", "update"];
const ADMIN_RESOURCES: MatrixResource[] = ["settings", "backup", "audit", "health"];
const MANAGER_WRITE_RESOURCES: MatrixResource[] = ["accounting"];

export type PermissionInput = {
  role: string;
  action: MatrixAction;
  resource: MatrixResource;
  /** Server-resolved business membership for the requested business. */
  entityAllowed: boolean;
  /** Location grant outcome; undefined means no location narrowing. */
  locationAllowed?: boolean;
  /** Per-column access outcome; undefined means no column narrowing. */
  columnAllowed?: boolean;
};

export type PermissionDecision = { allowed: boolean; reason: string };

function deny(reason: string): PermissionDecision {
  return { allowed: false, reason };
}
function allow(reason: string): PermissionDecision {
  return { allowed: true, reason };
}

/**
 * One matrix cell. Unknown and blank roles deny everything: a
 * profile with no recognized role is not a staff caller. Custom
 * roles (Finance, Estimator, and the like) read and write records
 * like Staff, and Finance also writes accounting; they never gain
 * admin, export, delete, or background rights by accident.
 */
export function decidePermission(input: PermissionInput): PermissionDecision {
  const role = String(input.role || "").trim();
  const { action, resource } = input;
  if (!input.entityAllowed) return deny("not assigned to that business");
  if (input.locationAllowed === false) return deny("not assigned to that location");
  if (input.columnAllowed === false) return deny("column not permitted for that role");
  if (!role) return deny("no role");
  if (action === "background" || resource === "scheduled") {
    return role === "System" ? allow("scheduled system work") : deny("background work is system only");
  }
  if (role === "Admin" || role === "Owner") return allow(role + " full access");
  if (ADMIN_RESOURCES.includes(resource)) return deny(resource + " is Admin only");
  if (action === "admin") return deny("admin action is Admin only");
  if (role === "Viewer" || role === "Contractor") {
    if (READ_ACTIONS.includes(action) && resource !== "ai" && resource !== "mcp") {
      return allow(role + " read only");
    }
    return deny(role + " is read only");
  }
  if (role === "Manager") {
    if (resource === "integrations" && action === "delete") return deny("integration removal is Admin only");
    return allow("Manager access");
  }
  // Staff and custom roles.
  if (READ_ACTIONS.includes(action)) return allow("staff read");
  if (action === "export") {
    return resource === "records" ? allow("staff record export") : deny("export needs Manager or Admin");
  }
  if (action === "delete") return deny("delete needs Manager or Admin");
  if (WRITE_ACTIONS.includes(action)) {
    if (MANAGER_WRITE_RESOURCES.includes(resource) && !(resource === "accounting" && role === "Finance")) {
      return deny(resource + " writes need Manager or Admin");
    }
    if (resource === "mcp") return deny("MCP writes need Manager or Admin");
    return allow("staff write");
  }
  return deny("not permitted");
}

/** Redacted decision log entry: safe to store and show an auditor. */
export function permissionDecisionLog(
  input: PermissionInput,
  decision: PermissionDecision,
  at: string
): Record<string, string | boolean> {
  return {
    at,
    role: String(input.role || "").trim() || "(none)",
    action: input.action,
    resource: input.resource,
    entityAllowed: input.entityAllowed,
    allowed: decision.allowed,
    reason: decision.reason,
  };
}

/* ---------------- API route policy inventory ---------------- */

export type ApiSurface =
  | "session"
  | "public-token"
  | "public-visitor"
  | "webhook"
  | "cron"
  | "auth"
  | "website-bearer"
  | "mcp-token";

export type ApiRoutePolicy = {
  route: string;
  surface: ApiSurface;
  resource: MatrixResource;
  /** Action for a mutating method on this route. */
  writeAction: MatrixAction;
  purpose: string;
};

// Routes whose credential is not the staff session. Mirrors
// src/middleware.ts isPublicApi; the matrix test fails when the two
// disagree on a mutating route, so a new public endpoint is a
// deliberate, reviewed addition in both places.
const PUBLIC_POLICIES: [RegExp, ApiSurface, MatrixResource, string][] = [
  [/^\/api\/auth(\/|$)/, "auth", "settings", "sign-in, setup, session, switch, logout"],
  [/^\/api\/mcp(\/|$)/, "mcp-token", "mcp", "MCP token tools; writes need a scoped token"],
  [/^\/api\/stripe\/webhook$/, "webhook", "accounting", "Stripe signature is the credential"],
  [/^\/api\/plaid\/webhook$/, "webhook", "integrations", "Plaid signature is the credential"],
  [/^\/api\/social\/tick$/, "cron", "scheduled", "CRON_SECRET validated in handler"],
  [/^\/api\/automations\/tick$/, "cron", "scheduled", "CRON_SECRET validated in handler"],
  [/^\/api\/esign\/(view|sign|decline)$/, "public-token", "records", "signing-link token is the credential"],
  [/^\/api\/invites\/(view|accept)$/, "public-token", "settings", "invite token is the credential"],
  [/^\/api\/website\/forms\/[^/]+\/submit$/, "public-visitor", "website", "public form submission"],
  [/^\/api\/website\/newsletter$/, "public-visitor", "website", "public newsletter signup"],
  [/^\/api\/waitlist$/, "public-visitor", "website", "public waitlist join; list is Admin in handler"],
  [/^\/api\/website\/portal$/, "public-token", "website", "client portal token"],
  [/^\/api\/website\/(redirects|preview|query|search)$/, "website-bearer", "website", "public read or handler-gated write"],
  [/^\/api\/uploads\/[^/]+$/, "public-visitor", "attachments", "public media read; writes stay session-gated"],
  [/^\/api\/docs$/, "public-visitor", "records", "allowlisted repo doc read"],
  [/^\/api\/demo$/, "public-visitor", "records", "demo catalogue read; load stays session-gated"],
  [/^\/api\/social\/auth(\/|$)/, "auth", "integrations", "OAuth start and callback with state cookie"],
  [/^\/api\/onboarding(\/|$)/, "auth", "settings", "first-run wizard, gated in handler"],
  [/^\/api\/drive\/share\/[^/]+$/, "public-token", "attachments", "expiring share-link token"],
  [/^\/api\/proposals\/[^/]+$/, "public-token", "records", "shared proposal link"],
];

const RESOURCE_BY_PREFIX: [string, MatrixResource][] = [
  ["/api/accounting", "accounting"],
  ["/api/bank-feed", "accounting"],
  ["/api/expenses", "accounting"],
  ["/api/payroll", "accounting"],
  ["/api/stripe", "accounting"],
  ["/api/backup", "backup"],
  ["/api/audit", "audit"],
  ["/api/health", "health"],
  ["/api/data-repair", "health"],
  ["/api/ai", "ai"],
  ["/api/mcp", "mcp"],
  ["/api/drive", "attachments"],
  ["/api/uploads", "attachments"],
  ["/api/website", "website"],
  ["/api/widgets", "widget-bridge"],
  ["/api/plaid", "integrations"],
  ["/api/simplefin", "integrations"],
  ["/api/social", "integrations"],
  ["/api/visibility", "settings"],
  ["/api/columns", "settings"],
  ["/api/databases", "settings"],
  ["/api/workspace-tabs", "settings"],
  ["/api/invites", "settings"],
  ["/api/saved-searches", "search"],
  ["/api/automations", "scheduled"],
];

/**
 * Classify one API route path (dynamic segments in brackets).
 * Every route gets a policy; an unrecognized session route defaults
 * to records writes, which the matrix still restricts by role, and
 * the inventory test requires the handler to carry an auth marker
 * or a named exception.
 */
export function classifyApiRoute(route: string): ApiRoutePolicy {
  const path = route.startsWith("/api") ? route : "/api" + route;
  for (const [pattern, surface, resource, purpose] of PUBLIC_POLICIES) {
    if (pattern.test(path)) return { route: path, surface, resource, writeAction: "update", purpose };
  }
  const resource = RESOURCE_BY_PREFIX.find(([p]) => path === p || path.startsWith(p + "/"))?.[1] ?? "records";
  const writeAction: MatrixAction = /\/(delete|disconnect|rollback)$/.test(path) ? "delete" : "update";
  return {
    route: path,
    surface: "session",
    resource,
    writeAction,
    purpose: "signed-in staff session, business membership, and matrix role",
  };
}

/** Roles allowed one matrix cell, for reports and route tests. */
export function rolesAllowed(action: MatrixAction, resource: MatrixResource): string[] {
  return MATRIX_ROLES.filter(
    (role) => decidePermission({ role, action, resource, entityAllowed: true }).allowed
  );
}
