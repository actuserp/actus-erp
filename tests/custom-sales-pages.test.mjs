// Custom Sales pages tests (Dec 11, 2026): the 8 Sales / orders pages
// render custom layouts instead of the generic Notion-style table.
//
//   1. Summaries are computed from the seeded fixture rows and match
//      hand-checked totals (quotes $83,247, orders $75,606, renewals
//      $10,255 a month, e-commerce $10,967, till $1,057, forecast
//      $399,105 / weighted $234,220).
//   2. Renewals surface what is due soon (Due now / Due in 30 days /
//      Later buckets); e-signatures list the waiting contracts before
//      the signed ones; the forecast is revenue by month with bars.
//   3. Quotes past their Valid until date read Expired, the same rule
//      as q2cDerivedStatus.
//   4. Sorting puts the right row first per page.
//   5. Every custom body renders one row per visible seed row, with a
//      data-seed-open drawer hook and Edit/Delete actions, and the
//      billing page carries the "Run billing now" button even when it
//      has no runs yet.
//   6. Wiring: renderSubPage dispatches all 8 pages to
//      renderSalesCustomPage, which reuses the standard toolbar,
//      filters/search, and row bindings; the accounting dispatch is
//      untouched.
//
// The behavioural checks run the real sales helpers extracted from
// crm-app.js (the table-grouping pattern) with stubbed surroundings,
// against the real seed-data/seed.json fixture; the wiring checks are
// source assertions.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const crmAppSrc = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
const crmCss = fs.readFileSync(path.join(root, "src/app/erp/crm.css"), "utf8");
const seed = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "seed.json"), "utf8"));

const QUOTES = seed["sales:quotes-and-proposals"];
const ORDERS = seed["sales:sales-orders"];
const RENEWALS = seed["sales:renewals-and-retainers"];
const BILLING = seed["sales:billing-runs"];
const ECOM = seed["sales:e-commerce-orders"];
const POS = seed["sales:point-of-sale"];
const ESIGN = seed["sales:e-signatures-and-contracts"];
const FORECAST = seed["sales:sales-forecasting"];

function sliceBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start !== -1, "could not find '" + startMarker + "' in crm-app.js");
  const end = src.indexOf(endMarker, start);
  assert.ok(end !== -1, "could not find '" + endMarker + "' after '" + startMarker + "' in crm-app.js");
  return src.slice(start, end);
}

function count(hay, needle) { return hay.split(needle).length - 1; }

function loadSales() {
  const src = sliceBetween(crmAppSrc, "function salesIdx(sd, label) {", "/* ---- end of extractable sales helpers ---- */");
  const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const moneyFmt = (n, fmt) => {
    const dec = fmt === "2" ? 2 : 0;
    return "$" + Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
  };
  const fmtDate = (iso) => String(iso || "");
  const chipFor = (db, value) => '<span class="chip">' + esc(value) + "</span>";
  const cellText = (cell) => {
    if (typeof cell !== "string" || cell.charAt(0) !== "@") return String(cell == null ? "" : cell);
    const parts = cell.slice(1).split(":");
    if (parts[0] === "sb") return "Linked " + parts[3];
    return "Company " + parts[1];
  };
  const rowActionsHtml = (id) => '<button type="button" data-seed-row-edit="' + esc(id) + '">Edit</button>';
  const schemaFor = (dbKey) => {
    const sd = seed[dbKey];
    if (!sd) return [];
    return sd.cols.map((c, i) => ({
      id: "c" + i, label: c[0],
      type: c[1] === "chip" ? "status" : (c[1] || "text"),
      seedIdx: i, dbKey,
    }));
  };
  // The test's "today" for the derived Expired status on quotes; the
  // body builders take today as a parameter, this stub mirrors the
  // same rule for the Status cell itself.
  let todayStub = "2026-12-11";
  const renderSeedCellForCol = (sd, col, row) => {
    const cell = row[col.seedIdx + 1];
    if (typeof cell === "string" && cell.charAt(0) === "@") return '<span class="rel-chips">' + esc(cellText(cell)) + "</span>";
    if (col.type === "money") return '<span class="money">' + moneyFmt(cell) + "</span>";
    if (col.type === "date") return fmtDate(cell);
    if (col.type === "status") {
      let v = String(cell == null ? "" : cell);
      if (col.dbKey === "sales:quotes-and-proposals" && (v === "Sent" || v === "Draft")) {
        const validIdx = sd.cols.findIndex((c) => c[0] === "Valid until");
        const valid = validIdx >= 0 ? String(row[validIdx + 1] || "") : "";
        if (valid && valid < todayStub) v = "Expired";
      }
      return chipFor(null, v);
    }
    return esc(cell == null ? "" : String(cell));
  };
  const choiceCellButton = (dbKey, colId, colType, label, rowId, inner) => inner;
  const recurDueRetainers = () => [{ id: "rn1" }, { id: "rn2" }];
  const factory = new Function(
    "esc", "moneyFmt", "fmtDate", "chipFor", "cellText", "rowActionsHtml",
    "schemaFor", "renderSeedCellForCol", "choiceCellButton", "recurDueRetainers",
    src + "\nreturn { salesIdx, salesVal, salesNum, salesSum, salesCountBy, salesDaysBetween, salesDueText, " +
    "salesQuoteStatus, salesQuoteSummary, salesOrderSummary, salesRenewalBucket, salesRenewalSummary, " +
    "salesBillingSummary, salesPosSummary, salesEsignSummary, salesForecastSummary, salesSortRows, " +
    "salesSortFor, salesStatHtml, salesStatsHtml, salesSortTh, " +
    "salesQuotesBodyHtml, salesOrdersBodyHtml, salesRenewalsBodyHtml, salesBillingBodyHtml, " +
    "salesEcomBodyHtml, salesPosBodyHtml, salesEsignBodyHtml, salesForecastBodyHtml, " +
    "SALES_CUSTOM_PAGES, SALES_SORT_DEFAULT };"
  );
  const fns = factory(esc, moneyFmt, fmtDate, chipFor, cellText, rowActionsHtml,
    schemaFor, renderSeedCellForCol, choiceCellButton, recurDueRetainers);
  return { ...fns, setToday: (t) => { todayStub = t; } };
}

const TODAY = "2026-12-11";

test("quotes summary: totals and status splits match the fixture", () => {
  const g = loadSales();
  const s = g.salesQuoteSummary(QUOTES.rows, QUOTES, TODAY);
  assert.equal(s.count, 9);
  assert.equal(s.total, 83247);
  assert.equal(s.accepted, 75606);
  assert.equal(s.acceptedCount, 6);
  assert.equal(s.sent, 2714);
  assert.equal(s.sentCount, 1);
  assert.equal(s.draft, 3600);
  assert.equal(s.declined, 1327);
  assert.equal(s.expired, 0);
  assert.equal(s.expiredCount, 0);
});

test("quotes: a Sent quote past its Valid until date reads Expired", () => {
  const g = loadSales();
  assert.equal(g.salesQuoteStatus(QUOTES.rows[6], QUOTES, TODAY), "Sent", "Q-1051 is still open on Dec 11");
  assert.equal(g.salesQuoteStatus(QUOTES.rows[6], QUOTES, "2026-12-21"), "Expired");
  assert.equal(g.salesQuoteStatus(QUOTES.rows[0], QUOTES, "2026-12-21"), "Accepted", "Accepted is not an open status");
  const s = g.salesQuoteSummary(QUOTES.rows, QUOTES, "2026-12-21");
  assert.equal(s.expired, 2714);
  assert.equal(s.expiredCount, 1);
  assert.equal(s.sent, 0);
});

test("orders summary: total and fulfillment counts match the fixture", () => {
  const g = loadSales();
  const s = g.salesOrderSummary(ORDERS.rows, ORDERS, TODAY);
  assert.equal(s.count, 6);
  assert.equal(s.total, 75606);
  assert.deepEqual(s.byStatus, { "In production": 2, Delivered: 2, "Awaiting parts": 1, Confirmed: 1 });
  assert.equal(s.overdue, 0);
  assert.equal(g.salesOrderSummary(ORDERS.rows, ORDERS, "2026-12-21").overdue, 4, "four undelivered orders are past their date on Dec 21");
});

test("renewals: buckets surface what is due soon; monthly total matches", () => {
  const g = loadSales();
  assert.equal(g.salesRenewalBucket(RENEWALS.rows[0], RENEWALS, TODAY), "Due in 30 days", "Jan 5 is 25 days out");
  assert.equal(g.salesRenewalBucket(RENEWALS.rows[2], RENEWALS, TODAY), "Later", "Jan 12 is 32 days out");
  assert.equal(g.salesRenewalBucket(RENEWALS.rows[0], RENEWALS, "2027-01-05"), "Due now");
  assert.equal(g.salesRenewalBucket(RENEWALS.rows[0], RENEWALS, "2027-01-06"), "Due now", "a renewal date that has passed is due now");
  const overdueRow = ["rnX", "Test retainer", "@co:co2", 100, "2027-01-05", "Monthly", "Paused", "Entity 1", "", "No"];
  assert.equal(g.salesRenewalBucket(overdueRow, RENEWALS, TODAY), "Paused");
  const s = g.salesRenewalSummary(RENEWALS.rows, RENEWALS, TODAY);
  assert.equal(s.count, 8);
  assert.equal(s.monthly, 10255);
  assert.equal(s.dueNow, 0);
  assert.equal(s.due30, 2);
  assert.equal(s.due30Monthly, 2300);
  assert.equal(s.later, 6);
});

test("billing runs: seeded runs exist, and a run log sums correctly", () => {
  const g = loadSales();
  assert.equal(BILLING.rows.length, 4, "December retainer runs are seeded (Dec 12 sweep fix)");
  const empty = g.salesBillingSummary([], BILLING);
  assert.deepEqual(empty, { runs: 0, generated: 0, failed: 0, invoices: 0, billed: 0, charged: 0, unlinked: 0 });
  const runs = [
    ["brun1", "Maintenance retainer · 2027-01-05", "@sb:sales:renewals-and-retainers:rn1", "2027-01-05", "@sb:accounting:invoices-and-payments:in1", 800, "Generated", "Invoice left Sent for manual payment."],
    ["brun2", "Legal support retainer · 2027-01-09", "@sb:sales:renewals-and-retainers:rn2", "2027-01-09", "", 1500, "Failed", "no company set on the retainer"],
    ["brun3", "Maintenance retainer · 2027-02-05", "@sb:sales:renewals-and-retainers:rn1", "2027-02-05", "@sb:accounting:invoices-and-payments:in2", 800, "Generated", "Charged via Stripe (pi_1)."],
  ];
  const s = g.salesBillingSummary(runs, BILLING);
  assert.equal(s.runs, 3);
  assert.equal(s.generated, 2);
  assert.equal(s.failed, 1);
  assert.equal(s.invoices, 2);
  assert.equal(s.billed, 1600);
  assert.equal(s.charged, 1);
});

test("e-commerce, till, e-signatures, forecast summaries match the fixture", () => {
  const g = loadSales();
  assert.equal(g.salesSum(ECOM.rows, ECOM, "Total"), 10967);
  assert.deepEqual(g.salesCountBy(ECOM.rows, ECOM, "Status"), { Shipped: 2, Delivered: 4, Processing: 2 });
  const pos = g.salesPosSummary(POS.rows, POS);
  assert.equal(pos.sales, 8);
  assert.equal(pos.items, 23);
  assert.equal(pos.total, 1057);
  assert.deepEqual(pos.byRegister, [
    { register: "Counter 1", sales: 6, items: 21, total: 601 },
    { register: "Counter 2", sales: 2, items: 2, total: 456 },
  ]);
  assert.deepEqual(g.salesEsignSummary(ESIGN.rows, ESIGN), { total: 8, signed: 3, awaiting: 5, sent: 0, waiting: 5, draft: 0, viewed: 0, declined: 0, expired: 0 });
  const fc = g.salesForecastSummary(FORECAST.rows, FORECAST);
  assert.equal(fc.months, 8);
  assert.equal(fc.total, 620105);
  assert.equal(fc.weighted, 347362);
  assert.equal(fc.deals, 101);
  assert.equal(fc.max, 266200);
});

test("due text reads like a sales list, not a raw date", () => {
  const g = loadSales();
  assert.equal(g.salesDueText("2026-12-20", TODAY), "Due in 9 days");
  assert.equal(g.salesDueText("2026-12-11", TODAY), "Due today");
  assert.equal(g.salesDueText("2026-12-12", TODAY), "Due tomorrow");
  assert.equal(g.salesDueText("2026-12-06", TODAY), "5 days overdue");
  assert.equal(g.salesDueText("", TODAY), "No date");
});

test("sorting puts the right row first per page", () => {
  const g = loadSales();
  assert.equal(g.salesSortRows(QUOTES.rows, QUOTES, { label: "Total", dir: "desc" })[0][0], "q5", "biggest quote first");
  assert.equal(g.salesSortRows(QUOTES.rows, QUOTES, { label: "Valid until", dir: "asc" })[0][0], "q8", "earliest expiry first");
  assert.equal(g.salesSortRows(RENEWALS.rows, RENEWALS, { label: "Renews", dir: "asc" })[0][0], "rn1", "soonest renewal first");
  assert.equal(g.salesSortRows(ORDERS.rows, ORDERS, { label: "Delivery due", dir: "asc" })[0][0], "so2", "earliest delivery first");
  assert.equal(g.salesSortRows(ECOM.rows, ECOM, { label: "Order", dir: "desc" })[0][0], "eo1", "newest order number first");
  assert.deepEqual(g.salesSortRows(QUOTES.rows, QUOTES, null).map((r) => r[0]), QUOTES.rows.map((r) => r[0]), "no sort keeps seed order");
  assert.equal(g.salesSortFor("sales:quotes-and-proposals").label, "Valid until", "quotes default to expiry order");
  assert.equal(g.salesSortFor("sales:renewals-and-retainers").label, "Renews", "renewals default to renewal order");
  assert.equal(g.salesSortFor("sales:sales-forecasting"), null, "forecast keeps chronological seed order");
});

test("quotes body: sales list with customer, amount, status, expiry, totals", () => {
  const g = loadSales();
  const html = g.salesQuotesBodyHtml("sales:quotes-and-proposals", QUOTES, QUOTES.rows, TODAY, g.salesSortFor("sales:quotes-and-proposals"));
  assert.ok(html.includes("Q-1048 Kitchen refresh add ons"), "quote title shows");
  assert.ok(html.includes("Company co1"), "customer resolves from the company link");
  assert.ok(html.includes("$83,247.00"), "total quoted shows");
  assert.ok(html.includes("$75,606.00"), "accepted total shows");
  assert.ok(html.includes("Accepted"), "status pill shows");
  assert.ok(html.includes("Due in 9 days"), "expiry reads as days away");
  assert.equal(count(html, "data-seed-open="), 9, "one row per quote");
  assert.ok(html.includes('data-sales-sort="Valid until"'), "headers sort");
  assert.ok(html.includes('data-seed-row-edit="q1"'), "row Edit action present");
});

test("orders body: customer, total, status, delivery at a glance", () => {
  const g = loadSales();
  const html = g.salesOrdersBodyHtml("sales:sales-orders", ORDERS, ORDERS.rows, TODAY, g.salesSortFor("sales:sales-orders"));
  assert.ok(html.includes("SO-1042"));
  assert.ok(html.includes("$75,606.00"));
  assert.ok(html.includes("Delivered"));
  assert.ok(html.includes("In production"));
  assert.equal(count(html, "data-seed-open="), 6);
});

test("renewals body: due-soon contracts come before later ones", () => {
  const g = loadSales();
  const html = g.salesRenewalsBodyHtml("sales:renewals-and-retainers", RENEWALS, RENEWALS.rows, TODAY, g.salesSortFor("sales:renewals-and-retainers"));
  assert.ok(html.includes("$10,255.00"), "monthly recurring total shows");
  assert.ok(html.includes("Due in 30 days"), "due-soon section exists");
  assert.ok(html.includes("Later"), "later section exists");
  assert.ok(html.indexOf("Maintenance retainer") < html.indexOf("Paper delivery retainer"), "Jan 5 renewal lists before Jan 12");
  assert.equal(count(html, "data-seed-open="), 8);
});

test("billing body: empty state still offers a run, and runs show date, invoice, amount, status", () => {
  const g = loadSales();
  const empty = g.salesBillingBodyHtml("sales:billing-runs", BILLING, [], TODAY, g.salesSortFor("sales:billing-runs"));
  assert.ok(empty.includes("No billing runs yet"), "empty state explains the page");
  assert.ok(empty.includes('id="recurRunBtn"'), "Run billing now button present with no runs");
  assert.ok(empty.includes("2 due"), "button shows how many retainers are due");
  const runs = [
    ["brun1", "Maintenance retainer · 2027-01-05", "@sb:sales:renewals-and-retainers:rn1", "2027-01-05", "@sb:accounting:invoices-and-payments:in1", 800, "Generated", "Invoice left Sent for manual payment."],
  ];
  const html = g.salesBillingBodyHtml("sales:billing-runs", BILLING, runs, TODAY, g.salesSortFor("sales:billing-runs"));
  assert.ok(html.includes("2027-01-05"));
  assert.ok(html.includes("$800.00"));
  assert.ok(html.includes("Generated"));
  assert.equal(count(html, "data-seed-open="), 1);
});

test("e-commerce body: same shape as sales orders, with totals", () => {
  const g = loadSales();
  const html = g.salesEcomBodyHtml("sales:e-commerce-orders", ECOM, ECOM.rows, TODAY, g.salesSortFor("sales:e-commerce-orders"));
  assert.ok(html.includes("#8841"));
  assert.ok(html.includes("Jenny Curran"));
  assert.ok(html.includes("$10,967.00"));
  assert.equal(count(html, "data-seed-open="), 8);
});

test("point of sale body: register takings, then the till list", () => {
  const g = loadSales();
  const html = g.salesPosBodyHtml("sales:point-of-sale", POS, POS.rows, TODAY, g.salesSortFor("sales:point-of-sale"));
  assert.ok(html.includes("$1,057.00"), "takings total shows");
  assert.ok(html.includes("Counter 1"));
  assert.ok(html.includes("$601.00"), "Counter 1 takings show");
  assert.ok(html.includes("$456.00"), "Counter 2 takings show");
  assert.ok(html.includes("POS-2214"));
  assert.equal(count(html, "data-seed-open="), 8);
});

test("e-signatures body: waiting contracts list before signed ones", () => {
  const g = loadSales();
  const html = g.salesEsignBodyHtml("sales:e-signatures-and-contracts", ESIGN, ESIGN.rows, TODAY, g.salesSortFor("sales:e-signatures-and-contracts"));
  assert.ok(html.includes("Master services agreement"));
  assert.ok(html.includes("Waiting for signature"), "waiting section exists");
  assert.ok(html.indexOf("Waiting for signature") < html.indexOf("Signed · 3"), "waiting lists before signed");
  assert.ok(html.indexOf("Catering agreement") < html.indexOf("Master services agreement"), "an awaiting contract lists before a signed one");
  assert.equal(count(html, "data-seed-open="), 8);
});

test("forecast body: revenue by month as bars and a grid, not a flat table", () => {
  const g = loadSales();
  const html = g.salesForecastBodyHtml("sales:sales-forecasting", FORECAST, FORECAST.rows, TODAY, null);
  assert.ok(html.includes("June 2027"));
  assert.ok(html.includes("width:100%"), "the biggest month fills the bar");
  assert.ok(html.includes("$620,105.00"), "total forecast shows");
  assert.ok(html.includes("$347,362.00"), "total weighted shows");
  assert.ok(html.includes("December 2026"));
  assert.equal(count(html, "data-seed-open="), 8, "the grid still opens each month's record");
});

test("wiring: renderSubPage dispatches all 8 pages to the custom renderer", () => {
  const g = loadSales();
  assert.deepEqual(Object.keys(g.SALES_CUSTOM_PAGES).sort(), [
    "sales:billing-runs",
    "sales:e-commerce-orders",
    "sales:e-signatures-and-contracts",
    "sales:point-of-sale",
    "sales:quotes-and-proposals",
    "sales:renewals-and-retainers",
    "sales:sales-forecasting",
    "sales:sales-orders",
  ]);
  assert.ok(crmAppSrc.includes('CUSTOM PAGES — SALES (Dec 11, 2026)'), "sales section header present");
  assert.ok(crmAppSrc.includes('if (SALES_CUSTOM_PAGES[dbKey]) { renderSalesCustomPage(dbKey); return; }'), "dispatch block present");
  assert.ok(crmAppSrc.includes("function renderSalesCustomPage(dbKey)"), "renderer present");
  assert.ok(crmAppSrc.includes("function bindSalesSort(dbKey)"), "sort binding present");
  const renderer = crmAppSrc.slice(crmAppSrc.indexOf("function renderSalesCustomPage(dbKey)"), crmAppSrc.indexOf("function bindSalesSort(dbKey)"));
  assert.ok(renderer.includes("seedVisibleRows(dbKey, sd)"), "renderer reuses search/filters/entity scope");
  assert.ok(renderer.includes("seedToolbarHtml(dbKey, rows.length, sd.rows.length, null, true)"), "renderer uses the custom toolbar without generic view chrome (Dec 12 sweep)");
  assert.ok(!renderer.includes("viewBar(null)"), "renderer drops the generic view bar (Dec 12 sweep)");
  assert.ok(renderer.includes("bindSeedPageEvents(dbKey, sd, view)"), "renderer reuses row drawer/edit/delete bindings");
  assert.ok(renderer.includes("salesSortRows(rows, sd, sort)"), "renderer applies the page sort");
  assert.ok(crmAppSrc.includes('data-sales-sort="'), "sortable headers exist");
});

test("wiring: the accounting dispatch and reports are untouched", () => {
  assert.ok(crmAppSrc.includes('if (state.module === "accounting" && ACCT_REPORTS[state.sub]) { renderAcctReport(state.sub); return; }'), "accounting report dispatch intact");
  assert.ok(crmAppSrc.includes("function renderAcctReport(kind)"), "account report renderer intact");
  assert.ok(crmAppSrc.includes('var ACCT_REPORTS = { "general-ledger": 1, "trial-balance": 1, "profit-and-loss": 1, "balance-sheet": 1, "cash-flow": 1, "bank-reconciliation": 1, "bank-feeds": 1, "ap-aging": 1 };'), "accounting report set intact");
});

test("sales CSS: stat tiles, sortable headers, due flags exist", () => {
  for (const cls of [".sales-stats", ".sales-stat", ".sales-stat-val", ".sales-sec", ".sales-sortable", ".sales-due", ".sales-due-over"]) {
    assert.ok(crmCss.includes(cls), "missing CSS " + cls);
  }
});

test("billing runs: seeded Completed runs count as billed with no linked invoice", () => {
  const g = loadSales();
  const s = g.salesBillingSummary(BILLING.rows, BILLING);
  assert.equal(s.runs, 4);
  assert.equal(s.generated, 3, "the three seeded Completed runs count");
  assert.equal(s.billed, 3250, "800 + 1500 + 950");
  assert.equal(s.invoices, 0);
  assert.equal(s.unlinked, 3, "completed runs carry no linked invoice and say so");
  const html = g.salesBillingBodyHtml("sales:billing-runs", BILLING, BILLING.rows, TODAY, g.salesSortFor("sales:billing-runs"));
  assert.ok(html.includes("due now"), "the button counts retainers due today or earlier");
  assert.ok(html.includes("no linked invoice"), "the missing invoice link is named");
});

test("quote lines: all 14 seeded quotes reconcile lines to subtotal, tax, and total", () => {
  const custom = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "custom-columns.json"), "utf8"));
  const agency = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "verticals", "agency.json"), "utf8"));
  const restaurants = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "verticals", "restaurants.json"), "utf8"));
  const quotes = [...QUOTES.rows, ...agency.seedRows["sales:quotes-and-proposals"], ...restaurants.seedRows["sales:quotes-and-proposals"]];
  const lines = [
    ...seed["sales:quote-lines"].rows,
    ...agency.seedRows["sales:quote-lines"],
    ...restaurants.seedRows["sales:quote-lines"],
  ];
  const values = {
    qty: { ...custom.values["sales:quote-lines"].qty, ...agency.customValues["sales:quote-lines"].qty, ...restaurants.customValues["sales:quote-lines"].qty },
    unitprice: { ...custom.values["sales:quote-lines"].unitprice, ...agency.customValues["sales:quote-lines"].unitprice, ...restaurants.customValues["sales:quote-lines"].unitprice },
    linetotal: { ...custom.values["sales:quote-lines"].linetotal, ...agency.customValues["sales:quote-lines"].linetotal, ...restaurants.customValues["sales:quote-lines"].linetotal },
  };
  assert.equal(quotes.length, 14);
  for (const q of quotes) {
    const mine = lines.filter((l) => l[2] === "@sb:sales:quotes-and-proposals:" + q[0]);
    assert.ok(mine.length > 0, q[1] + " has quote lines");
    let subtotal = 0;
    for (const l of mine) {
      assert.equal(values.linetotal[l[0]], values.qty[l[0]] * values.unitprice[l[0]], l[1] + " line total is qty times unit price");
      subtotal += values.linetotal[l[0]];
    }
    assert.equal(subtotal, q[5], q[1] + " lines sum to the subtotal");
    assert.equal(q[5] + q[6], q[7], q[1] + " subtotal plus tax is the total");
  }
});

test("quotes body: Expired card names the open statuses it counts", () => {
  const g = loadSales();
  const html = g.salesQuotesBodyHtml("sales:quotes-and-proposals", QUOTES, QUOTES.rows, "2026-12-13", g.salesSortFor("sales:quotes-and-proposals"));
  assert.ok(html.includes("Sent or Draft past their valid date"));
});
