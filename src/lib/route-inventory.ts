// Route inventory (review N1, Dec 16, 2026).
//
// Every page route declares its surface here. A staff route must
// render inside the exact ERP shell (StandaloneShell or the ERP
// itself) so the business switcher, custom tabs, and mobile
// navigation survive a hard reload. A public or embedded route
// documents why it carries no ERP controls: the rendered site,
// staging pages, signatures, portals, and embedded widget content
// stay free of them. The route inventory test walks src/app and
// fails when a new page is not classified here.

export type RouteSurface = "staff" | "public" | "embedded" | "redirect";

export type RouteInventoryEntry = {
  /** Route path as Next serves it, dynamic segments in brackets. */
  route: string;
  surface: RouteSurface;
  /** Why this surface: required for public and embedded routes. */
  purpose: string;
};

export const ROUTE_INVENTORY: RouteInventoryEntry[] = [
  { route: "/", surface: "public", purpose: "Public waitlist landing page." },
  { route: "/erp", surface: "staff", purpose: "The ERP itself; renders the exact shell." },
  { route: "/crm", surface: "redirect", purpose: "Legacy address; redirects to /erp." },
  { route: "/ai", surface: "staff", purpose: "AI tools inside the ERP shell." },
  { route: "/audit", surface: "staff", purpose: "Audit log inside the ERP shell." },
  { route: "/backup", surface: "staff", purpose: "Backups inside the ERP shell." },
  { route: "/constraints", surface: "staff", purpose: "Constraint Finder inside the ERP shell." },
  { route: "/drive", surface: "staff", purpose: "Actus Drive file manager inside the ERP shell." },
  { route: "/health", surface: "staff", purpose: "System health inside the ERP shell." },
  { route: "/onboarding", surface: "staff", purpose: "Company setup inside the ERP shell." },
  { route: "/settings/visibility", surface: "staff", purpose: "Visibility settings inside the ERP shell." },
  { route: "/templates", surface: "staff", purpose: "Templates inside the ERP shell." },
  { route: "/usage", surface: "staff", purpose: "Usage inside the ERP shell." },
  { route: "/hosted-lab", surface: "staff", purpose: "Hosted lab synthetic pilot evidence inside the ERP shell." },
  { route: "/waitlist", surface: "staff", purpose: "Waitlist admin inside the ERP shell." },
  { route: "/widgets", surface: "staff", purpose: "Widget Library, its own section inside the ERP shell (not Databases / views); ?embed= renders one widget frame only." },
  { route: "/website-admin", surface: "staff", purpose: "Website admin inside the ERP shell (N1)." },
  { route: "/website-preview", surface: "staff", purpose: "Bare website diagnostics inside the ERP shell (N1)." },
  {
    route: "/website-preview/[site]/[[...slug]]",
    surface: "public",
    purpose: "Rendered staging site; owner preview and public delivery carry no ERP controls.",
  },
  { route: "/invite/[token]", surface: "public", purpose: "Invite acceptance for a signed-out invitee." },
  { route: "/portal", surface: "public", purpose: "Client portal; no ERP controls." },
  { route: "/proposals/[id]", surface: "public", purpose: "Shared proposal for a client; no ERP controls." },
  { route: "/sign/[token]", surface: "public", purpose: "E-signature page for an external signer." },
  { route: "/site", surface: "public", purpose: "Rendered public website home." },
  { route: "/site/[postType]", surface: "public", purpose: "Rendered public website archive." },
  { route: "/site/[postType]/[slug]", surface: "public", purpose: "Rendered public website single." },
  { route: "/site/author/[name]", surface: "public", purpose: "Rendered public website author archive." },
  { route: "/site/blog/[slug]", surface: "public", purpose: "Rendered public website article." },
  { route: "/site/case-studies", surface: "public", purpose: "Rendered public website case studies." },
  { route: "/site/category/[slug]", surface: "public", purpose: "Rendered public website category archive." },
  { route: "/site/contact", surface: "public", purpose: "Rendered public website contact page." },
  { route: "/site/events", surface: "public", purpose: "Rendered public website events." },
  { route: "/site/jobs", surface: "public", purpose: "Rendered public website jobs." },
  { route: "/site/locations", surface: "public", purpose: "Rendered public website locations." },
  { route: "/site/portfolio", surface: "public", purpose: "Rendered public website portfolio." },
  { route: "/site/products", surface: "public", purpose: "Rendered public website products." },
  { route: "/site/search", surface: "public", purpose: "Rendered public website search." },
  { route: "/site/tag/[slug]", surface: "public", purpose: "Rendered public website tag archive." },
];

export function routeInventoryEntry(route: string): RouteInventoryEntry | undefined {
  return ROUTE_INVENTORY.find((e) => e.route === route);
}

/* ---------------- P01 classification ----------------
 * Every entry also carries audience, owning module, supported
 * business scope, required permission, active section, shell type
 * and exception reason, derived from the surface so a new route
 * cannot be added half-classified. CI (the inventory test) flags
 * any page route missing from ROUTE_INVENTORY. */

export type RouteClassification = RouteInventoryEntry & {
  audience: "employee" | "visitor" | "client" | "system";
  module: string;
  businessScope: "active-business" | "all-businesses" | "site-business" | "none";
  permission: string;
  activeSection: string;
  shell: "erp" | "public" | "embedded" | "redirect";
  exceptionReason: string;
};

const MODULE_BY_PREFIX: [string, string, string][] = [
  // [route prefix, module, required permission]
  ["/erp", "erp", "signed-in employee"],
  ["/ai", "ai", "signed-in employee with AI access"],
  ["/audit", "audit", "Admin"],
  ["/backup", "backup", "Admin"],
  ["/constraints", "constraints", "signed-in employee"],
  ["/health", "health", "Admin"],
  ["/onboarding", "onboarding", "signed-in employee"],
  ["/settings", "settings", "Admin"],
  ["/templates", "templates", "signed-in employee"],
  ["/usage", "usage", "Admin"],
  ["/hosted-lab", "hosted-lab", "Admin"],
  ["/waitlist", "waitlist", "Admin"],
  ["/widgets", "widgets", "signed-in employee"],
  ["/website-admin", "website", "website editor"],
  ["/website-preview", "website", "website editor"],
];

export function classifyRoute(entry: RouteInventoryEntry): RouteClassification {
  const staff = entry.surface === "staff";
  const match = MODULE_BY_PREFIX.find(([p]) => entry.route === p || entry.route.startsWith(p + "/"));
  const module = staff ? match?.[1] ?? "erp" : entry.route.startsWith("/site") || entry.route.startsWith("/website-preview/") ? "website" : entry.route.startsWith("/portal") || entry.route.startsWith("/proposals") || entry.route.startsWith("/sign") ? "portal" : "public";
  return {
    ...entry,
    audience: staff ? "employee" : module === "portal" ? "client" : "visitor",
    module,
    businessScope: staff ? "active-business" : module === "website" || module === "portal" ? "site-business" : "none",
    permission: staff ? match?.[2] ?? "signed-in employee" : "none (public)",
    activeSection: staff ? module : "",
    shell: staff ? "erp" : entry.surface === "redirect" ? "redirect" : entry.surface === "embedded" ? "embedded" : "public",
    exceptionReason: staff ? "" : entry.purpose,
  };
}

export const CLASSIFIED_ROUTES: RouteClassification[] = ROUTE_INVENTORY.map(classifyRoute);

/** Page routes found in the checkout that nobody classified yet. */
export function unclassifiedRoutes(foundRoutes: string[]): string[] {
  const known = new Set(ROUTE_INVENTORY.map((e) => e.route));
  return foundRoutes.filter((r) => !known.has(r)).sort();
}

/** Route-by-role report: what each role may open, shell included. */
export function routeByRoleReport(roles: { role: string; permissions: string[] }[]): {
  role: string;
  routes: { route: string; shell: string; activeSection: string }[];
}[] {
  return roles.map(({ role, permissions }) => ({
    role,
    routes: CLASSIFIED_ROUTES.filter(
      (r) => r.shell !== "erp" || permissions.includes(r.permission) || permissions.includes("*")
    ).map((r) => ({ route: r.route, shell: r.shell, activeSection: r.activeSection })),
  }));
}

/* ---------------- Shell route matrix (A04) ----------------
 * The browser matrix is generated from the inventory, not written
 * by hand: every staff route, at four widths, through loading,
 * error, deep link, reload, entity switch, and Back, compared
 * against /erp in the same state. The checks name the exact shell
 * pieces that must survive; a screenshot run records pass/fail per
 * cell. String checks alone miss visual drift, so the matrix is
 * the checklist a human reviews changed screenshots against. */

export const SHELL_VIEWPORTS = [390, 768, 1024, 1440] as const;
export const SHELL_STATES = [
  "loading",
  "error",
  "deep-link",
  "reload",
  "entity-switch",
  "back",
  "role-change",
] as const;
export const SHELL_CHECKS = [
  "entity-rail",
  "module-sidebar",
  "subsidebar",
  "one-search",
  "back-button",
  "collapse-state",
  "keyboard-navigation",
  "no-crm-your-3",
  "no-clipped-controls",
  "no-overlapping-sticky-headers",
] as const;

/** StandaloneShell active key per staff route; /erp is the shell itself. */
export const SHELL_KEY_BY_ROUTE: Record<string, string> = {
  "/erp": "erp",
  "/ai": "ai",
  "/audit": "audit",
  "/backup": "backup",
  "/constraints": "constraints",
  "/drive": "drive",
  "/health": "health",
  "/onboarding": "onboarding",
  "/settings/visibility": "visibility",
  "/templates": "templates",
  "/usage": "usage",
  "/hosted-lab": "hosted-lab",
  "/waitlist": "waitlist",
  "/widgets": "widgets",
  "/website-admin": "website-admin",
  "/website-preview": "website-preview",
};

export type ShellMatrixCell = {
  route: string;
  shellKey: string;
  activeSection: string;
  viewport: number;
  state: string;
  checks: readonly string[];
};

export function shellRouteMatrix(): ShellMatrixCell[] {
  const cells: ShellMatrixCell[] = [];
  for (const entry of CLASSIFIED_ROUTES) {
    if (entry.surface !== "staff") continue;
    const shellKey = SHELL_KEY_BY_ROUTE[entry.route];
    if (!shellKey) continue;
    for (const viewport of SHELL_VIEWPORTS) {
      for (const state of SHELL_STATES) {
        cells.push({
          route: entry.route,
          shellKey,
          activeSection: entry.activeSection,
          viewport,
          state,
          checks: SHELL_CHECKS,
        });
      }
    }
  }
  return cells;
}

/**
 * Source-level matrix problems: a staff route with no shell key, a
 * staff page that does not render StandaloneShell with its key, a
 * public or embedded page that renders ERP shell pieces, or CRM
 * "Your 3" copy anywhere in a page source. The test feeds every
 * page.tsx in the checkout through here.
 */
export function shellMatrixProblems(
  pages: { route: string; source: string }[]
): string[] {
  const problems: string[] = [];
  for (const entry of CLASSIFIED_ROUTES) {
    if (entry.surface === "staff" && !SHELL_KEY_BY_ROUTE[entry.route]) {
      problems.push(`${entry.route}: staff route has no shell key`);
    }
  }
  for (const page of pages) {
    const entry = routeInventoryEntry(page.route);
    if (!entry) {
      problems.push(`${page.route}: page route is not classified`);
      continue;
    }
    if (/Your 3/.test(page.source)) problems.push(`${page.route}: CRM "Your 3" copy present`);
    if (entry.surface === "staff" && entry.route !== "/erp") {
      const key = SHELL_KEY_BY_ROUTE[entry.route];
      if (!page.source.includes('from "@/components/StandaloneShell"')) {
        problems.push(`${page.route}: staff page does not render StandaloneShell`);
      } else if (key && !page.source.includes(`<StandaloneShell active="${key}">`)) {
        problems.push(`${page.route}: StandaloneShell active key is not "${key}"`);
      }
    }
    if (entry.surface === "public" || entry.surface === "embedded") {
      if (page.source.includes("StandaloneShell") || page.source.includes("ErpShell")) {
        problems.push(`${page.route}: ${entry.surface} page renders ERP shell pieces`);
      }
    }
  }
  return problems;
}
