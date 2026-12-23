// Navigation cleanup rules (collect items 1 to 7, Dec 16, 2026).
// Pure helpers shared by the ERP client (crm-app.js) and the tests,
// so the sidebar rules are stated once and can be checked without a
// browser. Nothing here deletes data: hidden tabs keep their records
// and stay reachable by deep link, search, and All databases.

// Item 3 audit of the Website sidebar. Kept tabs all do real work:
// Website editor, Website dashboard, Pages, Posts, Media, Categories,
// Tags, Custom Post Types, Fields, Templates, SEO (the computed SEO
// screen over website:seo-settings and website:post-seo), Menus,
// Redirects, MCP tokens, and AI change log. The tabs below were
// generic seed tables with no function of their own, or duplicates
// of a kept screen, so they leave the sidebar. Their databases and
// rows are preserved untouched.
export const HIDDEN_WEBSITE_TABS = [
  // Duplicate of the SEO screen: per-page titles and keyphrases live
  // in website:post-seo and are edited on the SEO tab.
  { module: "website", key: "seo", label: "SEO records", dbKey: "website:seo" },
  // Empty keyword ranking table with no data source or action.
  { module: "website", key: "seo-tools", label: "SEO tools", dbKey: "marketing:seo-tools" },
  // Generic appointment list; real bookings are website:bookings,
  // reached through the website forms and booking flow.
  { module: "website", key: "appointment-booking", label: "Appointment booking", dbKey: "marketing:appointment-booking" },
  // Generic thread list; no forum exists behind it.
  { module: "website", key: "community-forum", label: "Community forum", dbKey: "marketing:community-forum" },
  // Generic branding list; branding is set on the site itself.
  { module: "website", key: "white-labeling", label: "White labeling", dbKey: "marketing:white-labeling" },
  // Generic draft list; AI drafting lives in the editor and AI chat.
  { module: "website", key: "ai-content-generation", label: "AI content generation", dbKey: "marketing:ai-content-generation" },
];

export function isHiddenWebsiteTab(moduleId, key) {
  return HIDDEN_WEBSITE_TABS.some((t) => t.module === moduleId && t.key === key);
}

// Item 2: a custom post type can show in the Website sidebar.
// The choice is settings.showInSidebar on the website:post-types
// row. An explicit true or false always wins, so a Doctor repair or
// a reseed that inserts missing rows can never overwrite the choice
// (repair is insert-only for post types, and the post-types API
// merges settings instead of replacing them). With no explicit
// choice, content types that have no sidebar tab of their own yet
// (Features, Industries, Use cases, Docs) show by default, and
// types that already have a tab (Pages, Blog posts) or whose records
// live in another section (Jobs in HR, Testimonials in CRM) do not,
// so the sidebar never gains a duplicate door by default.
const CPT_SIDEBAR_DEFAULT_ON = {
  "wc-pt-features": true,
  "wc-pt-industries": true,
  "wc-pt-use-cases": true,
  "wc-pt-docs": true,
};
const CPT_SIDEBAR_DEFAULT_ON_LABELS = {
  features: true,
  industries: true,
  "use cases": true,
  docs: true,
};

export function parseCptSettings(raw) {
  if (raw && typeof raw === "object") return raw;
  try {
    const parsed = JSON.parse(String(raw || "{}"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function cptShowInSidebar(postType) {
  if (!postType) return false;
  const settings = parseCptSettings(postType.settings);
  if (typeof settings.showInSidebar === "boolean") return settings.showInSidebar;
  if (CPT_SIDEBAR_DEFAULT_ON[postType.id]) return true;
  return Boolean(CPT_SIDEBAR_DEFAULT_ON_LABELS[String(postType.label || "").trim().toLowerCase()]);
}

// The sidebar route for one post type records list, for example
// #/website/cpt-wc-pt-features.
export function cptSubKey(postTypeId) {
  return "cpt-" + postTypeId;
}
export function cptIdFromSubKey(sub) {
  return typeof sub === "string" && sub.startsWith("cpt-") ? sub.slice(4) : null;
}

// Which records belong to a post type whose source is website:pages:
// the slug prefix from the slug pattern (/features/:slug lists
// features/...). Pages (/:slug) lists top-level slugs with no slash.
// A post type over any other database lists that database as-is.
export function cptSlugPrefix(slugPattern) {
  const parts = String(slugPattern || "").split("/").filter(Boolean);
  const before = [];
  for (const part of parts) {
    if (part === ":slug") break;
    before.push(part);
  }
  return before.join("/");
}
export function cptPageMatches(slugPattern, slug) {
  const clean = String(slug || "").replace(/^\/+|\/+$/g, "");
  const prefix = cptSlugPrefix(slugPattern);
  if (!prefix) return clean !== "" && !clean.includes("/");
  return clean.startsWith(prefix + "/");
}

// Items 5 and 6: Website belongs to its own main section only.
// A personal pin, a favorite, or a custom tab that points at the
// Website module must not render as a sub-tab under Projects,
// Channels, Databases / views, or any other section. The pin and
// the tab are preserved; they simply render only in the Website
// section (pins) or not at all outside it (custom tabs).
export function isWebsiteTarget(target) {
  const t = String(target || "");
  return t === "website" || t.startsWith("website:");
}
export function isWebsiteHref(href) {
  const h = String(href || "");
  return h === "/erp#/website" || h.startsWith("/erp#/website/") || h === "#/website" || h.startsWith("#/website/");
}
export function pinBelongsToWebsite(pin, customTabById) {
  if (!pin) return false;
  if (pin.key === "module:website" || isWebsiteTarget(pin.key) || isWebsiteHref(pin.href)) return true;
  if (typeof pin.key === "string" && pin.key.startsWith("custom:") && typeof customTabById === "function") {
    const tab = customTabById(pin.key.slice(7));
    if (tab && isWebsiteTarget(tab.target)) return true;
  }
  return false;
}
export function pinVisibleInGroup(pin, group, customTabById) {
  if (!pinBelongsToWebsite(pin, customTabById)) return true;
  return group === "website";
}
// A custom tab that points into Website renders only when it sits
// under the Website section itself. A custom page that merely
// happens to be named Website but holds its own records (target
// custom:...) is the user's own tab and is left alone.
export function customTabVisibleInSidebar(tab) {
  if (!tab) return false;
  if (!isWebsiteTarget(tab.target)) return true;
  return (tab.parentKey || "") === "website";
}

// Items 4 and 4b: the Widget Library is its own section in the ERP
// shell. It is not part of Databases / views and never lands on
// All databases.
export const WIDGET_LIBRARY_CONTEXT = { label: "Widget Library", section: "widgets" };
export const WIDGET_LIBRARY_SECTIONS = [
  { id: "widget-browse", view: "browse", label: "Browse widgets", icon: "grid" },
  { id: "widget-my", view: "my", label: "My widgets", icon: "checksq" },
  { id: "widget-create", view: "create", label: "Create with AI", icon: "sparkles" },
  { id: "widget-private", view: "private", label: "Private widgets", icon: "lock" },
  { id: "widget-shared", view: "shared", label: "Shared library", icon: "folder" },
];
// Each Widget Library sub-tab is its own page (Dec 23, 2026):
// the view query names the page, never an in-page anchor jump.
export function widgetLibraryView(search) {
  const view = new URLSearchParams(String(search || "")).get("view");
  return WIDGET_LIBRARY_SECTIONS.some((sec) => sec.view === view) ? view : "browse";
}
