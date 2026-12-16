// Collect items 8, 9, 9b (Dec 16, 2026): Accounting Reports cards,
// combined multi-select businesses and locations, and server-side
// entity and location permission enforcement.
//
// The anchors must not move: trial balance $241,138.50, December
// P&L net $73,199, December balance sheet assets $133,489, and the
// 2026 year-to-date net $122,869 all read the same through the new
// reports computation as through the native accounting reports.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const seed = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "seed.json"), "utf8"));
const subpages = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "subpages.json"), "utf8"));
const clientJs = fs.readFileSync(path.join(root, "src", "app", "erp", "crm-app.js"), "utf8");
const routeTs = fs.readFileSync(
  path.join(root, "src", "app", "api", "accounting", "reports", "route.ts"), "utf8");
const migration = fs.readFileSync(
  path.join(root, "supabase", "migrations", "0035_accounting_reports_locations.sql"), "utf8");

const { trialBalance, profitAndLoss, balanceSheet } = await import("../src/lib/accounting.ts");
const reports = await import("../src/lib/accounting-reports.ts");
const { planSweepRepair } = await import("../src/lib/data-repair.ts");
const { BACKUP_TABLES, validateBackup, BACKUP_VERSION } = await import("../src/lib/backup.ts");

const close = (a, b) => Math.abs(a - b) < 0.01;
const cell = (dbKey, row, label) => {
  const idx = seed[dbKey].cols.findIndex((c) => c[0] === label);
  return idx >= 0 ? row[idx + 1] : undefined;
};
const text = (v) => (v == null ? "" : String(v));
const money = (v) => (typeof v === "number" ? v : 0);

function seedInput(extra = {}) {
  const invoices = seed["accounting:invoices-and-payments"].rows.map((r) => ({
    id: r[0],
    amount: money(cell("accounting:invoices-and-payments", r, "Amount")),
    owed: money(cell("accounting:invoices-and-payments", r, "Amount owed")),
    dueDate: text(cell("accounting:invoices-and-payments", r, "Due date")),
    status: text(cell("accounting:invoices-and-payments", r, "Status")),
    location: text(cell("accounting:invoices-and-payments", r, "Location")),
    entity: text(cell("accounting:invoices-and-payments", r, "Entity")) || "Entity 1",
    journalEntry: text(cell("accounting:invoices-and-payments", r, "Journal entry")),
  }));
  const bills = seed["accounting:vendor-bills"].rows.map((r) => ({
    id: r[0],
    vendor: text(cell("accounting:vendor-bills", r, "Vendor")),
    date: text(cell("accounting:vendor-bills", r, "Date")),
    dueDate: text(cell("accounting:vendor-bills", r, "Due date")),
    amount: money(cell("accounting:vendor-bills", r, "Amount")),
    owed: money(cell("accounting:vendor-bills", r, "Amount owed")),
    location: text(cell("accounting:vendor-bills", r, "Location")),
    entity: text(cell("accounting:vendor-bills", r, "Entity")) || "Entity 1",
    journalEntry: text(cell("accounting:vendor-bills", r, "Journal entry")),
  }));
  return {
    coa: seed["accounting:chart-of-accounts"].rows.map((r) => ({
      id: r[0], name: r[1], code: r[2], type: r[3], balance: money(r[4]), entity: r[5] || "Entity 1",
    })),
    entries: seed["accounting:journal-entries"].rows.map((r) => ({
      id: r[0], date: r[2], entity: r[4] || "Entity 1", location: r[5] || "",
    })),
    lines: seed["accounting:journal-lines"].rows.map((r) => ({
      id: r[0], entry: r[2], account: r[3], debit: money(r[4]), credit: money(r[5]),
    })),
    invoices,
    bills,
    billPayments: seed["accounting:bill-payments"].rows.map((r) => ({
      billId: text(cell("accounting:bill-payments", r, "Bill")).replace("@sb:accounting:vendor-bills:", ""),
      amount: money(cell("accounting:bill-payments", r, "Amount")),
      entity: "Entity 1",
      journalEntry: text(cell("accounting:bill-payments", r, "Journal entry")),
    })),
    expenses: seed["accounting:expenses-and-receipts"].rows.map((r) => ({
      id: r[0],
      category: text(cell("accounting:expenses-and-receipts", r, "Category")),
      amount: money(cell("accounting:expenses-and-receipts", r, "Amount")),
      date: text(cell("accounting:expenses-and-receipts", r, "Date")),
      location: text(cell("accounting:expenses-and-receipts", r, "Location")),
      entity: text(cell("accounting:expenses-and-receipts", r, "Entity")) || "Entity 1",
      journalEntry: text(cell("accounting:expenses-and-receipts", r, "Journal entry")),
    })),
    payments: seed["accounting:payments"].rows.map((r) => ({
      invoiceId: text(cell("accounting:payments", r, "Invoice")).replace("@sb:accounting:invoices-and-payments:", ""),
      amount: money(cell("accounting:payments", r, "Amount")),
      entity: "Entity 1",
      journalEntry: text(cell("accounting:payments", r, "Journal entry")),
    })),
    entities: [{ tag: "Entity 1", legalName: "Demo Company" }],
    locations: [
      { id: "loc-entity-1-fort-mill", entity: "Entity 1", name: "Fort Mill", status: "Active" },
      { id: "loc-entity-1-remote", entity: "Entity 1", name: "Remote", status: "Active" },
    ],
    scope: { entities: ["Entity 1"], locationKeys: null, isAdmin: true },
    from: "2026-12-01",
    to: "2026-12-31",
    ...extra,
  };
}

/* A second business with its own small books, for multi-select and
   permission checks. Income 10,000, expenses 4,000 in December. */
function withSecondEntity(input) {
  input.entities = [...input.entities, { tag: "Entity 2", legalName: "Second Company" }];
  input.coa = [...input.coa,
    { id: "b-cash", name: "Business checking", code: "1000", type: "Asset", balance: 0, entity: "Entity 2" },
    { id: "b-inc", name: "Sales", code: "4000", type: "Income", balance: 0, entity: "Entity 2" },
    { id: "b-exp", name: "Rent expense", code: "5200", type: "Expense", balance: 0, entity: "Entity 2" },
    { id: "b-eq", name: "Owner equity", code: "3000", type: "Equity", balance: 0, entity: "Entity 2" },
  ];
  input.entries = [...input.entries,
    { id: "b-je1", date: "2026-12-10", entity: "Entity 2", location: "North" },
    { id: "b-je2", date: "2026-12-11", entity: "Entity 2", location: "North" },
  ];
  input.lines = [...input.lines,
    { id: "b-jl1", entry: "b-je1", account: "b-cash", debit: 10000, credit: 0 },
    { id: "b-jl2", entry: "b-je1", account: "b-inc", debit: 0, credit: 10000 },
    { id: "b-jl3", entry: "b-je2", account: "b-exp", debit: 4000, credit: 0 },
    { id: "b-jl4", entry: "b-je2", account: "b-cash", debit: 0, credit: 4000 },
  ];
  input.locations = [...input.locations,
    { id: "loc-entity-2-north", entity: "Entity 2", name: "North", status: "Active" }];
  return input;
}

test("anchors unchanged through the new reports computation", () => {
  const coa = seed["accounting:chart-of-accounts"].rows;
  const entries = seed["accounting:journal-entries"].rows;
  const lines = seed["accounting:journal-lines"].rows;
  const byId = new Map(entries.map((e) => [e[0], e]));
  const tb = trialBalance(coa, lines, byId, "Entity 1");
  assert.ok(close(tb.debits, 241138.5) && close(tb.credits, 241138.5), "trial balance anchor");
  assert.ok(close(profitAndLoss(coa, lines, byId, "2026-12", "Entity 1").net, 73199), "Dec net anchor");
  assert.ok(close(balanceSheet(coa, lines, byId, "2026-12", "Entity 1").assetTotal, 133489), "BS anchor");

  const dec = reports.computeAccountingReports(seedInput());
  assert.ok(close(dec.profitLoss.incomeTotal, 75606), `Dec income ${dec.profitLoss.incomeTotal}`);
  assert.ok(close(dec.profitLoss.expenseTotal, 2407), `Dec expenses ${dec.profitLoss.expenseTotal}`);
  assert.ok(close(dec.profitLoss.net, 73199), `Dec net ${dec.profitLoss.net}`);
  assert.ok(close(dec.balanceSheet.assets, 133489), `BS assets ${dec.balanceSheet.assets}`);
  assert.ok(close(dec.balanceSheet.liabilities, 11120), `BS liabilities ${dec.balanceSheet.liabilities}`);
  assert.ok(dec.balanceSheet.balanced, "balance sheet balances");
  const total = dec.columns.find((c) => c.kind === "total");
  assert.ok(close(total.net, 73199) && close(total.assets, 133489), "total column anchors");

  const ytd = reports.computeAccountingReports(seedInput({ from: "2026-01-01", to: "2026-12-31" }));
  assert.ok(close(ytd.profitLoss.net, 122869), `YTD net ${ytd.profitLoss.net}`);
});

test("report cards carry trend, cash flow, AP, AR, and categories", () => {
  const dec = reports.computeAccountingReports(seedInput());
  const decTrend = dec.trend.find((t) => t.month === "2026-12");
  assert.ok(decTrend && close(decTrend.income, 75606) && close(decTrend.expenses, 2407), "trend December");
  assert.ok(dec.cashFlow.operatingIn > 0, "cash in reads from journal cash lines");
  assert.ok(close(dec.apAging.grand, 8450), `AP owed ${dec.apAging.grand}`);
  assert.equal(dec.apAging.billCount, 5);
  assert.ok(dec.arInvoices.owed > 0 && dec.arInvoices.count > 0, "AR owed reads open invoices");
  assert.ok(dec.expensesByCategory.length > 0, "expense categories present");
  assert.deepEqual(
    reports.REPORT_CARDS.map((c) => c.id),
    ["income-expenses", "profit-loss", "balance-sheet", "cash-flow", "ap-aging", "ar-invoices", "expenses-by-category"]);
});

test("multi-select businesses: columns per business and location, total adds up", () => {
  const input = withSecondEntity(seedInput({
    scope: { entities: ["Entity 1", "Entity 2"], locationKeys: null, isAdmin: true },
  }));
  const both = reports.computeAccountingReports(input);
  const e1 = both.columns.find((c) => c.kind === "entity" && c.entity === "Entity 1");
  const e2 = both.columns.find((c) => c.kind === "entity" && c.entity === "Entity 2");
  const total = both.columns.find((c) => c.kind === "total");
  assert.ok(close(e1.net, 73199), `Entity 1 net ${e1.net}`);
  assert.ok(close(e2.net, 6000), `Entity 2 net ${e2.net}`);
  assert.ok(close(total.net, 79199), `combined net ${total.net}`);
  const locationCols = both.columns.filter((c) => c.kind === "location");
  assert.ok(locationCols.some((c) => c.locationName === "Fort Mill"));
  assert.ok(locationCols.some((c) => c.locationName === "Remote"));
  assert.ok(locationCols.some((c) => c.locationName === "North" && c.entity === "Entity 2"));
  const locationNet = locationCols.reduce((s, c) => s + c.net, 0);
  assert.ok(close(locationNet, total.net), `location columns ${locationNet} add to total ${total.net}`);
  const locationAssets = locationCols.reduce((s, c) => s + c.assets, 0);
  assert.ok(close(locationAssets, total.assets), "location assets add to total assets");

  const onlySecond = reports.computeAccountingReports(withSecondEntity(seedInput({
    scope: { entities: ["Entity 2"], locationKeys: null, isAdmin: false },
  })));
  const onlyTotal = onlySecond.columns.find((c) => c.kind === "total");
  assert.ok(close(onlyTotal.net, 6000), "one business picked isolates its performance");
  assert.ok(!onlySecond.columns.some((c) => c.entity === "Entity 1"), "no Entity 1 column");
});

test("location filter isolates one location and excludes the rest", () => {
  const remote = reports.computeAccountingReports(seedInput({
    scope: { entities: ["Entity 1"], locationKeys: ["Entity 1::Remote"], isAdmin: false },
  }));
  const total = remote.columns.find((c) => c.kind === "total");
  assert.ok(close(total.income, 32802), `Remote December income ${total.income}`);
  assert.ok(close(total.expenses, 59), `Remote December expenses ${total.expenses}`);
  assert.ok(close(total.net, 32743), `Remote net ${total.net}`);
  const fortMill = reports.computeAccountingReports(seedInput({
    scope: { entities: ["Entity 1"], locationKeys: ["Entity 1::Fort Mill"], isAdmin: false },
  }));
  assert.ok(close(fortMill.columns.find((c) => c.kind === "total").income, 42804), "Fort Mill income");
});

test("permissions: one-entity user cannot reach another entity, totals exclude it", () => {
  const knownLocations = [
    { id: "l1", entity: "Entity 1", name: "Fort Mill", status: "Active" },
    { id: "l2", entity: "Entity 2", name: "North", status: "Active" },
  ];
  const base = {
    role: "Staff",
    callerEntities: ["Entity 1"],
    allEntities: ["Entity 1", "Entity 2"],
    grants: [],
    knownLocations,
  };
  const scope = reports.resolveReportScope(base);
  assert.deepEqual(scope.entities, ["Entity 1"], "combined report only includes the permitted business");
  assert.throws(
    () => reports.resolveReportScope({ ...base, requestedEntities: ["Entity 1", "Entity 2"] }),
    (err) => err.status === 403,
    "asking for an unpermitted business is a 403");
  assert.throws(
    () => reports.resolveReportScope({ ...base, requestedLocationKeys: ["Entity 2::North"] }),
    (err) => err.status === 403,
    "asking for another business location is a 403");

  const computed = reports.computeAccountingReports(withSecondEntity(seedInput({ scope })));
  const total = computed.columns.find((c) => c.kind === "total");
  assert.ok(close(total.net, 73199), `restricted total ${total.net} excludes Entity 2`);
  assert.ok(!JSON.stringify(computed.columns).includes("Second Company"), "no other business named");

  const adminScope = reports.resolveReportScope({ ...base, role: "Admin", callerEntities: ["Entity 1"] });
  assert.deepEqual(adminScope.entities, ["Entity 1", "Entity 2"], "admin sees every business");
  const ownerScope = reports.resolveReportScope({ ...base, role: "Owner", callerEntities: [] });
  assert.deepEqual(ownerScope.entities, ["Entity 1", "Entity 2"], "owner sees every business");
});

test("permissions: location grants narrow the scope and block other locations", () => {
  const knownLocations = [
    { id: "l1", entity: "Entity 1", name: "Fort Mill", status: "Active" },
    { id: "l2", entity: "Entity 1", name: "Remote", status: "Active" },
  ];
  const base = {
    role: "Staff",
    callerEntities: ["Entity 1"],
    allEntities: ["Entity 1"],
    grants: [{ entity: "Entity 1", locationName: "Fort Mill" }],
    knownLocations,
  };
  const scope = reports.resolveReportScope(base);
  assert.deepEqual(scope.locationKeys, ["Entity 1::Fort Mill"], "grant narrows to the named location");
  assert.throws(
    () => reports.resolveReportScope({ ...base, requestedLocationKeys: ["Entity 1::Remote"] }),
    (err) => err.status === 403,
    "asking for an ungranted location is a 403");
  const computed = reports.computeAccountingReports(seedInput({ scope }));
  const total = computed.columns.find((c) => c.kind === "total");
  assert.ok(close(total.income, 42804), `granted-location income ${total.income} excludes Remote and opening`);
  const available = reports.permittedLocations({
    scope, knownLocations, seenNames: [{ entity: "Entity 1", name: "Remote" }],
  });
  assert.deepEqual(available.map((l) => l.name), ["Fort Mill"], "filter list names only granted locations");
});

/* In-memory stand-in for the three migration 0035 tables, matching
   the SQL shapes the lib issues. */
function fakeDb() {
  const locations = [];
  const grants = [];
  const layouts = new Map();
  const prepare = (sql) => ({
    all: async () => {
      if (sql.includes("FROM accounting_locations")) return locations.slice();
      if (sql.includes("FROM location_access_grants")) return grants.slice();
      return [];
    },
    get: async (entity, userKey) => {
      if (sql.includes("FROM accounting_report_layouts")) {
        const hit = layouts.get(entity + "|" + userKey);
        return hit ? { layout_json: hit } : undefined;
      }
      return undefined;
    },
    run: async (...params) => {
      if (sql.startsWith("INSERT INTO accounting_locations")) {
        const [id, entity, name] = params;
        if (!locations.some((l) => l.entity === entity && l.name === name)) {
          locations.push({ id, entity, name, status: "Active" });
        }
      } else if (sql.startsWith("DELETE FROM location_access_grants")) {
        const [entity, userKey] = params;
        for (let i = grants.length - 1; i >= 0; i--) {
          if (grants[i].entity === entity && grants[i].user_key === userKey) grants.splice(i, 1);
        }
      } else if (sql.startsWith("INSERT INTO location_access_grants")) {
        const [entity, userKey, name] = params;
        if (!grants.some((g) => g.entity === entity && g.user_key === userKey && g.location_name === name)) {
          grants.push({ entity, user_key: userKey, location_name: name });
        }
      } else if (sql.startsWith("INSERT INTO accounting_report_layouts")) {
        layouts.set(params[0] + "|" + params[1], params[2]);
      }
      return { changes: 1 };
    },
  });
  return { prepare, exec: async () => {}, _locations: locations, _grants: grants };
}

test("layout persistence: per user and per business, add remove swap", async () => {
  const db = fakeDb();
  let layout = await reports.getReportLayout(db, { entity: "Entity 1", userKey: "a@example.com" });
  assert.equal(layout.cards.length, 7);
  assert.ok(layout.cards.every((c) => c.visible), "default layout shows every card");
  layout = reports.moveReportCard(layout, "cash-flow", -1);
  layout = reports.setReportCardVisible(layout, "ap-aging", false);
  await reports.saveReportLayout(db, { entity: "Entity 1", userKey: "a@example.com", layout });
  const readBack = await reports.getReportLayout(db, { entity: "Entity 1", userKey: "a@example.com" });
  assert.deepEqual(readBack, reports.normalizeReportLayout(layout), "layout round-trips");
  assert.equal(readBack.cards.find((c) => c.id === "ap-aging").visible, false, "removed card stays removed");
  const cashIdx = readBack.cards.findIndex((c) => c.id === "cash-flow");
  assert.equal(readBack.cards[cashIdx + 1].id, "balance-sheet", "swap moved cash flow earlier");
  const otherUser = await reports.getReportLayout(db, { entity: "Entity 1", userKey: "b@example.com" });
  assert.ok(otherUser.cards.every((c) => c.visible), "another user keeps the default layout");
  const otherBusiness = await reports.getReportLayout(db, { entity: "Entity 2", userKey: "a@example.com" });
  assert.ok(otherBusiness.cards.every((c) => c.visible), "another business keeps the default layout");
  const cleaned = reports.normalizeReportLayout({ cards: [{ id: "bogus", visible: true }, { id: "cash-flow", visible: false }] });
  assert.equal(cleaned.cards.length, 7, "unknown cards drop and missing cards return");
  assert.equal(cleaned.cards[0].id, "cash-flow");
});

test("locations and grants storage: Demo seed is idempotent", async () => {
  const db = fakeDb();
  assert.deepEqual(await reports.missingDemoLocations(db, "Entity 1"), ["Fort Mill", "Remote"]);
  assert.deepEqual(await reports.ensureDemoLocations(db, "Entity 1"), ["Fort Mill", "Remote"]);
  assert.deepEqual(await reports.ensureDemoLocations(db, "Entity 1"), [], "second seed adds nothing");
  assert.deepEqual(await reports.missingDemoLocations(db, "Entity 1"), []);
  const added = await reports.createAccountingLocation(db, { entity: "Entity 1", name: "Charlotte" });
  assert.equal(added.name, "Charlotte");
  await reports.setLocationGrants(db, { entity: "Entity 1", userKey: "Staff Person", locationNames: ["Fort Mill"] });
  assert.deepEqual(
    await reports.listLocationGrants(db, ["staff person"]),
    [{ entity: "Entity 1", locationName: "Fort Mill" }]);
  await reports.setLocationGrants(db, { entity: "Entity 1", userKey: "staff person", locationNames: [] });
  assert.deepEqual(await reports.listLocationGrants(db, ["staff person"]), [], "empty list removes the restriction");
});

test("doctor preview names the journal Location column, second preview empty", () => {
  const entitiesTable = {
    cols: seed["users:entities"].cols,
    rows: new Map(seed["users:entities"].rows.map((r) => [r[0], r.slice()])),
  };
  const journalCols = seed["accounting:journal-entries"].cols
    .filter((c) => c[0] !== "Location");
  const journalRows = new Map(seed["accounting:journal-entries"].rows.map((r) => [r[0], r.slice(0, 5)]));
  const tables = new Map([
    ["users:entities", entitiesTable],
    ["accounting:journal-entries", { cols: journalCols, rows: journalRows }],
  ]);
  const plan = planSweepRepair(tables, new Map());
  assert.ok(
    plan.accountingRepairItems.some((i) => i.includes("Location column")),
    `preview names the column: ${plan.accountingRepairItems.join(" | ")}`);
  assert.ok(plan.colUpdates.some((c) => c.dbKey === "accounting:journal-entries"));
  const upgraded = new Map([
    ["users:entities", entitiesTable],
    ["accounting:journal-entries", {
      cols: seed["accounting:journal-entries"].cols,
      rows: new Map(seed["accounting:journal-entries"].rows.map((r) => [r[0], r.slice()])),
    }],
  ]);
  const again = planSweepRepair(upgraded, new Map());
  assert.deepEqual(again.accountingRepairItems, [], "second preview empty for this item");
});

test("migration 0035 is idempotent and seeds Demo locations", () => {
  for (const table of ["accounting_locations", "location_access_grants", "accounting_report_layouts"]) {
    assert.ok(migration.includes("CREATE TABLE IF NOT EXISTS " + table), table);
    assert.ok(BACKUP_TABLES[table], table + " is in the backup spec");
  }
  assert.ok(migration.includes("'Fort Mill'") && migration.includes("'Remote'"), "Demo locations seeded");
  assert.ok(migration.includes("ON CONFLICT (entity, name) DO NOTHING"), "seed insert is idempotent");
});

test("old backups without the new tables still validate", () => {
  const tables = {};
  for (const name of Object.keys(BACKUP_TABLES)) tables[name] = [];
  delete tables.accounting_locations;
  delete tables.location_access_grants;
  delete tables.accounting_report_layouts;
  const result = validateBackup({
    kind: "actus-backup", version: BACKUP_VERSION,
    exportedAt: "2026-12-16T00:00:00.000Z", tables,
  });
  assert.ok(result.ok, JSON.stringify(result.errors));
  assert.deepEqual(result.data.tables.accounting_locations, []);
});

test("wiring: Reports sub-tab, SVG cards, server-enforced route, plain copy", () => {
  const entry = subpages.accounting.find((s) => s.key === "reports");
  assert.ok(entry && entry.label === "Reports", "Reports sub-tab under Accounting");
  assert.ok(clientJs.includes('dbKey === "accounting:reports"'), "dispatches to the Reports page");
  assert.ok(clientJs.includes("function renderAccountingReports()"));
  assert.ok(clientJs.includes("acctReportsBarsSvg") && clientJs.includes("<svg"), "own SVG charts");
  assert.ok(clientJs.includes("data-acct-card-move") && clientJs.includes("data-acct-card-remove") &&
    clientJs.includes("data-acct-card-add"), "add, remove, and swap controls");
  assert.ok(routeTs.includes("resolveReportScope"), "route resolves scope on the server");
  assert.ok(routeTs.includes("CompanyAccessError") && routeTs.includes("403"), "unpermitted picks are 403");
  assert.ok(routeTs.includes("personalUserKey(session)"), "layout key comes from the session");
  const start = clientJs.indexOf("Accounting Reports and combined reports (collect items 8, 9,");
  const end = clientJs.indexOf("End multi-entity (Part 3)", start);
  const section = clientJs.slice(start, end);
  assert.ok(!section.includes("—") && !section.includes("–"), "no em or en dashes in new copy");
  for (const name of ["QuickBooks", "Xero", "NetSuite", "Sage", "FreshBooks"]) {
    assert.ok(!section.includes(name), "no competitor name " + name);
    assert.ok(!routeTs.includes(name), "no competitor name in route " + name);
  }
  assert.deepEqual(
    seed["accounting:journal-entries"].cols.map((c) => c[0]),
    ["Entry", "Date", "Memo", "Entity", "Location"],
    "journal entries carry a Location column");
});
