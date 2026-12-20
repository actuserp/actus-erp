// Builder C, Dec 19 2026 audit: Medium 7 (client counts) to 12 and
// Low 14 to 15. Source assertions in the style of the existing tests,
// plus the two pure helpers extracted and run.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const app = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
const css = fs.readFileSync(path.join(root, "src/app/erp/crm.css"), "utf8");

function extract(startMarker, endMarker) {
  const start = app.indexOf(startMarker);
  assert.ok(start !== -1, "missing " + startMarker);
  const end = app.indexOf(endMarker, start);
  assert.ok(end !== -1, "missing " + endMarker);
  return app.slice(start, end);
}

test("item 7: one counting rule, shared rows labeled and totaled separately", () => {
  // Breakdown helper exists and audit trail / entity access are shared.
  assert.match(app, /function seedCountBreakdown\(moduleId, key\)/);
  assert.match(app, /"users:audit-trail": true/);
  assert.match(app, /function isSharedCountRow\(dbKey, row\)/);
  // Reports/Dashboards overrides run before overviewCount is derived,
  // so nav and overview card cannot disagree (Reports 2 vs 0).
  const reportsAt = app.indexOf('dbKey === "reporting:reports") { count = visibleSavedSearches("report").length');
  const overviewAt = app.indexOf("var overviewCount = dbKey ===", reportsAt - 2000);
  assert.ok(reportsAt !== -1 && overviewAt !== -1 && reportsAt < overviewAt + 2000);
  assert.ok(app.indexOf("var overviewCount") > reportsAt, "overviewCount derives after the Reports override");
  // Overview totals: entity rows only, shared reported separately.
  assert.match(app, /var entityTotal = subs\.reduce/);
  assert.match(app, /var sharedTotal = subs\.reduce/);
  assert.match(app, /shared records, shown in every business and not counted above/);
  assert.match(app, /" shared"/);
  // All-databases count is databases, not records.
  assert.match(app, /countKind = "databases"/);
  assert.match(app, /Counted in databases, not records/);
  // Website content types join the overview and totals, deduped.
  assert.match(app, /if \(m\.id === "website"\) \{[\s\S]*?cptSidebarItems\(\)\.forEach/);
  assert.match(app, /Already counted under/);
  // Entities: active-only table, picker count, workspace count named.
  assert.match(app, /You can open " \+\s*\n?\s*allowedEntities\(\)\.length/);
  assert.match(app, /this workspace holds " \+ entityList\(\)\.length/);
});

test("item 8: table filter clears on navigation, column filters scope per business", () => {
  assert.match(app, /state\.activeEntity \+ "\|" \+ \(state\.page/);
  assert.match(app, /Table filter scope \(Dec 19 audit item 8\)[\s\S]*?state\.query = "";\s*\n\s*state\.groupFilter = "all";/);
  assert.match(app, /FILTERS_BY_ENTITY\[lastFilterEntity\] = FILTERS/);
  assert.match(app, /FILTERS = FILTERS_BY_ENTITY\[state\.activeEntity\] \|\| \{\}/);
  // The All-databases / overview-card door clears the query too.
  assert.match(app, /data-goto-db[\s\S]*?state\.groupFilter = "all"; state\.query = "";/);
});

test("item 9: toast clear of panel, heading updates, departure scrolls, counts prompt", () => {
  assert.match(css, /body:has\(\.panel\.open\) \.toast \{[^}]*bottom: 76px/);
  assert.match(css, /\.toast\.show \{ visibility: visible; \}/);
  assert.match(app, /ms \|\| 4000/);
  // CRM panel heading follows a name edit (seed panel already did).
  assert.match(app, /if \(f === "name"\) \{ var h2 = \$\("panelBody"\)\.querySelector\("h2"\); if \(h2\) h2\.textContent = r\.name; \}/);
  // Departure preview scrolls into view.
  assert.match(app, /id="brDeparturePreview"/);
  assert.match(app, /previewEl\.scrollIntoView\(\{ behavior: "smooth", block: "start" \}\)/);
  // Create dialog stays open until the row and counts land.
  assert.match(app, /saveBtn\.textContent = "Creating…"/);
  assert.match(app, /function addSeedRecord\(dbKey, preset, done\)/);
  assert.match(app, /delBtn\.textContent = "Deleting…"/);
});

test("item 10: empty states visible with footer/count in view", () => {
  assert.match(css, /\.empty-state \{ display: block; position: sticky; left: 0;/);
  assert.match(css, /table\.db td\.empty-cell \{ max-width: none; \}/);
  // CRM empty table now carries the count footer; seed empty message
  // is a real empty-state block, not bare text in a wide cell.
  assert.match(app, /class="empty-cell" colspan="' \+ \(cols\.length \+ 1\)/);
  assert.match(app, /class="empty-cell" colspan="' \+ \(schema\.length \+ 1\)/);
  assert.match(app, /<div class="empty-state"><p><strong>No records in ' \+ esc\(entityDisplayName\(state\.activeEntity\)\) \+ ' yet\.<\/strong><\/p><p>Add the first record/);
  assert.match(app, /0 of ' \+ visible \+ " records/);
});

test("item 11: subtab navigation resets scroll, headings not clipped", () => {
  assert.match(app, /requestAnimationFrame\(resetScroll\)/);
  assert.match(app, /if \(lastPageKey !== scrollKey\) return;/);
  assert.match(css, /\.page \{[^}]*scroll-padding-top: 16px;/);
  assert.match(css, /\.page-head \{[^}]*scroll-margin-top: 16px;/);
  // Sticky toolbar/header rules from collect11 stay intact.
  assert.match(css, /\.viewbar-sticky \{[^}]*position: sticky; top: 0; z-index: 20;/s);
  assert.match(css, /table\.db th \{[^}]*position: sticky; top: var\(--sticky-toolbar-h, 0px\); z-index: 10;/s);
});

test("item 12: Status column is the Status column, entity reads as business name", () => {
  assert.match(app, /var statusIdx = colIdx\("Status"\);/);
  assert.match(app, /c\[1\] === "chip" && !isEntityColumnLabel\(c\[0\]\)/);
  assert.ok(!app.includes('var statusIdx = cols.findIndex(function (c) { return c[1] === "chip"; });'));
  assert.match(app, /<th>Business<\/th>/);
  assert.match(app, /entityValueLabel\(row\[entityIdx \+ 1\]\) \|\| "Shared with every business"/);
  assert.match(app, /shared\|all\|all businesses\|every business/);
  assert.match(app, /chipFor\(null, entityDisplayText\(String\(cell/);
});

test("item 14: direct landing kept, overview access consistent, Sales keeps CRM context", () => {
  // Rail landings unchanged: CRM Deals, Processes process tree.
  assert.match(app, /if \(id === "crm"\) state\.db = "deals";/);
  assert.match(app, /if \(id === "workflows"\) state\.sub = "process-maps";/);
  // Overview reachable for both, CRM overview renders like others.
  assert.match(app, /data-overview="' \+ s\.module \+ '"/);
  assert.match(app, /state\.module !== "crm" \|\| !state\.db\) \{ renderModuleOverview\(\); return; \}/);
  assert.match(app, /#\/crm is the CRM overview/);
  // Sales doors under CRM do not switch module context.
  assert.match(app, /var keepCrmContext = state\.selected === "crm" && parts\[0\] === "sales";/);
  assert.match(app, /state\.selected = keepCrmContext \? "crm" : parts\[0\];/);
});

test("item 15: sample footer only in Demo, grammar, home picker shows My Day", () => {
  assert.ok(!app.includes("Sample records. Click a row"));
  assert.match(app, /function tableTipNoteHtml\(body\) \{\s*\n\s*var prefix = isDemoEntityActive\(\) \? "Sample records\. " : "Tip: ";/);
  assert.equal((app.match(/tableTipNoteHtml\("Click a row/g) || []).length, 2);
  assert.ok(!app.includes('" exist in "'));
  const grammar = extract("function recordExistsText(n) {", "function isDemoEntityActive()");
  const recordExistsText = new Function(grammar + "\nreturn recordExistsText;")();
  assert.equal(recordExistsText(1), "1 record exists");
  assert.equal(recordExistsText(2), "2 records exist");
  const home = extract("function normalizeHomePreference(v) {", "function syncHomePreferenceSelect()");
  const normalizeHomePreference = new Function(home + "\nreturn normalizeHomePreference;")();
  assert.equal(normalizeHomePreference(null), "my-day");
  assert.equal(normalizeHomePreference(""), "my-day");
  assert.equal(normalizeHomePreference("myDay"), "my-day");
  assert.equal(normalizeHomePreference("process-tree"), "process-tree");
  assert.match(css, /\.myday-person select \{[^}]*color: var\(--text\);[^}]*min-width: 132px;/);
});
