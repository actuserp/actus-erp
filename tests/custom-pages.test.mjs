// Custom pages tests (Dec 11, 2026): the 10 pages rebuilt as custom
// formats instead of the generic Notion-style table.
//
// The behavioural checks run the real xxxData / xxxHtml functions
// extracted from crm-app.js (the table-grouping pattern) against the
// seeded fixture data in seed-data/seed.json, with stubbed display
// helpers; the wiring checks are source assertions on the dispatch
// block in renderSubPage.
//
// Expected numbers from the fixture seed:
//   - Purchase orders: 8 orders, $12,050 total; Received 2 ($5,290),
//     Ordered 4 ($4,000), Shipped 2 ($2,760).
//   - Capacity: 8 people, 264h booked of 320h, 83% avg load (rounded),
//     2 overloaded at 95%.
//   - AI insights: 5 new, 3 acknowledged.
//   - Time tracking: 43.25h total; Dec 5: 9h, Dec 4: 21.5h,
//     Dec 3: 12.75h; Brian Fantana 23h, Ron Burgundy 16.25h.
//   - Shift scheduling: 8 shifts across 3 teams.
//   - Expense reports: 3 reports, $415.74 total.
//   - Pay stubs: 4 pay runs; PR-2027-02 gross $11,152.50,
//     deductions $560.00, net $10,592.50.
//   - Marketing analytics: 7,811 visitors, 190 leads, 2.4% overall.
//   - Pipeline analytics: 8 months; December 2026: 26 open,
//     $266,200, 67%.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const crmAppSrc = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
const seed = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "seed.json"), "utf8"));

function sliceBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start !== -1, "could not find '" + startMarker + "' in crm-app.js");
  const end = src.indexOf(endMarker, start);
  assert.ok(end !== -1, "could not find '" + endMarker + "' after '" + startMarker + "' in crm-app.js");
  return src.slice(start, end);
}

const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const moneyFmt = (n, fmt) => "$" + Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: fmt === "2" ? 2 : 0, maximumFractionDigits: fmt === "2" ? 2 : 0 });
const chipFor = (db, value) => (value == null || String(value).trim() === "" ? "" : '<span class="chip">' + esc(value) + "</span>");
const personChip = (name) => '<span class="person">' + esc(name || "") + "</span>";
const subRelChip = (moduleId, key, id) => {
  const sd = seed[moduleId + ":" + key];
  const row = sd && sd.rows.filter((r) => r[0] === id)[0];
  return '<button data-subrel="' + moduleId + ":" + key + ":" + id + '">' + esc(row ? String(row[1] || "") : id) + "</button>";
};
function parseRel(cell) {
  if (typeof cell !== "string" || cell.charAt(0) !== "@") return null;
  const p = cell.slice(1).split(":");
  if (p[0] !== "sb") return null;
  return { sub: true, module: p[1], key: p[2], id: p[3] };
}
function cellText(cell) {
  const rel = parseRel(cell);
  if (!rel) return String(cell == null ? "" : cell);
  const sd = seed[rel.module + ":" + rel.key];
  const row = sd && sd.rows.filter((r) => r[0] === rel.id)[0];
  return row ? String(row[1] || "") : "";
}
function fmtDate(iso, format) {
  if (!iso) return "No date";
  const p = String(iso).split("-");
  if (p.length < 3 || isNaN(Number(p[0]))) return String(iso);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  if (format === "long") return months[Number(p[1]) - 1] + " " + Number(p[2]) + ", " + p[0];
  return months[Number(p[1]) - 1] + " " + Number(p[2]);
}
function seedRow(moduleId, key, id) {
  const sd = seed[moduleId + ":" + key];
  if (!sd) return null;
  return sd.rows.filter((r) => r[0] === id)[0] || null;
}
const rowActionsHtml = (id) => '<button data-seed-row-edit="' + id + '">Edit</button><button data-seed-row-del="' + id + '">Delete</button>';
function mbpTitleCell(dbKey, r, labels) {
  for (const label of labels) {
    const sd = { cols: mbpSd.cols };
    const c = sd.cols.findIndex((col) => col[0] === label);
    if (c !== -1 && r[c + 1] != null && String(r[c + 1]) !== "") return String(r[c + 1]);
  }
  return String(r[1] || "");
}
const mbpOrderCustomer = (r) => mbpTitleCell("mbp:orders", r, ["Customer", "Order", "Plan"]);

// Fabricated MBP orders fixture: the public seed has no mbp:orders
// (private bundle), so the MBP checks use the same column labels the
// MBP dashboard reads. Names are fictional.
const mbpSd = {
  cols: [["Order"], ["Customer"], ["Plan"], ["Amount", "money"], ["Status", "chip"], ["Order date", "date"], ["Fulfillment status"], ["Type"]],
  rows: [
    ["mo1", "MBP-1001", "Alex Rivera", "Queen Vertical", 100, "Paid", "2026-12-03", "Delivered", "Plan"],
    ["mo2", "MBP-1002", "Jordan Lee", "Queen Vertical", 100, "Sample", "2026-12-04", "", "Plan"],
    ["mo3", "MBP-1003", "Sam Carter", "AI-assisted design", 5, "Paid", "2026-12-05", "Delivered", "AI-assisted"],
    ["mo4", "MBP-1004", "Casey Brooks", "King Vertical", 100, "Pending", "2026-12-06", "Not started", "Plan"],
  ],
};

function loadCustomPages() {
  const section = sliceBetween(crmAppSrc, "function customColIdx(", "function renderSubPage() {");
  const factory = new Function(
    "esc", "moneyFmt", "chipFor", "personChip", "subRelChip", "parseRel", "cellText",
    "fmtDate", "seedRow", "rowActionsHtml", "currentMonthLabel",
    "mbpTitleCell", "mbpOrderCustomer", "MBP_AI_ASSIST_PRICE",
    section + "\nreturn { customColIdx, customCell, customNum, customShiftDays, customSortRows, customSortValue, CUSTOM_SORT_DEFS, " +
      "pipelineAnalyticsData, pipelineAnalyticsHtml, purchaseOrdersData, purchaseOrdersHtml, " +
      "capacityData, capacityHtml, aiInsightsData, aiInsightsHtml, timeTrackingData, timeTrackingHtml, " +
      "shiftSchedulingData, shiftSchedulingHtml, expenseReportsData, expenseReportsHtml, " +
      "payStubsData, payStubsHtml, marketingAnalyticsData, marketingAnalyticsHtml, " +
      "mbpOrdersData, mbpOrdersHtml, customStatCard };"
  );
  return factory(
    esc, moneyFmt, chipFor, personChip, subRelChip, parseRel, cellText,
    fmtDate, seedRow, rowActionsHtml, () => "December 2026",
    mbpTitleCell, mbpOrderCustomer, 5
  );
}

function count(hay, needle) { return hay.split(needle).length - 1; }
const sd = (dbKey) => seed[dbKey];

test("customNum parses money, comma numbers, hours, and percents", () => {
  const f = loadCustomPages();
  assert.equal(f.customNum("1,840"), 1840);
  assert.equal(f.customNum("$4,860"), 4860);
  assert.equal(f.customNum(4860), 4860);
  assert.equal(f.customNum("32 hrs"), 32);
  assert.equal(f.customNum("80%"), 80);
  assert.equal(f.customNum("6.5"), 6.5);
  assert.equal(f.customNum(""), 0);
  assert.equal(f.customNum(null), 0);
  assert.equal(f.customCell(["x", "a", "b"], 1), "b");
  assert.equal(f.customCell(["x", "a"], 5), "");
  assert.equal(f.customColIdx(sd("hr:pay-stubs"), "Net"), 7);
  assert.equal(f.customColIdx(sd("hr:pay-stubs"), "Missing"), -1);
});

test("customShiftDays maps Weekdays, Saturday, and a day list to Mon-Sun indices", () => {
  const f = loadCustomPages();
  assert.deepEqual(f.customShiftDays("Weekdays"), [0, 1, 2, 3, 4]);
  assert.deepEqual(f.customShiftDays("Saturday"), [5]);
  assert.deepEqual(f.customShiftDays("Mon, Wed, Fri"), [0, 2, 4]);
  assert.deepEqual(f.customShiftDays(""), []);
});

test("customSortRows sorts numbers numerically and puts empty values last when descending", () => {
  const f = loadCustomPages();
  const rows = [["a", "10"], ["b", "9"], ["c", "100"]];
  assert.deepEqual(f.customSortRows(rows, (r) => Number(r[1]), -1).map((r) => r[0]), ["c", "a", "b"]);
  assert.deepEqual(f.customSortRows(rows, (r) => Number(r[1]), 1).map((r) => r[0]), ["b", "a", "c"]);
  const dated = [["a", "2026-12-05"], ["b", ""], ["c", "2026-12-01"]];
  assert.deepEqual(f.customSortRows(dated, (r) => r[1], -1).map((r) => r[0]), ["a", "c", "b"]);
});

test("customSortValue reads the sort column by label for each list page", () => {
  const f = loadCustomPages();
  const po = sd("purchasing:purchase-orders").rows[0];
  assert.equal(f.customSortValue("purchasing:purchase-orders", "total", sd("purchasing:purchase-orders"), po), 4860);
  assert.equal(f.customSortValue("purchasing:purchase-orders", "supplier", sd("purchasing:purchase-orders"), po), "Cyberdyne Systems");
  const er = sd("hr:expense-reports").rows[0];
  assert.equal(f.customSortValue("hr:expense-reports", "total", sd("hr:expense-reports"), er), 274.24);
  const ps = sd("hr:pay-stubs").rows[0];
  assert.equal(f.customSortValue("hr:pay-stubs", "run", sd("hr:pay-stubs"), ps), "PR-2027-02");
  assert.equal(f.customSortValue("hr:pay-stubs", "employee", sd("hr:pay-stubs"), ps), "Ron Burgundy");
  assert.equal(f.customSortValue("mbp:orders", "amount", mbpSd, mbpSd.rows[0]), 100);
  assert.equal(f.customSortValue("mbp:orders", "customer", mbpSd, mbpSd.rows[0]), "Alex Rivera");
});

test("pipeline analytics: 8 months, December figures, average win rate, live override", () => {
  const f = loadCustomPages();
  const rows = sd("crm:pipeline-analytics").rows;
  const data = f.pipelineAnalyticsData(sd("crm:pipeline-analytics"), rows, null);
  assert.equal(data.months.length, 8);
  assert.equal(data.latest.label, "December 2026");
  assert.equal(data.latest.open, 26);
  assert.equal(data.latest.value, 266200);
  assert.equal(data.latest.winRate, "67%");
  assert.equal(data.avgWinRate, 43, "mean of 67,41,35,44,38,41,35,44 is 43");
  const live = { open: 30, value: 300000, winRate: "70%" };
  const liveData = f.pipelineAnalyticsData(sd("crm:pipeline-analytics"), rows, live);
  assert.equal(liveData.latest.open, 30, "the current month row takes the live stats");
  assert.equal(liveData.latest.value, 300000);
  assert.equal(liveData.latest.winRate, "70%");
  assert.equal(liveData.months[1].open, 11, "other months keep the stored snapshot");
  const html = f.pipelineAnalyticsHtml(data);
  assert.ok(html.includes("26"), "latest open deals shown");
  assert.ok(html.includes("$266,200.00"), "latest pipeline value shown");
  assert.ok(html.includes("67%"), "latest win rate shown");
  assert.ok(html.includes("Pipeline value by month"), "value chart present");
  assert.ok(html.includes("Win rate by month"), "win rate chart present");
  assert.ok(html.includes("Monthly snapshots"), "detail table present");
  assert.equal(count(html, "<tr>"), 9, "detail table has a header row plus 8 month rows");
});

test("purchase orders: totals by status and the received column", () => {
  const f = loadCustomPages();
  const data = f.purchaseOrdersData(sd("purchasing:purchase-orders"), sd("purchasing:purchase-orders").rows);
  assert.equal(data.count, 8);
  assert.equal(data.grandTotal, 12050);
  assert.deepEqual(data.byStatus["Received"], { count: 2, total: 5290 });
  assert.deepEqual(data.byStatus["Ordered"], { count: 4, total: 4000 });
  assert.deepEqual(data.byStatus["Shipped"], { count: 2, total: 2760 });
  assert.equal(data.orders[0].supplier, "Cyberdyne Systems", "supplier relation resolves to its name");
  const html = f.purchaseOrdersHtml("purchasing:purchase-orders", data);
  assert.ok(html.includes("PO-3118"), "PO number shown");
  assert.ok(html.includes("$4,860.00"), "total shown as money");
  assert.ok(html.includes("$12,050.00"), "grand total shown");
  assert.ok(html.includes("Received"), "status shown");
  assert.ok(html.includes("data-subrel=\"purchasing:suppliers-and-vendors:sv1\""), "supplier is a relation chip");
  assert.ok(html.includes('data-seed-open="po1"'), "row click opens the record drawer");
  assert.ok(html.includes('data-seed-row-edit="po1"'), "row Edit action present");
  assert.ok(html.includes("Not yet"), "unreceived orders read Not yet");
});

test("capacity planning: load sorted highest first, team totals, overload count", () => {
  const f = loadCustomPages();
  const data = f.capacityData(sd("reporting:capacity-planning"), sd("reporting:capacity-planning").rows);
  assert.equal(data.people.length, 8);
  assert.equal(data.people[0].load, 95, "highest load first");
  assert.equal(data.people[0].person, "Veronica Corningstone");
  assert.equal(data.booked, 264);
  assert.equal(data.capacity, 320);
  assert.equal(data.avgLoad, 83);
  assert.equal(data.overloaded, 2);
  const html = f.capacityHtml(data);
  assert.ok(html.includes("Veronica Corningstone"), "person shown");
  assert.ok(html.includes("95%"), "load shown");
  assert.ok(html.includes("Overloaded"), "overload flagged");
  assert.ok(html.includes("Has room"), "room flagged for the lowest load");
  assert.ok(html.includes("width:95%"), "bar width follows the load");
  assert.ok(html.includes("264h booked of 320h"), "team totals shown");
});

test("AI insights: new first, counts by status and area", () => {
  const f = loadCustomPages();
  const data = f.aiInsightsData(sd("reporting:ai-insights"), sd("reporting:ai-insights").rows);
  assert.equal(data.newCount, 5);
  assert.equal(data.ackCount, 3);
  assert.equal(data.insights[0].status, "New", "new insights sort first");
  assert.equal(data.byArea["Sales"], 2);
  assert.equal(data.byArea["Accounting"], 2);
  const html = f.aiInsightsHtml(data);
  assert.ok(html.includes("Fleet deal idle for 12 days"), "insight title shown");
  assert.ok(html.includes("5 new"), "new count shown");
  assert.ok(html.includes("3 acknowledged"), "acknowledged count shown");
  assert.equal(count(html, "<article"), 8, "one card per insight");
  assert.equal(count(html, "data-seed-open="), 8, "every card opens its record");
});

test("time tracking: timesheet groups by day with day totals and person/job totals", () => {
  const f = loadCustomPages();
  const data = f.timeTrackingData(sd("projects:time-tracking"), sd("projects:time-tracking").rows);
  assert.equal(data.grandTotal, 43.25);
  assert.equal(data.dayCount, 3);
  assert.equal(data.days[0].date, "2026-12-05", "newest day first");
  assert.equal(data.days[0].total, 9);
  assert.equal(data.days[1].date, "2026-12-04");
  assert.equal(data.days[1].total, 21.5);
  assert.equal(data.days[2].total, 12.75);
  assert.equal(data.byPerson["Brian Fantana"], 23);
  assert.equal(data.byPerson["Ron Burgundy"], 16.25);
  assert.equal(data.byPerson["Brick Tamland"], 4);
  assert.equal(data.byJob["Kitchen remodel, Gibbons home"], 13.5);
  assert.equal(data.byJob["Soap company build out"], 16.25);
  const html = f.timeTrackingHtml(data);
  assert.ok(html.includes("43.25 hours"), "grand total shown");
  assert.ok(html.includes("Dec 5, 2026"), "day heading shown as a date");
  assert.ok(html.includes("21.5h"), "day total shown");
  assert.ok(html.includes("data-subrel=\"projects:jobs:j1\""), "job is a relation chip");
  assert.ok(html.includes("Brian Fantana"), "person shown");
  assert.ok(html.includes("Installed the wall cabinets"), "notes shown");
});

test("shift scheduling: rota grid covers the right days per shift", () => {
  const f = loadCustomPages();
  const data = f.shiftSchedulingData(sd("hr:shift-scheduling"), sd("hr:shift-scheduling").rows);
  assert.equal(data.shiftCount, 8);
  assert.equal(data.teams.length, 3);
  assert.deepEqual(data.teams.map((t) => t.team), ["Build crew", "Field crew", "Office"]);
  assert.deepEqual(data.teams[0].shifts[0].days, [0, 1, 2, 3, 4], "Weekdays covers Mon-Fri");
  assert.deepEqual(data.teams[2].shifts[0].days, [5], "Saturday covers Sat only");
  assert.deepEqual(data.teams[1].shifts[1].days, [0, 2, 4], "Mon, Wed, Fri covers those days");
  const html = f.shiftSchedulingHtml(data);
  assert.ok(html.includes("Workshop build"), "shift shown");
  assert.ok(html.includes("Build crew"), "team heading shown");
  assert.ok(html.includes("7:00 to 15:30"), "hours shown in the covered day cells");
  assert.equal(count(html, "7:00 to 15:30"), 6, "weekday workshop shift fills five cells, weekend install fills Saturday");
  assert.equal(count(html, "9:00 to 17:00"), 2, "two Saturday shifts fill one day cell each");
  assert.ok(html.includes("<th>Mon</th><th>Tue</th><th>Wed</th><th>Thu</th><th>Fri</th><th>Sat</th><th>Sun</th>"), "rota has a Mon-Sun header");
});

test("expense reports: totals by approval state, posted report links its journal entry", () => {
  const f = loadCustomPages();
  const data = f.expenseReportsData(sd("hr:expense-reports"), sd("hr:expense-reports").rows);
  assert.equal(data.count, 3);
  assert.equal(data.grandTotal, 415.74);
  assert.deepEqual(data.byStatus["Submitted"], { count: 1, total: 274.24 });
  assert.deepEqual(data.byStatus["Posted"], { count: 1, total: 96 });
  assert.deepEqual(data.byStatus["Draft"], { count: 1, total: 45.5 });
  const html = f.expenseReportsHtml("hr:expense-reports", data);
  assert.ok(html.includes("EXP-104"), "report number shown");
  assert.ok(html.includes("Brick Tamland"), "employee shown");
  assert.ok(html.includes("$274.24"), "total shown as money");
  assert.ok(html.includes("$415.74"), "grand total shown");
  assert.ok(html.includes('data-custom-je="je19"'), "the posted report links its journal entry");
  assert.ok(!html.includes('data-custom-je=""'), "reports with no journal entry get no link");
  assert.ok(html.includes('data-seed-row-del="er1"'), "row Delete action present");
});

test("pay stubs: grouped by pay run with run totals", () => {
  const f = loadCustomPages();
  const data = f.payStubsData(sd("hr:pay-stubs"), sd("hr:pay-stubs").rows);
  assert.equal(data.runs.length, 4);
  assert.equal(data.runs[0].runLabel, "PR-2027-04", "newest run first");
  const feb = data.runs.filter((g) => g.runLabel === "PR-2027-04")[0];
  const dec = data.runs.filter((g) => g.runLabel === "PR-2027-02")[0];
  assert.equal(dec.stubs.length, 7);
  assert.equal(dec.gross, 11152.5);
  assert.equal(dec.deductions, 560);
  assert.equal(dec.net, 10592.5);
  assert.equal(feb.stubs.length, 7);
  assert.equal(feb.net, 2000 + 1600 + 1690 + 1200 + 1100 + 560 + 200);
  const html = f.payStubsHtml("hr:pay-stubs", data);
  assert.ok(html.includes("PR-2027-02"), "run heading shown");
  assert.ok(html.includes("$11,152.50"), "run gross total shown");
  assert.ok(html.includes("$10,592.50"), "run net total shown");
  assert.ok(html.includes("data-subrel=\"hr:employees:e1\""), "employee is a relation chip");
  assert.ok(html.includes("401(k): 200.00"), "deduction detail shown");
  assert.ok(html.includes('data-seed-open="ps1"'), "stub row opens the record");
});

test("marketing analytics: totals, overall conversion, bars and detail table", () => {
  const f = loadCustomPages();
  const data = f.marketingAnalyticsData(sd("marketing:marketing-analytics"), sd("marketing:marketing-analytics").rows);
  assert.equal(data.channels.length, 8);
  assert.equal(data.visitors, 7811);
  assert.equal(data.leads, 190);
  assert.equal(data.conversion, "2.4%");
  const html = f.marketingAnalyticsHtml(data);
  assert.ok(html.includes("7,811"), "total visitors shown");
  assert.ok(html.includes("190"), "total leads shown");
  assert.ok(html.includes("2.4%"), "overall conversion shown");
  assert.ok(html.includes("Visitors by channel"), "visitors chart present");
  assert.ok(html.includes("Leads by channel"), "leads chart present");
  assert.ok(html.includes("Social media"), "top channel shown");
  assert.ok(html.includes("2,116"), "top channel visitors shown");
});

test("MBP orders: samples excluded from revenue and plans, AI designs counted in revenue only", () => {
  const f = loadCustomPages();
  const data = f.mbpOrdersData(mbpSd, mbpSd.rows);
  assert.equal(data.count, 4);
  assert.equal(data.samples, 1);
  assert.equal(data.revenue, 205, "100 + 5 + 100; the $100 sample is excluded");
  assert.equal(data.plans, 2, "two real plans; the AI design and the sample are not plans");
  assert.equal(data.aiCount, 1);
  assert.equal(data.aiRevenue, 5);
  assert.equal(data.orders[1].sample, true);
  const html = f.mbpOrdersHtml("mbp:orders", data);
  assert.ok(html.includes("MBP-1001"), "order shown");
  assert.ok(html.includes("Alex Rivera"), "customer shown");
  assert.ok(html.includes("Queen Vertical"), "plan shown");
  assert.ok(html.includes("$205.00"), "revenue total shown");
  assert.ok(html.includes("1 sample order excluded from revenue"), "sample exclusion noted");
  assert.ok(html.includes('data-seed-open="mo1"'), "order row opens the record");
  // Zero rows: the data function handles an empty list without crashing.
  const empty = f.mbpOrdersData(mbpSd, []);
  assert.equal(empty.count, 0);
  assert.equal(empty.revenue, 0);
  assert.equal(empty.plans, 0);
});

test("dispatch: all 10 pages route to their custom renderer in one block", () => {
  const dispatch = [
    ["crm:pipeline-analytics", "renderPipelineAnalyticsPage"],
    ["purchasing:purchase-orders", "renderPurchaseOrdersPage"],
    ["reporting:capacity-planning", "renderCapacityPlanningPage"],
    ["reporting:ai-insights", "renderAiInsightsPage"],
    ["projects:time-tracking", "renderTimeTrackingPage"],
    ["hr:shift-scheduling", "renderShiftSchedulingPage"],
    ["hr:expense-reports", "renderExpenseReportsPage"],
    ["hr:pay-stubs", "renderPayStubsPage"],
    ["marketing:marketing-analytics", "renderMarketingAnalyticsPage"],
    ["mbp:orders", "renderMbpOrdersPage"],
  ];
  for (const [dbKey, fn] of dispatch) {
    assert.ok(crmAppSrc.includes('if (dbKey === "' + dbKey + '") { ' + fn + "(); return; }"), dbKey + " dispatches to " + fn);
    assert.ok(crmAppSrc.includes("function " + fn + "()"), fn + " is defined");
  }
  // The dispatch lines sit together in one contiguous block. (The
  // mbp:orders key also appears earlier in the file, so match the full
  // dispatch line including the renderer name.)
  const first = crmAppSrc.indexOf('if (dbKey === "crm:pipeline-analytics") { renderPipelineAnalyticsPage(); return; }');
  const last = crmAppSrc.indexOf('if (dbKey === "mbp:orders") { renderMbpOrdersPage(); return; }');
  assert.ok(first !== -1 && last !== -1 && first < last);
  const block = crmAppSrc.slice(first, last);
  assert.equal(count(block, 'if (dbKey === "'), 9, "the 10 dispatch lines are contiguous");
  // The section header is present and the renderers live before renderSubPage.
  assert.ok(crmAppSrc.includes("/* CUSTOM PAGES — CRM / PURCHASING / REPORTING / PROJECTS / HR / MARKETING / MBP (Dec 11, 2026)"), "section header present");
  assert.ok(crmAppSrc.indexOf("function renderPipelineAnalyticsPage()") < crmAppSrc.indexOf("function renderSubPage()"), "renderers live above renderSubPage");
  // The shell keeps the standard toolbar and bindings.
  assert.ok(crmAppSrc.includes("function customPageHtml(dbKey, sd, rows, bodyHtml)"), "shared shell exists");
  assert.ok(crmAppSrc.includes("seedToolbarHtml(dbKey, rows.length"), "shell renders the standard toolbar");
  assert.ok(crmAppSrc.includes("bindSeedPageEvents(dbKey, sd || { rows: [], cols: [] }, view)"), "shell binds the standard seed-page events");
  assert.ok(crmAppSrc.includes('id="customSortSel"'), "list pages get a sort picker");
});

test("no other page dispatch is disturbed: accounting and sales routes still dispatch first", () => {
  assert.ok(crmAppSrc.includes('if (state.module === "accounting" && ACCT_REPORTS[state.sub]) { renderAcctReport(state.sub); return; }'), "accounting reports dispatch unchanged");
  assert.ok(crmAppSrc.includes('if (dbKey === "mbp:sales-dashboard") { renderMbpDashboard(); return; }'), "MBP dashboard dispatch unchanged");
  assert.ok(crmAppSrc.includes('if (dbKey === "mbp:invoicing") { renderMbpInvoicing(); return; }'), "MBP invoicing dispatch unchanged");
  assert.ok(crmAppSrc.includes('if (dbKey === "hr:payroll") { renderPayrollPage(); return; }'), "payroll dispatch unchanged");
});
