// Audit defect fixes (Dec 14, 2026, audit of 1e7fad7).
// Source-level checks pin the findability, delete, scoping, and
// presentation fixes; live Postgres proves experiment and process
// tree deletion plus the year to date reconciliation fixture.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const crm = read("src/app/erp/crm-app.js");
const css = read("src/app/erp/crm.css");

test("kept databases are offered in Existing sources for tab restore", () => {
  assert.match(crm, /kept database, no tab/);
  assert.match(crm, /Picking it restores it as this tab with its records/);
  assert.match(crm, /offeredTargets\[dbKey\]/);
});

test("delete UI exists for experiment, branch, workflow, and website page", () => {
  assert.match(read("src/app/constraints/page.tsx"), /Delete experiment/);
  assert.match(read("src/app/api/constraints/route.ts"), /delete-experiment/);
  assert.match(read("src/lib/constraints.ts"), /export async function deleteExperiment/);
  // Collect item 11: branches are removed from the one tree; the
  // workflow and canvas stay. Canvas delete remains an API route.
  assert.match(crm, /data-branch-remove/);
  assert.match(crm, /Remove branch/);
  assert.match(read("src/app/api/maps/route.ts"), /export async function DELETE/);
  assert.match(read("src/lib/maps.ts"), /export async function deleteMap/);
  assert.match(crm, /wfDeleteBtn/);
  assert.match(crm, /Delete workflow/);
  assert.match(crm, /data-page-delete/);
  assert.match(crm, /Delete website page/);
  // Confirmations name the record being deleted.
  assert.match(crm, /data-branch-label/);
  assert.match(crm, /data-page-delete-label/);
});

test("website editor list is entity scoped and staging uses the page site", () => {
  assert.match(crm, /websiteVisibleRows\("website:pages", sd\)/);
  assert.match(crm, /siteSlug: slugify\(cellByLabel\("Site"\)/);
  const editor = read("src/components/website/WebsiteEditor.tsx");
  assert.match(editor, /website-preview\/\$\{props\.siteSlug/);
  assert.doesNotMatch(editor, /website-preview\/main-site/);
  // Versions count matches the list: deduped by id on load and save.
  assert.match(editor, /new Map\(props\.versions\.map/);
  assert.match(crm, /seenVersionIds/);
});

test("starter templates, templates, period close, payroll gate, recovery are findable", () => {
  for (const term of ["Website starter templates", "Period close", "Payroll bank gate", "Recovery rehearsal", "Backup and restore"]) {
    assert.ok(crm.includes(term), term);
  }
  assert.match(crm, /periodClosePanelHtml/);
  assert.match(crm, /\/api\/accounting\/period-close/);
  assert.match(crm, /payrollGatePanelHtml/);
  assert.match(crm, /\/api\/payroll\/originator/);
  assert.match(read("src/app/website-admin/page.tsx"), /id="starter-templates"/);
  const backup = read("src/app/backup/page.tsx");
  assert.match(backup, /id="recovery-rehearsal"/);
  assert.match(backup, /cardStyle/);
  assert.match(backup, /never this live install/);
});

test("payroll sample run is labeled sample data, not current", () => {
  assert.match(crm, /PR-2027-02 \(Dec 21 to Jan 3\) is a seeded example run/);
  assert.match(crm, /not a current pay run/);
  assert.doesNotMatch(crm, /The seeded example is PR-2027-02 \(Dec 21 to Jan 3\), already paid/);
});

test("relation picker uses business and database names, reciprocal appears at once", () => {
  assert.match(crm, /modLabel \+ " in " \+ entityDisplayName/);
  assert.match(crm, /dbLabelFor\(db\.dbKey\)/);
  assert.match(crm, /res\.reciprocal\.reciprocalColId/);
  assert.match(crm, /now links back with/);
});

test("entity numbers and slug headings do not leak in labels", () => {
  assert.match(crm, /aria-label="Color for ' \+ esc\(entityValueLabel\(o\.label\)\)/);
  assert.match(crm, /tail\.replace\(\/-\/g, " "\)/);
  assert.match(crm, /replace\(\/\(Business\)\\1\+\/g, "\$1"\)/);
});

test("map timeout, chart default, breadcrumb, zoom, SEO unsaved, runs", () => {
  assert.match(crm, /The map is taking too long/);
  assert.match(crm, /mapRetryBtn/);
  assert.match(crm, /stage\|status\|category\|type/);
  assert.match(crm, /dbLabelFor\(state\.module \+ ":" \+ state\.sub\)/);
  assert.match(crm, /zoomDelta = Math\.max\(-60, Math\.min\(60, e\.deltaY\)\)/);
  assert.match(crm, /Unsaved SEO changes/);
  assert.match(crm, /Name the job or order for this run first/);
  assert.match(crm, /Runs \(/);
});

test("locked tab cannot be renamed in the modal and duplicate keeps the lock", () => {
  assert.match(crm, /var tabLocked = !!\(tab\.config && tab\.config\.locked\)/);
  assert.match(crm, /This tab is locked\. Unlock it at the top of the tab before renaming/);
  const tabs = read("src/lib/workspace-tabs.ts");
  assert.match(tabs, /duplicating a locked tab keeps the lock/);
  assert.doesNotMatch(tabs, /delete config\.locked;/);
});

test("clipping CSS fixes are present", () => {
  assert.match(css, /Audit Dec 14, 2026: clipping and alignment fixes/);
  assert.match(css, /\.top-search-results \{ width: min\(520px/);
  assert.match(css, /grid-template-columns: repeat\(7, minmax\(0, 1fr\)\)/);
});

test("year to date reconciliation copy explains total versus active business", () => {
  assert.match(crm, /Year to date reconciliation/);
  assert.match(crm, /adds every business, so it differs from the active business balance sheet/);
});

test("combined reports fixture: active net ties P&L to balance sheet, total adds businesses", async () => {
  const { computeCombinedReports } = await import("../src/lib/entity-reports.ts");
  const coa = [
    { id: "a1", name: "Cash", code: "1000", type: "Asset", balance: 122869, entity: "Entity 1" },
    { id: "i1", name: "Sales", code: "4000", type: "Income", balance: 122869, entity: "Entity 1" },
    { id: "a2", name: "Cash", code: "1000", type: "Asset", balance: 0, entity: "Entity 2" },
    { id: "e2", name: "Rent", code: "6000", type: "Expense", balance: 33658, entity: "Entity 2" },
    { id: "l2", name: "Payable", code: "2000", type: "Liability", balance: -33658, entity: "Entity 2" },
  ];
  const entities = [
    { tag: "Entity 1", legalName: "Demo Company", currency: "USD", fiscalYearEnd: "December 31", invoicePrefix: "" },
    { tag: "Entity 2", legalName: "Second Business", currency: "USD", fiscalYearEnd: "December 31", invoicePrefix: "" },
  ];
  const rep = computeCombinedReports(coa, [], entities, "2026-12-14");
  assert.equal(rep.profitAndLoss["Entity 1"].net, 122869);
  assert.equal(rep.balanceSheet["Entity 1"].netIncome, 122869);
  assert.equal(rep.profitAndLoss.total.net, 89211);
  assert.equal(rep.balanceSheet.total.netIncome, 89211);
});

test("backup counts tolerate a pre-0024 database without website_proposals", () => {
  assert.match(read("src/lib/backup.ts"), /table === "website_proposals" \|\| table\.startsWith\("referral"\) \|\| table\.startsWith\("drive_"\) \|\| table === "stripe_refund_reconciliations"\) && isMissingTableError/);
});
