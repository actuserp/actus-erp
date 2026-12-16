// P01-P04 product acceptance cores (Dec 16, 2026). Pure tests over
// the new libs plus source pins for the form-submit wiring. Sandbox
// only for bank and payroll; no funds, no provider production.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const inventory = await import("../src/lib/route-inventory.ts");
const views = await import("../src/lib/saved-views.ts");
const visitor = await import("../src/lib/website/visitor-action.ts");
const reconcile = await import("../src/lib/report-reconcile.ts");
const reports = await import("../src/lib/accounting-reports.ts");
const payroll = await import("../src/lib/payroll-batch.ts");

/* P01 */
test("P01 route inventory classifies every route and flags new ones", () => {
  for (const r of inventory.CLASSIFIED_ROUTES) {
    assert.ok(r.audience && r.module && r.permission && r.shell, r.route);
    if (r.shell === "erp") assert.equal(r.exceptionReason, "");
    else assert.ok(r.exceptionReason, r.route + " needs an exception reason");
  }
  assert.deepEqual(inventory.unclassifiedRoutes(["/erp", "/brand-new"]), ["/brand-new"]);
  const report = inventory.routeByRoleReport([
    { role: "Admin", permissions: ["*"] },
    { role: "Staff", permissions: ["signed-in employee"] },
  ]);
  assert.ok(report[0].routes.length > report[1].routes.length);
  assert.ok(!report[1].routes.some((r) => r.route === "/audit"), "staff cannot open audit");
});

test("P01 personal shaping never widens module toggle or permission; settings stays reachable", () => {
  const catalog = [
    { tabId: "orders", sectionId: "sales", label: "Orders", moduleEnabled: true, permitted: true },
    { tabId: "payroll", sectionId: "hr", label: "Payroll", moduleEnabled: true, permitted: false },
    { tabId: "legacy", sectionId: "sales", label: "Legacy", moduleEnabled: false, permitted: true },
    { tabId: "settings", sectionId: "admin", label: "Settings", moduleEnabled: true, permitted: true, alwaysReachable: true },
  ];
  const prefs = [
    { tabId: "orders", sectionId: "sales", hidden: false, pinned: true, label: "My overdue orders", order: 5 },
    { tabId: "payroll", sectionId: "hr", hidden: false, pinned: true, label: "", order: 0 },
    { tabId: "settings", sectionId: "admin", hidden: true, pinned: false, label: "", order: 9 },
  ];
  const resolved = views.resolvePersonalTabs(catalog, prefs);
  assert.deepEqual(resolved.map((t) => t.tabId), ["orders", "settings"]);
  assert.equal(resolved[0].displayLabel, "My overdue orders");
  // Reset one section keeps the other; moving keeps the stable id.
  assert.equal(views.resetSectionPrefs(prefs, "sales").length, 2);
  assert.equal(views.moveTabPref(prefs, "orders", "custom")[0].sectionId, "custom");
});

test("P01 saved views: duplicate, share gate, revision conflict, removed field blocks", () => {
  const view = {
    id: "v1", name: "My overdue orders", ownerKey: "alex", entity: "Entity 1",
    sourceDbKey: "sales:orders", columns: ["Order", "Total"], columnWidths: { Total: 120 },
    filters: [{ field: "Status", op: "is", value: "Overdue" }],
    sort: { field: "Total", dir: "desc" }, groupBy: "", isDefault: true,
    sharedWithTeam: false, teamDefault: false, revision: 3,
  };
  const copy = views.duplicateSavedView(view, { id: "v2", ownerKey: "blake" });
  assert.equal(copy.sharedWithTeam, false);
  assert.throws(() => views.shareSavedView(view, { actorKey: "alex", canEditTeamLayout: false, teamDefault: true }), /team layout editor/);
  assert.equal(views.shareSavedView(view, { actorKey: "alex", canEditTeamLayout: false }).sharedWithTeam, true);
  assert.throws(() => views.assertViewRevision(view, 2), /another browser/);
  const shared = views.shareSavedView(view, { actorKey: "alex", canEditTeamLayout: true, teamDefault: true });
  const ok = views.resolveSavedViewForViewer(shared, { viewerKey: "blake", availableFields: ["Order", "Total", "Status"], canReadSource: true });
  assert.equal(ok.blocked, false);
  const removed = views.resolveSavedViewForViewer(shared, { viewerKey: "blake", availableFields: ["Order", "Total"], canReadSource: true });
  assert.equal(removed.blocked, true, "removed filter field blocks instead of widening");
  assert.match(removed.warnings.join(" "), /not widened/);
  assert.throws(
    () => views.resolveSavedViewForViewer(shared, { viewerKey: "blake", availableFields: [], canReadSource: false }),
    /do not have access/
  );
});

/* P02 */
test("P02 submission idempotency, normalization, consent and source", () => {
  const a = visitor.idempotentSubmissionId("form-1", "retry-key");
  assert.equal(a, visitor.idempotentSubmissionId("form-1", "retry-key"));
  assert.notEqual(a, visitor.idempotentSubmissionId("form-2", "retry-key"));
  assert.equal(visitor.idempotentSubmissionId("form-1", ""), null);
  assert.equal(visitor.normalizeEmail("  Alex@Example.COM "), "alex@example.com");
  assert.equal(visitor.normalizePhone("(239) 206-6575"), "+12392066575");
  const meta = visitor.submissionMeta({ values: { consent: "yes", utm_source: "google" }, idempotencyKey: "k" });
  assert.equal(meta.consent, true);
  assert.equal(meta.source, "google");
  assert.ok(meta.consentAt);
});

test("P02 booking: exactly one winner, retry returns own claim, bad zone refused", () => {
  const first = visitor.claimBookingSlot([], { slotId: "s1", claimantKey: "alex", timeZone: "America/New_York" });
  assert.equal(first.ok, true);
  const race = visitor.claimBookingSlot([first.claim], { slotId: "s1", claimantKey: "blake", timeZone: "America/New_York" });
  assert.equal(race.ok, false);
  const retry = visitor.claimBookingSlot([first.claim], { slotId: "s1", claimantKey: "alex", timeZone: "America/New_York" });
  assert.equal(retry.ok && retry.duplicate, true);
  assert.equal(visitor.claimBookingSlot([], { slotId: "s2", claimantKey: "alex", timeZone: "Mars/Olympus" }).ok, false);
});

test("P02 content inventory, public eligibility, publication diff and loops", () => {
  const inv = visitor.inventoryContentTypes([
    { siteId: "site-a", typeKey: "case-study", slug: "case-studies", requiredFields: ["Title", "Result"], boundFields: ["Title"], hasArchiveTemplate: true, hasDetailTemplate: true },
    { siteId: "site-b", typeKey: "case-study", slug: "case-studies", requiredFields: ["Title"], boundFields: ["Title"], hasArchiveTemplate: true, hasDetailTemplate: true },
  ]);
  assert.deepEqual(inv[0].missingBindings, ["field binding: Result"]);
  assert.deepEqual(inv[1].missingBindings, [], "identical slugs on another site stay separate");
  const now = new Date("2026-12-16T12:00:00Z");
  assert.equal(visitor.publicEligible({ status: "Draft" }, now), false);
  assert.equal(visitor.publicEligible({ status: "Scheduled", publishAt: "2027-01-01" }, now), false);
  assert.equal(visitor.publicEligible({ status: "Published" }, now), true);
  const diff = visitor.publicationDiff(
    { routes: ["/", "/old"], redirects: [], canonicalHost: "a.example", robots: "allow" },
    { routes: ["/", "/new"], redirects: [{ from: "/old", to: "/new" }, { from: "/x", to: "/y" }, { from: "/y", to: "/x" }], canonicalHost: "a.example", robots: "allow" },
    ["/new", "/missing"]
  );
  assert.deepEqual(diff.addedRoutes, ["/new"]);
  assert.deepEqual(diff.brokenInternalLinks, ["/missing"]);
  assert.equal(diff.redirectLoops.length, 1);
});

test("P02 form submit route wires deterministic id and deduped receipt", () => {
  const src = fs.readFileSync(path.join(root, "src/app/api/website/forms/[id]/submit/route.ts"), "utf8");
  assert.match(src, /idempotentSubmissionId\(id, meta\.idempotencyKey\)/);
  assert.match(src, /deduped: true/);
  assert.match(src, /consent: meta\.consent/);
});

/* P03 */
function twoLocationInput(scope) {
  const coa = [
    { id: "cash", name: "Cash", code: "1000", type: "Asset", balance: 0, entity: "Entity 1" },
    { id: "inc", name: "Revenue", code: "4000", type: "Income", balance: 0, entity: "Entity 1" },
    { id: "exp", name: "Expenses", code: "5000", type: "Expense", balance: 0, entity: "Entity 1" },
  ];
  const entries = [
    { id: "e1", date: "2026-12-05", entity: "Entity 1", location: "East" },
    { id: "e2", date: "2026-12-06", entity: "Entity 1", location: "East" },
    { id: "e3", date: "2026-12-05", entity: "Entity 1", location: "West" },
    { id: "e4", date: "2026-12-06", entity: "Entity 1", location: "West" },
  ];
  const lines = [
    { id: "l1", entry: "e1", account: "cash", debit: 1000, credit: 0 },
    { id: "l2", entry: "e1", account: "inc", debit: 0, credit: 1000 },
    { id: "l3", entry: "e2", account: "exp", debit: 400, credit: 0 },
    { id: "l4", entry: "e2", account: "cash", debit: 0, credit: 400 },
    { id: "l5", entry: "e3", account: "cash", debit: 700, credit: 0 },
    { id: "l6", entry: "e3", account: "inc", debit: 0, credit: 700 },
    { id: "l7", entry: "e4", account: "exp", debit: 500, credit: 0 },
    { id: "l8", entry: "e4", account: "cash", debit: 0, credit: 500 },
  ];
  return {
    coa, entries, lines, invoices: [], bills: [], billPayments: [], expenses: [], payments: [],
    entities: [{ tag: "Entity 1", legalName: "Example Co" }],
    locations: [
      { id: "loc-east", entity: "Entity 1", name: "East", status: "Active" },
      { id: "loc-west", entity: "Entity 1", name: "West", status: "Active" },
    ],
    scope, from: "2026-12-01", to: "2026-12-31",
  };
}

test("P03 two-location fixture: consolidated 1700/900/800, East-only 600 net, surfaces agree", () => {
  const allScope = { entities: ["Entity 1"], locationKeys: null, isAdmin: true };
  const input = twoLocationInput(allScope);
  const computed = reports.computeAccountingReports(input);
  assert.equal(computed.profitLoss.incomeTotal, 1700);
  assert.equal(computed.profitLoss.expenseTotal, 900);
  assert.equal(computed.profitLoss.net, 800);
  const drill = reconcile.reportDrillDown({ ...input, scope: allScope });
  const rec = reconcile.reconcileReportSurfaces({ reports: computed, drillDown: drill, permitted: true });
  assert.deepEqual([rec.incomeCents, rec.expenseCents, rec.netCents], [170000, 90000, 80000]);
  assert.equal(rec.agrees, true);
  assert.match(reconcile.reportExportCsv(drill), /net,,,,,,,80000,/);

  const eastScope = { entities: ["Entity 1"], locationKeys: ["Entity 1::East"], isAdmin: false };
  const eastInput = twoLocationInput(eastScope);
  const east = reports.computeAccountingReports(eastInput);
  assert.equal(east.profitLoss.net, 600);
  const eastDrill = reconcile.reportDrillDown({ ...eastInput, scope: eastScope });
  assert.ok(eastDrill.every((r) => r.location === "East"));
  assert.equal(reconcile.reconcileReportSurfaces({ reports: east, drillDown: eastDrill, permitted: true }).netCents, 60000);

  const empty = reconcile.reconcileReportSurfaces({ reports: east, drillDown: [], permitted: true });
  assert.equal(empty.state, "ok"); // table has figures; drill empty is not permission
  const denied = reconcile.reconcileReportSurfaces({ reports: east, drillDown: [], permitted: false });
  assert.equal(denied.state, "no-permission");
});

test("P03 bank match links once, uncertain reviews, sandbox sync cursor rules", () => {
  const payments = [{ id: "pay-1", date: "2026-12-05", amountCents: 100000, label: "Invoice 9", posted: true }];
  const exact = reconcile.proposeBankMatch(
    { sourceId: "pl:1", date: "2026-12-06", amountCents: 100000, payee: "Customer", pending: false }, payments);
  assert.deepEqual([exact.kind, exact.action], ["exact-match", "link-only"]);
  const pending = reconcile.proposeBankMatch(
    { sourceId: "pl:2", date: "2026-12-06", amountCents: 100000, payee: "Customer", pending: true }, payments);
  assert.equal(pending.action, "review");

  let state = { cursor: null, rows: new Map(), consent: "active" };
  let page = reconcile.applySandboxSyncPage(state, {
    added: [{ sourceId: "pl:1", date: "2026-12-05", amountCents: -5000, payee: "Shop", pending: true }],
    modified: [], removedIds: [], nextCursor: "c1",
  });
  state = page.state;
  assert.equal(page.imported, 1);
  // Repeated sync dedupes; pending-to-posted updates in place.
  page = reconcile.applySandboxSyncPage(state, {
    added: [{ sourceId: "pl:1", date: "2026-12-05", amountCents: -5000, payee: "Shop", pending: true }],
    modified: [{ sourceId: "pl:1", date: "2026-12-06", amountCents: -5000, payee: "Shop", pending: false }],
    removedIds: [], nextCursor: "c2",
  });
  state = page.state;
  assert.deepEqual([page.imported, page.updated, state.rows.get("pl:1").pending], [0, 1, false]);
  // Failed write keeps the cursor; removal deletes; expired consent refuses.
  const failed = reconcile.applySandboxSyncPage(state, { added: [], modified: [], removedIds: ["pl:1"], nextCursor: "c3", writeFails: true });
  assert.equal(failed.state.cursor, "c2");
  assert.equal(failed.state.rows.size, 1);
  const removed = reconcile.applySandboxSyncPage(state, { added: [], modified: [], removedIds: ["pl:1"], nextCursor: "c3" });
  assert.equal(removed.removed, 1);
  const expired = reconcile.applySandboxSyncPage({ ...removed.state, consent: "expired" },
    { added: [], modified: [], removedIds: [], nextCursor: "c4" });
  assert.match(expired.error, /Reconnect/);
  assert.equal(reconcile.BANK_PROVIDER_LABEL, "sandbox tested");
});

/* P04 */
test("P04 approved 10h at $25 is $250 gross; unapproved and friends separated", () => {
  const rows = [
    { id: "t1", employeeId: "emp-1", entity: "Entity 1", date: "2026-12-10", hours: 10, rateCentsPerHour: 2500, status: "approved" },
    { id: "t2", employeeId: "emp-1", entity: "Entity 1", date: "2026-12-11", hours: 2, rateCentsPerHour: 2500, status: "unapproved" },
    { id: "t3", employeeId: "emp-1", entity: "Entity 1", date: "2026-12-10", hours: 10, rateCentsPerHour: 2500, status: "approved" },
    { id: "t4", employeeId: "emp-2", entity: "Entity 1", date: "2026-12-10", hours: 4, rateCentsPerHour: null, status: "approved" },
    { id: "t5", employeeId: "emp-1", entity: "Entity 1", date: "2026-11-30", hours: 4, rateCentsPerHour: 2500, status: "approved" },
    { id: "t6", employeeId: "emp-1", entity: "Entity 2", date: "2026-12-10", hours: 4, rateCentsPerHour: 2500, status: "approved" },
  ];
  const classified = payroll.classifyHours(rows, { entity: "Entity 1", periodStart: "2026-12-01", periodEnd: "2026-12-15" });
  assert.deepEqual(
    [classified.payable.length, classified.unapproved.length, classified.duplicates.length,
     classified.missingRate.length, classified.outOfPeriod.length, classified.wrongScope.length],
    [1, 1, 1, 1, 1, 1]);
  const batch = payroll.freezePayrollBatch({
    entity: "Entity 1", periodStart: "2026-12-01", periodEnd: "2026-12-15",
    payable: classified.payable, preparerKey: "preparer",
    deductionsSpecified: true, formatValidated: true,
  });
  assert.equal(batch.grossCents, 25000);
  const retry = payroll.freezePayrollBatch({
    entity: "Entity 1", periodStart: "2026-12-01", periodEnd: "2026-12-15",
    payable: classified.payable, preparerKey: "preparer",
    deductionsSpecified: true, formatValidated: true,
  });
  assert.equal(retry.batchId, batch.batchId, "retry is the same batch, not a duplicate");
  assert.throws(() => payroll.approvePayrollBatch(batch, "preparer"), /different person/);
  const approved = payroll.approvePayrollBatch(batch, "approver");
  const released = payroll.releasePayrollBatch(approved, "approver");
  assert.equal(released.status, "released");
  assert.match(payroll.payrollReleaseBlocker(released), /adjustment batch/);
  const stub = payroll.payrollStub(released, { employeeId: "emp-1", viewerKey: "emp-1", accountNumber: "123456789" });
  assert.deepEqual([stub.grossCents, stub.account], [25000, "****6789"]);
  assert.throws(() => payroll.payrollStub(released, { employeeId: "emp-1", viewerKey: "stranger" }), /do not have access/);
  assert.match(payroll.payrollTestExportCsv(released), /TOTAL,,25000/);
  const adjustment = payroll.adjustmentBatch(released, {
    payable: [{ id: "t9", employeeId: "emp-1", entity: "Entity 1", date: "2026-12-12", hours: 1, rateCentsPerHour: 2500, status: "approved" }],
    preparerKey: "preparer", deductionsSpecified: true, formatValidated: true,
  });
  assert.equal(adjustment.adjustsBatchId, released.batchId);
  assert.notEqual(adjustment.batchId, released.batchId);
});

test("P04 missing deductions or unvalidated format block release", () => {
  const batch = payroll.freezePayrollBatch({
    entity: "Entity 1", periodStart: "2026-12-01", periodEnd: "2026-12-15",
    payable: [{ id: "t1", employeeId: "emp-1", entity: "Entity 1", date: "2026-12-10", hours: 10, rateCentsPerHour: 2500, status: "approved" }],
    preparerKey: "preparer", deductionsSpecified: false, formatValidated: false,
  });
  const approved = payroll.approvePayrollBatch(batch, "approver");
  assert.match(payroll.payrollReleaseBlocker(approved), /Deduction rules/);
  assert.throws(() => payroll.releasePayrollBatch(approved, "approver"), /blocked/);
});
