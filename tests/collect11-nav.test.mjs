// Collect items 1 to 7 (Dec 16, 2026): sticky table bleed, custom
// post types in the Website sidebar, the Website tab audit, the
// Widget Library as its own section, Website only under Website,
// and one clearly scoped table filter next to global search.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const app = read("src/app/erp/crm-app.js");
const css = read("src/app/erp/crm.css");
const widgetPage = read("src/app/widgets/page.tsx");
const subpages = JSON.parse(read("seed-data/subpages.json"));
const seed = JSON.parse(read("seed-data/seed.json"));
const nav = await import("../src/lib/nav-rules.js");

test("item 1 and 7: sticky toolbar and headers are opaque with no bleed band", () => {
  // Toolbar: solid background, padding inside the sticky box, and
  // an upward cover over the page top padding band.
  assert.match(css, /\.viewbar-sticky \{[^}]*position: sticky; top: 0; z-index: 20; background: var\(--bg\);/s);
  assert.match(css, /\.viewbar-sticky \{[^}]*box-shadow: 0 -48px 0 0 var\(--bg\)/s);
  assert.match(css, /\.viewbar-sticky \.viewbar \{ margin-top: 0; \}/);
  // Table headers stick directly under the measured toolbar height.
  assert.match(css, /table\.db th \{[^}]*position: sticky; top: var\(--sticky-toolbar-h, 0px\); z-index: 10;/s);
  assert.match(css, /\.report-table thead th \{[^}]*position: sticky; top: var\(--sticky-toolbar-h, 0px\)/s);
  assert.match(app, /syncStickyToolbarHeight/);
  assert.match(app, /--sticky-toolbar-h/);
  // CRM tables use the same sticky wrapper as seed tables.
  assert.match(app, /'<div class="viewbar-sticky">' \+ viewBar\(d\) \+ toolbar\(d, rows\.length\)/);
  // Live e2e424b Projects: overflow-x:auto on .table-wrap made it a
  // scroll container and the sticky header rendered below the first
  // data row. The wrap must not scroll; wide tables scroll with the
  // page, keeping order toolbar, header, rows, first row visible.
  assert.match(css, /\.table-wrap \{[^}]*overflow: visible;/s);
  assert.ok(!/\.table-wrap \{[^}]*overflow-x: auto/s.test(css));
  assert.match(css, /\.page \{ flex: 1; overflow: auto;/);
  assert.match(css, /\.role-matrix-wrap \{ overflow: visible; \}/);
  assert.match(css, /\.wb-table thead th \{ position: sticky; top: var\(--sticky-toolbar-h, 0px\); z-index: 10; background:/);
  assert.match(css, /\.modal-card \.report-table thead th,[^}]*position: static;/s);
  assert.match(css, /th\.col-frozen \{ position: sticky; left: 0; top: var\(--sticky-toolbar-h, 0px\);/);
});

test("item 7: global search stays, table search is a scoped filter", () => {
  assert.match(app, /placeholder="Search records and tabs/);
  assert.equal((app.match(/placeholder="Filter this table/g) || []).length, 2);
  assert.equal((app.match(/aria-label="Filter this table"/g) || []).length, 2);
  assert.ok(!app.includes('placeholder="Search records\u2026"'));
  assert.ok(!app.includes('aria-label="Search records"'));
});

test("item 2: CPT sidebar toggle defaults, explicit choice wins, records match", () => {
  // Defaults: content types with no tab of their own show.
  for (const id of ["wc-pt-features", "wc-pt-industries", "wc-pt-use-cases", "wc-pt-docs"]) {
    assert.equal(nav.cptShowInSidebar({ id, label: id, settings: {} }), true, id);
  }
  for (const id of ["wc-pt-pages", "wc-pt-blog", "wc-pt-jobs", "wc-pt-testimonials"]) {
    assert.equal(nav.cptShowInSidebar({ id, label: id, settings: {} }), false, id);
  }
  // Explicit choice persists over the default in both directions.
  assert.equal(nav.cptShowInSidebar({ id: "wc-pt-features", label: "Features", settings: { showInSidebar: false } }), false);
  assert.equal(nav.cptShowInSidebar({ id: "wc-pt-pages", label: "Pages", settings: '{"showInSidebar":true}' }), true);
  // Seed rows carry the explicit default for fresh installs.
  const rows = Object.fromEntries(seed["website:post-types"].rows.map((r) => [r[0], r]));
  assert.equal(JSON.parse(rows["wc-pt-features"][7]).showInSidebar, true);
  assert.equal(JSON.parse(rows["wc-pt-industries"][7]).showInSidebar, true);
  assert.equal(JSON.parse(rows["wc-pt-use-cases"][7]).showInSidebar, true);
  assert.equal(JSON.parse(rows["wc-pt-pages"][7]).showInSidebar, false);
  // Records list matching by slug prefix.
  assert.equal(nav.cptPageMatches("/features/:slug", "features/process-mapping"), true);
  assert.equal(nav.cptPageMatches("/features/:slug", "industries/plumbers"), false);
  assert.equal(nav.cptPageMatches("/:slug", "about"), true);
  assert.equal(nav.cptPageMatches("/:slug", "features/process-mapping"), false);
  // Toggle UI, sidebar section, and route are wired.
  assert.match(app, /data-cpt-sidebar-toggle/);
  assert.match(app, /Show in the Website sidebar/);
  assert.match(app, /\{ title: "Content types", items: cptSidebarItems\(\) \}/);
  assert.match(app, /renderCptRecords/);
  assert.match(app, /saveSeedCell\("website:post-types"/);
});

test("item 2: repair and settings saves never overwrite the sidebar choice", () => {
  const repair = read("src/lib/data-repair.ts");
  // Insert-only for post types, with the default on first insert.
  assert.match(repair, /insertRow\("website:post-types", def\.id/);
  assert.match(repair, /showInSidebar: def\.showInSidebar/);
  assert.match(repair, /if \(!table \|\| table\.rows\.has\(id\) \|\| wasDeleted\(dbKey, id\)\) return;/);
  // The one settings rewrite in repair spreads existing settings.
  assert.match(repair, /\{ \.\.\.settings, archiveSlug: "\/directory", archive: true \}/);
  // The post-types API merges settings instead of replacing them.
  const route = read("src/app/api/website/post-types/route.ts");
  assert.match(route, /\{ \.\.\.current, \.\.\.body\.settings \}/);
});

test("item 3: useless Website tabs hidden, real tabs kept, data preserved", () => {
  const labels = subpages.website.map((s) => s.label);
  for (const kept of ["Website editor", "Website dashboard", "Pages", "Posts", "Media",
    "Categories", "Tags", "Custom Post Types", "Fields", "Templates", "SEO",
    "Menus", "Redirects", "MCP tokens", "AI change log"]) {
    assert.ok(labels.includes(kept), kept);
  }
  for (const gone of ["SEO records", "SEO tools", "Appointment booking",
    "Community forum", "White labeling", "AI content generation"]) {
    assert.ok(!labels.includes(gone), gone);
  }
  // Exactly one SEO tab remains: the real SEO screen.
  assert.equal(labels.filter((l) => l.startsWith("SEO")).length, 1);
  // Records are preserved: the databases still exist in the seed.
  for (const dbKey of ["website:seo", "marketing:seo-tools", "marketing:appointment-booking",
    "marketing:community-forum", "marketing:white-labeling", "marketing:ai-content-generation"]) {
    assert.ok(seed[dbKey], dbKey);
  }
  // A private overlay listing them again still cannot resurface them.
  assert.match(app, /isHiddenWebsiteTab\(moduleId, s\.key\)/);
  assert.equal(nav.isHiddenWebsiteTab("website", "seo-tools"), true);
  assert.equal(nav.isHiddenWebsiteTab("website", "wd-seo"), false);
});

test("items 4 and 4b: Widget Library is its own section, never Databases", () => {
  assert.deepEqual(nav.WIDGET_LIBRARY_CONTEXT, { label: "Widget Library", section: "widgets" });
  assert.ok(!JSON.stringify(nav.WIDGET_LIBRARY_CONTEXT).includes("databases"));
  assert.ok(!JSON.stringify(nav.WIDGET_LIBRARY_CONTEXT).includes("all-databases"));
  assert.match(app, /widgets: WIDGET_LIBRARY_CONTEXT/);
  assert.match(app, /if \(EXTERNAL_PAGE === "widgets"\) return "widgets";/);
  assert.match(app, /data-widget-anchor/);
  assert.deepEqual(nav.WIDGET_LIBRARY_SECTIONS.map((s) => s.label),
    ["Browse widgets", "My widgets", "Create with AI", "Private widgets", "Shared library"]);
  // Plain-language page: what it is, preview, add, private vs shared.
  for (const label of ["small add-on tab for your ERP", "Browse widgets", "My widgets",
    "Create with AI", "Private widgets", "Shared library", "Add to my ERP",
    "Preview with sample data", "No approval", "checked and reviewed"]) {
    assert.ok(widgetPage.includes(label), label);
  }
  for (const id of ["widget-browse", "widget-my", "widget-create", "widget-private", "widget-shared"]) {
    assert.ok(widgetPage.includes(`id="${id}"`), id);
  }
  // Existing install, private, and review flows still present.
  for (const action of ['"install"', '"uninstall"', '"ai-draft"', '"save-to-my-library"',
    '"submit-github"', '"install-github"', '"review"']) {
    assert.ok(widgetPage.includes(action), action);
  }
  // No em dashes in the new widget copy.
  assert.ok(!widgetPage.includes("\u2014"));
});

test("items 5 and 6: no Website sub-tab outside the Website section", () => {
  const byId = (id) => ({ id, target: "website:wb-pages", parentKey: "projects" });
  // Pins: Website pins render only in the Website group.
  for (const group of ["projects", "channels", "databases", "crm", "accounting"]) {
    assert.equal(nav.pinVisibleInGroup({ key: "module:website", href: "/erp#/website" }, group, byId), false, group);
    assert.equal(nav.pinVisibleInGroup({ key: "website:wb-pages", href: "/erp#/website/wb-pages" }, group, byId), false, group);
    assert.equal(nav.pinVisibleInGroup({ key: "custom:t1", href: "/erp#/custom/t1" }, group, byId), false, group);
  }
  assert.equal(nav.pinVisibleInGroup({ key: "module:website", href: "/erp#/website" }, "website", byId), true);
  // Other pins are untouched everywhere.
  assert.equal(nav.pinVisibleInGroup({ key: "module:projects", href: "/erp#/projects" }, "databases", byId), true);
  // Custom tabs pointing into Website render only under Website.
  assert.equal(nav.customTabVisibleInSidebar({ target: "website:wb-pages", parentKey: "databases" }), false);
  assert.equal(nav.customTabVisibleInSidebar({ target: "website:wb-pages", parentKey: "" }), false);
  assert.equal(nav.customTabVisibleInSidebar({ target: "website:wb-pages", parentKey: "website" }), true);
  assert.equal(nav.customTabVisibleInSidebar({ target: "custom:my-website-notes", parentKey: "projects" }), true);
  // Wired into pins, sub-tabs, and the rail.
  assert.match(app, /pinVisibleInGroup\(pin, group, customTabById\)/);
  assert.match(app, /customTabsFor\(group\)\.filter\(function \(t\) \{ return t\.visible && customTabVisibleInSidebar\(t\); \}\)/);
  assert.match(app, /customTabsFor\(""\)\.filter\(function \(t\) \{ return t\.visible && customTabVisibleInSidebar\(t\); \}\)/);
  // Website itself is still a main section with its own tabs.
  assert.ok(subpages.website.length >= 10);
});
