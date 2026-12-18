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
