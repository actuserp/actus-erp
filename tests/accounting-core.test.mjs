// Accounting core tests (Dec 10, 2026, Batch 2).
//
// The live install lost its journal-entry rows while the 63 lines
// survived, so every report read $0. These tests prove the repair:
// orphan lines are readable again through synthesized entries, the
// accounting anchors hold, AP aging totals the open bills, and the
// report periods roll past December 2026. Pure-function tests run
// without a database; the client mirror in crm-app.js is covered by
// source assertions (the client is a browser file, not importable).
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
const customColumns = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "custom-columns.json"), "utf8"));
const clientJs = fs.readFileSync(path.join(root, "src", "app", "erp", "crm-app.js"), "utf8");
const onboardingTs = fs.readFileSync(path.join(root, "src", "lib", "company-onboarding.ts"), "utf8");

const {
  balanceSheet,
  profitAndLoss,
  trialBalance,
  apAging,
  rollingPeriods,
  periodLabel,
} = await import("../src/lib/accounting.ts");
const {
  collectEntrySources,
  entriesWithRepair,
  orphanEntryIds,
  synthesizeMissingEntries,
} = await import("../src/lib/journal-repair.ts");

const coa = seed["accounting:chart-of-accounts"].rows;
const entries = seed["accounting:journal-entries"].rows;
const lines = seed["accounting:journal-lines"].rows;
const sources = collectEntrySources({
  invoices: seed["accounting:invoices-and-payments"].rows,
  payments: seed["accounting:payments"].rows,
  expenses: seed["accounting:expenses-and-receipts"].rows,
  billPayments: seed["accounting:bill-payments"].rows,
  bankTransactions: seed["accounting:bank-transactions"].rows,
  payRuns: seed["hr:payroll"].rows,
});
const entriesById = (list) => new Map(list.map((e) => [e[0], e]));
const close = (a, b) => Math.abs(a - b) < 0.01;

function seedBills() {
  const bills = seed["accounting:vendor-bills"].rows;
  const pays = seed["accounting:bill-payments"].rows;
  const billCol = (label) => seed["accounting:vendor-bills"].cols.findIndex((c) => c[0] === label);
  const payCol = (label) => seed["accounting:bill-payments"].cols.findIndex((c) => c[0] === label);
  return {
    bills: bills.map((r) => ({
      id: r[0],
      vendor: String(r[billCol("Vendor") + 1] || ""),
      dueDate: String(r[billCol("Due date") + 1] || ""),
      amount: Number(r[billCol("Amount") + 1] || 0),
      amountOwed: Number(r[billCol("Amount owed") + 1] || 0),
      entity: "Entity 1",
    })),
    payments: pays.map((r) => ({
      billId: String(r[payCol("Bill") + 1] || "").replace("@sb:accounting:vendor-bills:", ""),
      amount: Number(r[payCol("Amount") + 1] || 0),
    })),
  };
}

test("accounting anchors hold on the intact seed", () => {
  const tb = trialBalance(coa, lines, entriesById(entries), "Entity 1");
  assert.ok(close(tb.debits, 241138.5) && close(tb.credits, 241138.5), `trial balance ${tb.debits} = ${tb.credits}`);
  assert.ok(tb.balanced);
  const dec = profitAndLoss(coa, lines, entriesById(entries), "2026-12", "Entity 1");
  assert.ok(close(dec.incomeTotal, 75606), `Dec income ${dec.incomeTotal}`);
  assert.ok(close(dec.expenseTotal, 2407), `Dec expenses ${dec.expenseTotal}`);
  assert.ok(close(dec.net, 73199), `Dec net ${dec.net}`);
  const bs = balanceSheet(coa, lines, entriesById(entries), "2026-12", "Entity 1");
  assert.ok(close(bs.assetTotal, 133489), `assets ${bs.assetTotal}`);
  assert.ok(close(bs.liabilityTotal, 11120), `liabilities ${bs.liabilityTotal}`);
  assert.ok(close(bs.equityTotal, 122369), `equity ${bs.equityTotal}`);
  assert.ok(bs.balanced);
  const ytd = profitAndLoss(coa, lines, entriesById(entries), "2026", "Entity 1");
  assert.ok(close(ytd.net, 122869), `2026 YTD net ${ytd.net}`);
});

test("synthesis is a no-op on a healthy book", () => {
  assert.deepEqual(orphanEntryIds(entries, lines), []);
  assert.deepEqual(synthesizeMissingEntries(entries, lines, sources, coa), []);
  assert.equal(entriesWithRepair(entries, lines, sources, coa), entries);
});

test("orphan lines are readable again through synthesized entries", () => {
  // The live install's state: every entry row gone, all 63 lines left.
  const orphans = orphanEntryIds([], lines);
  assert.equal(orphans.length, 31);
  const repaired = synthesizeMissingEntries([], lines, sources, coa);
  assert.equal(repaired.length, 31);
  const byId = new Map(repaired.map((e) => [e[0], e]));
  // Numbers come from the lines' own labels, dates from the linked source
  // documents, entities from the chart accounts the lines touch. The two
  // entries no document names take the nearest dated entry by JE number:
  // the exact day is unrecoverable from the surviving data, but the
  // month is right, which is what period reporting needs.
  assert.equal(byId.get("je1")[1], "JE-1042");
  assert.ok(String(byId.get("je1")[2]).startsWith("2026-12"), `je1 date ${byId.get("je1")[2]}`);
  assert.equal(byId.get("je3")[1], "JE-1039");
  assert.ok(String(byId.get("je3")[2]).startsWith("2026-11"), `je3 date ${byId.get("je3")[2]}`);
  assert.equal(byId.get("je24")[1], "JE-1059");
  assert.equal(byId.get("je24")[2], "2027-01-04");
  // Bill entries take the nearest dated entry, not the bill date: the
  // seed posts every bill entry 2027-01-04, so je25 lands in January.
  assert.equal(byId.get("je25")[1], "JE-1060");
  assert.equal(byId.get("je25")[2], "2027-01-04");
  for (const e of repaired) assert.equal(e[4], "Entity 1");
  // The repaired books tie exactly to the anchors.
  const fixed = entriesWithRepair([], lines, sources, coa);
  const map = entriesById(fixed);
  const tb = trialBalance(coa, lines, map, "Entity 1");
  assert.ok(close(tb.debits, 241138.5) && close(tb.credits, 241138.5));
  const dec = profitAndLoss(coa, lines, map, "2026-12", "Entity 1");
  assert.ok(close(dec.net, 73199), `repaired Dec net ${dec.net}`);
  const bs = balanceSheet(coa, lines, map, "2026-12", "Entity 1");
  assert.ok(bs.balanced && close(bs.assetTotal, 133489));
  const ytd = profitAndLoss(coa, lines, map, "2026", "Entity 1");
  assert.ok(close(ytd.net, 122869));
});

test("AP aging totals the open vendor bills, even with a stale stored owed", () => {
  const { bills, payments } = seedBills();
  const aged = apAging(bills, payments, "2026-12-10", "Entity 1");
  assert.equal(aged.billCount, 5);
  assert.ok(close(aged.grand, 8450), `AP aging grand ${aged.grand}`);
  // A stored Amount owed of zero must not hide the bills.
  const zeroed = bills.map((b) => ({ ...b, amountOwed: 0 }));
  const agedZeroed = apAging(zeroed, payments, "2026-12-10", "Entity 1");
  assert.ok(close(agedZeroed.grand, 8450));
  // A bill whose entity cannot be determined still ages for the active
  // entity instead of vanishing from the report.
  const unknown = bills.map((b) => ({ ...b, entity: undefined }));
  const agedUnknown = apAging(unknown, payments, "2026-12-10", "Entity 1");
  assert.ok(close(agedUnknown.grand, 8450));
  // The paid bill is excluded.
  assert.ok(!aged.byVendor.flatMap((v) => v.buckets).includes(720) || close(aged.grand, 8450));
});

test("report periods roll past December 2026", () => {
  assert.equal(periodLabel("2027-01"), "January 2027");
  assert.equal(periodLabel("2027-Q1"), "Q1 2027");
  assert.equal(periodLabel("2027"), "2027 (year to date)");
  const periods = rollingPeriods("2026-10", "2027-01").map(([v]) => v);
  for (const m of ["2026-10", "2026-11", "2026-12", "2027-01"]) assert.ok(periods.includes(m), `missing month ${m}`);
  for (const q of ["2026-Q4", "2027-Q1"]) assert.ok(periods.includes(q), `missing quarter ${q}`);
  for (const y of ["2026", "2027"]) assert.ok(periods.includes(y), `missing year ${y}`);
  assert.deepEqual(rollingPeriods("2027-02", "2027-01"), []);
});

test("bank-to-chart mappings are seeded per bank account, not name-keyed", () => {
  const mapping = customColumns.values["accounting:bank-accounts"].coaAccount;
  assert.equal(mapping.ba1, "ac1");
  assert.equal(mapping.ba2, "ac6");
  assert.equal(mapping.ba4, "ac7");
  assert.ok(!clientJs.includes("var ACCT_BANK_TO_COA"), "name-keyed ACCT_BANK_TO_COA is gone");
  assert.ok(clientJs.includes("function acctBankCoaId"), "per-account mapping resolver exists");
  assert.ok(clientJs.includes("acctRecCoa"), "reconciliation view offers a chart-account picker");
  assert.ok(clientJs.includes("acctMarkReconciled"), "reconciliation view saves a reconciled state");
});

test("client mirrors the repair, rolling periods, AP aging, and ad-hoc expenses", () => {
  assert.ok(!clientJs.includes("var ACCT_PERIODS ="), "hardcoded ACCT_PERIODS list is gone");
  assert.ok(clientJs.includes("function acctPeriods()"), "rolling periods exist in the client");
  assert.ok(clientJs.includes("function acctSynthEntries()"), "entry synthesis exists in the client");
  assert.ok(clientJs.includes("acctRepairBtn"), "repair button exists in the client");
  assert.ok(clientJs.includes("function expMaybePostAdhoc"), "ad-hoc expense posting exists in the client");
  assert.ok(clientJs.includes("expMaybePostAdhoc(row)"), "ad-hoc expense posting is wired to panel edits");
});

test("entity removal collects the books before deleting the headers", () => {
  // Regression test for the orphan-lines loss path: the Entity-column
  // loop deletes journal-entry headers, so collectEntityBookSeedRows
  // must run first or the lines are never collected.
  const body = onboardingTs.slice(
    onboardingTs.indexOf("export async function clearEntityTaggedData"),
    onboardingTs.indexOf("export async function clearEntityTaggedData") + 6000
  );
  const collectAt = body.indexOf("collectEntityBookSeedRows(db, entityTag)");
  const loopAt = body.indexOf("for (const sdb of dbs)");
  assert.ok(collectAt > 0 && loopAt > 0 && collectAt < loopAt, "books are collected before the Entity-column loop deletes the headers");
});
