// Custom accounting pages tests (Dec 11, 2026).
//
// The 12 accounting lists render as accounting layouts (a grouped chart,
// registers, a bank statement, a budget grid, tax by period) instead of
// the generic Notion-style table. These tests run the real renderers
// sliced out of crm-app.js (the table-grouping pattern) against the
// seeded fixture, in two shapes: the healthy seed (Entity 1 active) and
// the simulated live install (books stranded on deleted Entity 1,
// Demo / Entity 8 active, zero-opening Demo chart copy), where the
// pages must read through the repaired books exactly like the reports.
//
// The behavioural checks assert the columns and totals each page shows:
// chart group subtotals and current balances, journal debit/credit
// totals, invoice and bill totals (including the AP aging anchor of
// 5 open bills and $8,450 owed), the budget grid's monthly budget vs
// journal actuals, the statement's running balances, and the tax
// estimate. The wiring checks are source assertions.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const seed = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "seed.json"), "utf8"));
const crm = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "crm.json"), "utf8"));
const customColumns = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "custom-columns.json"), "utf8"));
const subpages = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "subpages.json"), "utf8"));
const clientJs = fs.readFileSync(path.join(root, "src", "app", "erp", "crm-app.js"), "utf8");
const clientCss = fs.readFileSync(path.join(root, "src", "app", "erp", "crm.css"), "utf8");

function sliceFn(src, name) {
  const start = src.indexOf("function " + name + "(");
  assert.ok(start >= 0, "client function " + name + " is missing");
  const brace = src.indexOf("{", start);
  let depth = 0;
  let i = brace;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  assert.ok(depth === 0, "client function " + name + " has unbalanced braces");
  return src.slice(start, i + 1);
}

const SLICE_FNS = [
  "esc", "fmtDate", "moneyFmt", "numberFmt",
  "parseRel", "cellText", "findRec", "seedRow",
  "seedCellRaw", "seedCustomValue", "seedValueForCol",
  "matchFilter", "applyFilters", "orderSchema", "schemaFor", "colById",
  "colAccessRule", "colCanView", "colCanEdit",
  "q2cDerivedStatusFor", "q2cDerivedStatus", "q2cTaxRate",
  "seedRowVisible", "entityTagOf", "canAccessEntity", "allowedEntities",
  "seedVisibleRows",
  "acctEntityOfCoa", "acctEntityOfEntry", "acctCoa", "acctEntries", "acctLines",
  "acctHomeEntityFor", "acctStrandedEntries", "acctStrandedEntryCount",
  "acctEntriesRepaired", "acctRepairHomeEntity", "acctLinesRepaired",
  "acctCoaRepaired", "acctReportCoaForEntity", "acctSynthEntries",
  "acctOrphanLineCount", "acctEntryById", "acctMoney", "acctMonthLabel",
  "acctPeriodLabel", "acctCoaForEntity", "acctBankCoaId", "acctCodeId",
];

const SECTION_START = "/* ================= CUSTOM PAGES - ACCOUNTING (Dec 11, 2026)";
const SECTION_END = "/* ================= END CUSTOM PAGES - ACCOUNTING (Dec 11, 2026)";

const SUBS = {};
subpages.accounting.forEach((s) => {
  const key = s.key || s.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  SUBS[key] = s;
});

const ENTITIES_LIVE = [
  { id: "ent2", tag: "Entity 2", status: "Active", legalName: "Business Process Improvement Consultant" },
  { id: "ent5", tag: "Entity 5", status: "Active", legalName: "Murphy Bed Plans" },
  { id: "ent6", tag: "Entity 6", status: "Active", legalName: "Actus ERP" },
  { id: "ent7", tag: "Entity 7", status: "Active", legalName: "Brendan Steele Paddle Company" },
  { id: "ent8", tag: "Entity 8", status: "Demo", legalName: "Demo Company" },
];
const ENTITIES_HEALTHY = [
  { id: "ent1", tag: "Entity 1", status: "Active", legalName: "Demo Company" },
  ...ENTITIES_LIVE,
];

function loadCustomPages(seedData, activeEntity, entities) {
  const parts = SLICE_FNS.map((n) => sliceFn(clientJs, n));
  const s0 = clientJs.indexOf(SECTION_START);
  const s1 = clientJs.indexOf(SECTION_END);
  assert.ok(s0 !== -1 && s1 > s0, "custom accounting section is missing");
  parts.push(clientJs.slice(s0, s1));
  const prelude = [
    'var Q2C_TAX_RATE_DEFAULT = 7;',
    'var Q2C_QUOTES = "sales:quotes-and-proposals";',
    'var Q2C_INVOICES = "accounting:invoices-and-payments";',
    'var APB_BILLS = "accounting:vendor-bills";',
    'var ACCT_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];',
  ].join("\n");
  const src = prelude + "\n" + parts.join("\n") +
    "\nreturn { renderAcctCustomPage, acctBudgetMonths, acctTaxPeriodMonths, acctCurrentBalances, acctEntryTotals, acctTaxSalesByMonth, acctBudgetActuals };";
  const state = { activeEntity, sub: "", module: "accounting", query: "" };
  const pageInner = { innerHTML: "" };
  const calls = { binds: [], renders: 0, opens: [] };
  const seedDb = (moduleId, key) => {
    const sd = seedData[moduleId + ":" + key];
    return sd ? { cols: sd.cols, rows: sd.rows } : null;
  };
  const factory = new Function(
    "SEED", "SEED_CUSTOM_VALUES", "CUSTOM_COLS", "COL_LABELS", "FILTERS", "FOOTER_ON",
    "TODAY", "DBS", "CRM_REL", "state", "entityList", "entityAccessFor", "effectiveUserName",
    "findSub", "moduleById", "viewBar", "seedToolbarHtml", "activeView", "applyViewLimit",
    "bindSeedPageEvents", "rowActionsHtml", "chipFor", "ACCT", "renderPage", "openSeedRecord",
    "ICONS", "$", "document", "seedDb",
    // Column headers (Dec 11, 2026): schemaFor applies the stored column
    // order, and seedVisibleRows only searches columns the user can see.
    "COLUMN_ORDERS", "COLUMN_ACCESS", "currentUserRole", "previewFetch",
    src
  );
  const fns = factory(
    seedData, customColumns.values || {}, customColumns.columns || {}, {}, {}, {},
    "2026-12-11",
    { companies: { records: crm.companies.records }, contacts: { records: crm.contacts.records }, deals: { records: crm.deals.records } },
    { co: "companies", ct: "contacts", dl: "deals" },
    state,
    () => entities,
    () => ({ allowed: entities.map((e) => e.tag) }),
    () => "Brendan Steele",
    (moduleId, key) => SUBS[key] || null,
    () => ({ label: "Accounting" }),
    () => "",
    () => "",
    () => ({ id: "v1" }),
    (rows) => rows,
    (dbKey, sd, view) => { calls.binds.push(dbKey); },
    () => "",
    (db, value) => (value == null || String(value).trim() === "" ? "" : '<span class="chip">' + value + "</span>"),
    { glAccount: "ac1", recAccount: "Business checking", period: "2026-12", recPeriod: "2026-12" },
    () => { calls.renders += 1; },
    (moduleId, key, id) => { calls.opens.push(moduleId + ":" + key + ":" + id); },
    { table: "T", list: "L" },
    () => pageInner,
    { querySelectorAll: () => [] },
    seedDb,
    {}, {}, () => "",
    // A01: period-close panel loads through previewFetch; the
    // fixture is not previewing, so it behaves as fetch.
    (...args) => fetch(...args)
  );
  return {
    ...fns, state, pageInner, calls,
    render(sub) {
      state.sub = sub;
      pageInner.innerHTML = "";
      fns.renderAcctCustomPage(sub);
      return pageInner.innerHTML;
    },
  };
}

function count(hay, needle) { return hay.split(needle).length - 1; }
function stripTags(html) { return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(); }

const TWELVE = [
  "chart-of-accounts", "journal-entries", "journal-lines", "bank-accounts",
  "invoices-and-payments", "payments", "vendor-bills", "bill-payments",
  "expenses-and-receipts", "budgets-and-forecasting", "bank-transactions", "tax",
];

// The simulated live install: intact books stranded on deleted Entity 1,
// Demo (Entity 8) active, Demo chart copy with zero openings.
function liveSeed() {
  const copy = JSON.parse(JSON.stringify(seed));
  const coa = copy["accounting:chart-of-accounts"].rows;
  copy["accounting:chart-of-accounts"].rows = [
    ...coa,
    ...coa.map((c) => [c[0] + "-ent8", c[1], c[2], c[3], 0, "Entity 8"]),
  ];
  return copy;
}

// --- Wiring ---------------------------------------------------------------

test("all 12 pages are registered in one dispatch block, ahead of the generic fall-through", () => {
  assert.ok(clientJs.includes('var ACCT_CUSTOM_PAGES = { "chart-of-accounts": 1'), "ACCT_CUSTOM_PAGES map is present");
  for (const sub of TWELVE) assert.ok(clientJs.includes('"' + sub + '": 1'), sub + " is in ACCT_CUSTOM_PAGES");
  const disp = clientJs.indexOf('ACCT_CUSTOM_PAGES[state.sub]');
  assert.ok(disp !== -1, "renderSubPage dispatches on ACCT_CUSTOM_PAGES");
  const reports = clientJs.indexOf('ACCT_REPORTS[state.sub]');
  assert.ok(reports !== -1 && reports < disp, "the custom dispatch sits after the report dispatch");
  assert.ok(clientJs.includes("function renderAcctCustomPage(sub)"), "renderAcctCustomPage exists");
  const start = clientJs.indexOf(SECTION_START);
  const end = clientJs.indexOf(SECTION_END);
  assert.ok(start !== -1 && end > start, "the renderers live in one delimited section");
  const section = clientJs.slice(start, end);
  for (const sub of TWELVE) assert.ok(section.includes(sub), sub + " renderer is in the section");
});

test("the 9 already-custom report pages are untouched", () => {
  const reports = ["general-ledger", "trial-balance", "profit-and-loss", "balance-sheet", "cash-flow", "bank-reconciliation", "bank-feeds", "ap-aging"];
  for (const r of reports) assert.ok(!clientJs.includes('"' + r + '": 1', clientJs.indexOf("ACCT_CUSTOM_PAGES")), r + " must not be in ACCT_CUSTOM_PAGES");
  assert.ok(clientJs.includes('var ACCT_REPORTS = { "general-ledger": 1, "trial-balance": 1, "profit-and-loss": 1, "balance-sheet": 1, "cash-flow": 1, "bank-reconciliation": 1, "bank-feeds": 1, "ap-aging": 1 }'), "ACCT_REPORTS is unchanged");
  assert.ok(clientJs.includes("function renderAcctReport(kind)"), "renderAcctReport is untouched");
});

test("custom accounting CSS: right-aligned money, group and subtotal rows", () => {
  assert.ok(clientCss.includes("table.db th.num, table.db td.num { text-align: right; }"), "num alignment");
  assert.ok(clientCss.includes("table.db tr.acct-group td"), "group header style");
  assert.ok(clientCss.includes("table.db tr.acct-subtotal td"), "subtotal style");
});

// --- Chart of accounts ----------------------------------------------------

test("chart of accounts: grouped by type with current balances, Demo reads the repaired chart", () => {
  const app = loadCustomPages(liveSeed(), "Entity 8", ENTITIES_LIVE);
  const html = app.render("chart-of-accounts");
  const text = stripTags(html);
  // All 36 accounts, in the five type groups, with group counts.
  assert.ok(text.includes("Asset (9 accounts)"), "Asset group");
  assert.ok(text.includes("Liability (6 accounts)"), "Liability group");
  assert.ok(text.includes("Equity (3 accounts)"), "Equity group");
  assert.ok(text.includes("Income (3 accounts)"), "Income group");
  assert.ok(text.includes("Expense (15 accounts)"), "Expense group");
  assert.equal(count(html, "data-seed-open="), 36, "36 account rows");
  // Business checking: opening $28,450.00, current $45,103.50 (opening + net lines).
  const bc = html.indexOf("Business checking");
  assert.ok(bc !== -1);
  const bcRow = html.slice(bc, html.indexOf("</tr>", bc));
  assert.ok(bcRow.includes("$28,450.00"), "opening balance");
  assert.ok(bcRow.includes("$45,103.50"), "current balance");
  // The Demo chart copy carries the -ent8 id, and that is the id the
  // ledger drill-down hands to the general ledger.
  assert.ok(bcRow.includes('data-acct-ledger="ac1-ent8"'), "ledger drill-down");
  // Group subtotals: assets tie to the combined-report anchor.
  assert.ok(text.includes("Asset total"), "asset subtotal row");
  assert.ok(text.includes("$121,776.50"), "asset current total");
  assert.ok(text.includes("$20,130.00"), "liability current total");
  assert.ok(text.includes("$69,109.50"), "expense current total");
  // Search narrows the chart: "rent" matches Rent expense only.
  app.state.query = "rent";
  const searched = app.render("chart-of-accounts");
  assert.equal(count(searched, "data-seed-open="), 1, "search finds one account");
  assert.ok(searched.includes("Rent expense"), "Rent expense found");
});

test("chart of accounts on the healthy seed shows the same 36 accounts", () => {
  const app = loadCustomPages(seed, "Entity 1", ENTITIES_HEALTHY);
  const html = app.render("chart-of-accounts");
  assert.equal(count(html, "data-seed-open="), 36);
  assert.ok(stripTags(html).includes("$45,103.50"), "Business checking current balance");
});

// --- Journal entries / lines ----------------------------------------------

test("journal entries: a 31-row register with debit/credit totals, balanced, under Demo", () => {
  const app = loadCustomPages(liveSeed(), "Entity 8", ENTITIES_LIVE);
  const html = app.render("journal-entries");
  const text = stripTags(html);
  assert.equal(count(html, "data-seed-open="), 31, "31 entries under Demo");
  assert.ok(text.includes("31 journal entries"), "footer count");
  assert.ok(text.includes("Debits: $135,618.50"), "total debits");
  assert.ok(text.includes("Credits: $135,618.50"), "total credits");
  assert.equal(count(html, "Balanced"), 31, "every entry balances");
  assert.ok(!text.includes("Out of balance"), "no entry is out of balance");
  // JE-1042 (Dec 3, rent accrual): $1,250 debit, $1,250 credit.
  const je = html.indexOf("JE-1042");
  assert.ok(je !== -1);
  const row = html.slice(html.lastIndexOf("<tr", je), html.indexOf("</tr>", je));
  assert.ok(row.includes("$1,250.00"), "JE-1042 amounts");
  assert.ok(row.includes("Accrue December rent"), "JE-1042 memo");
  assert.ok(row.includes("Dec 3"), "JE-1042 date");
});

test("journal entries: when the entry rows are lost, the register shows the 31 synthesized entries", () => {
  const orphan = JSON.parse(JSON.stringify(seed));
  orphan["accounting:journal-entries"].rows = [];
  const app = loadCustomPages(orphan, "Entity 1", ENTITIES_HEALTHY);
  const html = app.render("journal-entries");
  assert.equal(count(html, "data-seed-open="), 31, "31 synthesized entries");
  assert.ok(stripTags(html).includes("Debits: $135,618.50"), "synthesized totals hold");
});

test("journal lines: the 63-line audit trail, chronological, debits equal credits", () => {
  const app = loadCustomPages(liveSeed(), "Entity 8", ENTITIES_LIVE);
  const html = app.render("journal-lines");
  const text = stripTags(html);
  assert.equal(count(html, "data-seed-open="), 63, "63 lines under Demo");
  assert.ok(text.includes("63 journal lines"), "footer count");
  assert.ok(text.includes("Debits: $135,618.50"), "total debits");
  assert.ok(text.includes("Credits: $135,618.50"), "total credits");
  // Chronological: the first line is the November client payment (JE-1035, Nov 3).
  const first = html.indexOf("JE-1035");
  assert.ok(first !== -1 && first < html.indexOf("JE-1042"), "Nov 3 line precedes Dec 3 lines");
  // Raw ids never show: the entry reads JE-1035 and the account reads its name.
  assert.ok(!html.includes(">je21<") && !html.includes(">ac1<"), "no bare ids in cells");
  assert.ok(text.includes("Business checking"), "account names resolve");
});

// --- Bank accounts ----------------------------------------------------------

test("bank accounts: balances with reconcile status and a link into reconciliation", () => {
  const app = loadCustomPages(seed, "Entity 1", ENTITIES_HEALTHY);
  const html = app.render("bank-accounts");
  const text = stripTags(html);
  assert.equal(count(html, "data-seed-open="), 8, "8 bank accounts");
  assert.ok(text.includes("Combined balance: $72,256.00"), "combined balance ties to book cash");
  assert.ok(text.includes("Business checking"), "checking shown");
  assert.ok(text.includes("$56,816.00"), "checking balance");
  assert.ok(text.includes("November 2026 · Reconciled"), "checking reconcile status");
  assert.ok(text.includes("Savings reserve"), "savings shown");
  assert.ok(text.includes("November 2026 · In review · off by $125.00"), "savings in-review difference");
  assert.ok(text.includes("Never reconciled"), "accounts with no reconciliation row say so");
  assert.ok(html.includes('data-acct-reconcile="Business checking"'), "reconcile link");
});

// --- Invoices, payments, bills ----------------------------------------------

test("invoices: number, customer, date, due date, amounts, status, with totals", () => {
  const app = loadCustomPages(seed, "Entity 1", ENTITIES_HEALTHY);
  const html = app.render("invoices-and-payments");
  const text = stripTags(html);
  assert.equal(count(html, "data-seed-open="), 6, "6 invoices");
  assert.ok(text.includes("Invoiced: $75,606.00"), "invoiced total");
  assert.ok(text.includes("Paid: $23,093.00"), "paid total");
  assert.ok(text.includes("Owed: $52,513.00"), "owed total");
  // INV-2214: Initech, dated Dec 20 from its journal entry, due Dec 20, $9,196 owed.
  const inv = html.indexOf("INV-2214");
  assert.ok(inv !== -1);
  const row = html.slice(inv, html.indexOf("</tr>", inv));
  assert.ok(row.includes("Initech"), "customer resolves from the company link");
  assert.ok(row.includes("Dec 20"), "date from the journal entry");
  assert.ok(row.includes("$13,696.00") && row.includes("$9,196.00"), "amount and balance due");
  // INV-2212 was sent, due Dec 3, and today is Dec 11: it reads Overdue.
  const overdue = html.indexOf("INV-2212");
  const orow = html.slice(overdue, html.indexOf("</tr>", overdue));
  assert.ok(orow.includes("Overdue"), "INV-2212 is Overdue");
});

test("payments: a register with customer and invoice, totalling $23,093 received", () => {
  const app = loadCustomPages(seed, "Entity 1", ENTITIES_HEALTHY);
  const html = app.render("payments");
  const text = stripTags(html);
  assert.equal(count(html, "data-seed-open="), 6, "6 payments");
  assert.ok(text.includes("Total received: $23,093.00"), "total received ties to the invoices paid total");
  const pay = html.indexOf("PAY-503");
  const row = html.slice(pay, html.indexOf("</tr>", pay));
  assert.ok(row.includes("INV-2213"), "invoice number");
  assert.ok(row.includes("$7,062.00"), "amount");
  assert.ok(row.includes("Bank transfer"), "method");
});

test("vendor bills: 5 open bills, $8,450 owed (the AP aging anchor)", () => {
  const app = loadCustomPages(seed, "Entity 1", ENTITIES_HEALTHY);
  const html = app.render("vendor-bills");
  const text = stripTags(html);
  assert.equal(count(html, "data-seed-open="), 6, "6 bills");
  assert.ok(text.includes("5 open bills of 6"), "open count");
  assert.ok(text.includes("Billed: $9,570.00"), "billed total");
  assert.ok(text.includes("Paid: $1,120.00"), "paid total");
  assert.ok(text.includes("Owed: $8,450.00"), "owed total matches AP aging");
  // BILL-303, unpaid since Oct 1 and due Oct 31: Overdue.
  const bill = html.indexOf("BILL-303");
  const row = html.slice(bill, html.indexOf("</tr>", bill));
  assert.ok(row.includes("Overdue"), "BILL-303 is Overdue");
  assert.ok(row.includes("$3,800.00"), "BILL-303 amount");
});

test("bill payments: a payments-out register totalling $1,120", () => {
  const app = loadCustomPages(seed, "Entity 1", ENTITIES_HEALTHY);
  const html = app.render("bill-payments");
  const text = stripTags(html);
  assert.equal(count(html, "data-seed-open="), 2, "2 bill payments");
  assert.ok(text.includes("Total paid out: $1,120.00"), "total paid out");
  const pay = html.indexOf("BPAY-501");
  const row = html.slice(pay, html.indexOf("</tr>", pay));
  assert.ok(row.includes("BILL-304"), "bill number");
  assert.ok(row.includes("$400.00"), "amount");
});

// --- Expenses -----------------------------------------------------------------

test("expenses: category, date, amount, receipt state and posted state", () => {
  const app = loadCustomPages(seed, "Entity 1", ENTITIES_HEALTHY);
  const html = app.render("expenses-and-receipts");
  const text = stripTags(html);
  assert.equal(count(html, "data-seed-open="), 4, "4 expenses");
  assert.ok(text.includes("Total: $1,157.00"), "total");
  assert.ok(text.includes("4 posted"), "all four have a journal entry");
  assert.equal(count(html, "No receipt on file"), 4, "no receipt is stored on any expense");
  const ex = html.indexOf("Pine boards x40");
  const row = html.slice(ex, html.indexOf("</tr>", ex));
  assert.ok(row.includes("Materials"), "category");
  assert.ok(row.includes("$860.00"), "amount");
  assert.ok(row.includes("Posted"), "posted state");
});

// --- Budgets --------------------------------------------------------------------

test("budgets: a grid of accounts by month with budget versus journal actuals", () => {
  const app = loadCustomPages(seed, "Entity 1", ENTITIES_HEALTHY);
  const html = app.render("budgets-and-forecasting");
  const text = stripTags(html);
  // Month columns run Oct 2026 to Dec 2027.
  for (const m of ["October 2026", "November 2026", "December 2026", "January 2027", "March 2027", "December 2027"]) {
    assert.ok(text.includes(m), "month column " + m);
  }
  // Materials Q4 $45,000 spread over 3 months: $15,000 in December, actual $860 from the journal.
  // (Money renders inside a span, so compare against the stripped row text.)
  const mat = html.indexOf(">Materials<");
  const matRow = stripTags(html.slice(mat, html.indexOf("</tr>", mat)));
  assert.ok(matRow.includes("Budget $15,000.00"), "Materials December budget");
  assert.ok(matRow.includes("Actual $860.00"), "Materials December actual from the journal");
  // Payroll January: $5,400 budget, $11,152.50 actual (the Jan 4 pay run).
  const pay = html.indexOf(">Payroll<");
  const payRow = stripTags(html.slice(pay, html.indexOf("</tr>", pay)));
  assert.ok(payRow.includes("Budget $5,400.00"), "Payroll January budget");
  assert.ok(payRow.includes("Actual $11,152.50"), "Payroll January actual");
  // Vehicle costs has no chart account, so no actual can be computed.
  const veh = html.indexOf("Vehicle costs");
  assert.ok(veh !== -1);
  const vehRow = html.slice(veh, html.indexOf("</tr>", veh));
  assert.ok(vehRow.includes("No chart account, so no actual"), "Vehicle costs actual is missing, stated plainly");
  // The stored budget rows stay visible below the grid, with their stored Actual figures.
  assert.ok(text.includes("Stored budgets"), "summary heading");
  assert.ok(text.includes("Materials, Q4"), "stored budget row");
  assert.ok(text.includes("$860.00"), "stored Materials Q4 actual matches the journal grid");
  assert.ok(text.includes("Still missing for a full budgeting feature"), "missing-feature note");
});

test("budget helpers: period spans expand to months", () => {
  const app = loadCustomPages(seed, "Entity 1", ENTITIES_HEALTHY);
  assert.deepEqual(app.acctBudgetMonths("Oct to Dec 2026"), ["2026-10", "2026-11", "2026-12"]);
  assert.deepEqual(app.acctBudgetMonths("Dec 2026"), ["2026-12"]);
  assert.deepEqual(app.acctBudgetMonths("Jan to Dec 2027").length, 12);
  assert.deepEqual(app.acctBudgetMonths("Jan 2027"), ["2027-01"]);
  assert.deepEqual(app.acctBudgetMonths("not a period"), []);
  const actuals = app.acctBudgetActuals();
  assert.equal(actuals["ac5|2026-12"], 860, "Materials December actual");
  assert.equal(actuals["ac5|2027-01"], 2400, "Materials January actual");
  assert.equal(actuals["ac29|2027-01"], 11152.5, "Payroll January actual");
  assert.equal(actuals["ac21|2026-11"], 1250, "Rent November actual");
});

// --- Bank transactions ----------------------------------------------------------

test("bank transactions: a statement with in/out, running balances and match status", () => {
  const app = loadCustomPages(seed, "Entity 1", ENTITIES_HEALTHY);
  const html = app.render("bank-transactions");
  const text = stripTags(html);
  assert.equal(count(html, "data-seed-open="), 16, "16 statement lines");
  assert.ok(text.includes("In: $31,718.00"), "total in");
  assert.ok(text.includes("Out: $3,647.00"), "total out");
  assert.ok(text.includes("2 unmatched"), "unmatched count");
  // The last Business checking line (Dec 7, cheque 1041) ends at the account balance.
  const last = html.indexOf("Cheque 1041");
  const row = html.slice(last, html.indexOf("</tr>", last));
  assert.ok(row.includes("$56,816.00"), "running balance ends at the account balance");
  assert.ok(row.includes("Unmatched"), "cheque is unmatched");
  // The Nov 3 client payment links to its journal entry, JE-1035.
  const first = html.indexOf("Client payment received");
  const firstRow = html.slice(first, html.indexOf("</tr>", first));
  assert.ok(firstRow.includes("JE-1035"), "journal entry link");
  assert.ok(firstRow.includes('data-acct-je="je21"'), "journal entry button");
  // The Savings reserve interest line is its own account group.
  assert.ok(text.includes("Savings reserve"), "savings group");
});

test("bank transactions: searching never moves the running balances", () => {
  const app = loadCustomPages(seed, "Entity 1", ENTITIES_HEALTHY);
  app.state.query = "cheque";
  const html = app.render("bank-transactions");
  assert.equal(count(html, "data-seed-open="), 1, "one line matches");
  assert.ok(html.includes("$56,816.00"), "the filtered line keeps its full-statement balance");
});

// --- Tax --------------------------------------------------------------------------

test("tax: filings by period with due dates, and the sales-tax estimate from invoices", () => {
  const app = loadCustomPages(seed, "Entity 1", ENTITIES_HEALTHY);
  const html = app.render("tax");
  const text = stripTags(html);
  assert.equal(count(html, "data-seed-open="), 8, "8 filings");
  assert.ok(text.includes("Taxable sales across all invoices: $75,606.00"), "taxable sales");
  assert.ok(text.includes("estimated sales tax at the stored rates: $5,292.42"), "estimated tax at 7%");
  // December 2026 carries all six invoices, so its estimate is the full $5,292.42.
  const dec = html.indexOf("December 2026");
  const decBlock = html.slice(dec, html.indexOf("January 2027", dec) === -1 ? undefined : html.indexOf("January 2027", dec));
  assert.ok(decBlock.includes("estimated sales tax collected $5,292.42"), "December estimate");
  // Filing due dates: the December sales-tax filing is due Jan 20, 2027, 40 days out.
  assert.ok(text.includes("Due in 40 days"), "due-in text");
  // November 2026 has no invoices, so its estimate is $0.
  const nov = html.indexOf("November 2026");
  const novBlock = html.slice(nov, html.indexOf("December 2026", nov));
  assert.ok(novBlock.includes("estimated sales tax collected $0.00"), "November estimate is zero");
  assert.ok(text.includes("Still missing for a full tax feature"), "missing-feature note");
});

test("tax helpers: period labels expand to months", () => {
  const app = loadCustomPages(seed, "Entity 1", ENTITIES_HEALTHY);
  assert.deepEqual(app.acctTaxPeriodMonths("November 2026"), ["2026-11"]);
  assert.deepEqual(app.acctTaxPeriodMonths("Q1 2027"), ["2027-01", "2027-02", "2027-03"]);
  assert.equal(app.acctTaxPeriodMonths("2026").length, 12);
  const sales = app.acctTaxSalesByMonth();
  assert.equal(sales["2026-12"].sales, 75606, "December taxable sales");
  assert.equal(sales["2026-12"].tax, 5292.42, "December estimated tax");
  assert.equal(sales["2026-11"], undefined, "no November sales");
});

// --- Shell behaviour -----------------------------------------------------------

test("every custom page keeps the toolbar bindings: bindSeedPageEvents runs", () => {
  const app = loadCustomPages(seed, "Entity 1", ENTITIES_HEALTHY);
  for (const sub of TWELVE) {
    app.calls.binds.length = 0;
    app.render(sub);
    assert.ok(app.calls.binds.length >= 1, sub + " binds its page events");
  }
});

test("empty databases still show the toolbar and the no-records placeholder", () => {
  const empty = JSON.parse(JSON.stringify(seed));
  empty["accounting:vendor-bills"].rows = [];
  const app = loadCustomPages(empty, "Entity 1", ENTITIES_HEALTHY);
  const html = app.render("vendor-bills");
  assert.ok(html.includes("No records yet"), "empty placeholder");
  assert.ok(app.calls.binds.length >= 1, "events still bind on the empty page");
});

test("a search with no match shows the no-records message, not an empty table", () => {
  const app = loadCustomPages(seed, "Entity 1", ENTITIES_HEALTHY);
  app.state.query = "zzz-no-such-invoice";
  const html = app.render("invoices-and-payments");
  assert.ok(html.includes("No records match"), "no-match message");
  assert.equal(count(html, "data-seed-open="), 0, "no rows shown");
});
