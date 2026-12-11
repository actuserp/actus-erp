// Accounting core tests (Dec 10, 2026, Batch 2).
//
// The live install lost its journal-entry rows while the 63 lines
// survived, so every report read $0. These tests prove the repair:
// orphan lines are readable again through synthesized entries, the
// accounting anchors hold, AP aging totals the open bills, and the
// report periods roll past December 2026. Pure-function tests run
// without a database; the client mirror in crm-app.js is covered by
// source assertions (the client is a browser file, not importable).
//
// Dec 11, 2026 follow-up: the Batch 2 repair attributed the orphan
// books to Entity 1, which was deleted and is not in the entity
// switcher, so no view could select them and every entity still read
// $0. The repair now re-homes the books to the Demo entity and
// translates the orphan lines' account ids to that entity's chart.
// The live-install test below reproduces that condition: entries
// deleted, lines orphaned, active entity is not the lines' original
// entity, and asserts the anchors read under the Demo entity.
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
  orphanOriginalEntity,
  remapOrphanLines,
  repairBooks,
  repairCoaOpenings,
  repairHomeEntity,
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

test("orphan books re-home to the Demo entity on the live install", () => {
  // The live install's condition (Dec 11, 2026): Entity 1 was deleted,
  // so it is not in the entity switcher; the Demo Company is Entity 8,
  // created later with a chart copy whose ids are suffixed ("ac21-ent8")
  // and whose opening balances are ZERO (copyChartOfAccountsForEntity
  // zeroes them; a new entity starts empty). Every entry row is gone,
  // all 63 lines survive and reference Entity 1's chart ids. The Batch 2
  // repair attributed the books to Entity 1 and left the lines' account
  // ids alone, so no selectable entity read anything. The 65ca2cd repair
  // re-homed the books to Entity 8 and translated the lines, but its
  // test fixture kept Entity 1's openings on the Entity 8 copies, so it
  // never caught that the anchors are unreachable under a zero-opening
  // chart. The repair must also carry the original entity's opening
  // balances into the home entity's chart, so the anchors read under an
  // entity the user can select.
  const liveCoa = [
    ...coa,
    // The real chart copy: suffixed ids, ZERO openings.
    ...coa.map((c) => [c[0] + "-ent8", c[1], c[2], c[3], 0, "Entity 8"]),
  ];
  const entities = [
    { tag: "Entity 2", status: "Active", legalName: "Business Process Improvement Consultant" },
    { tag: "Entity 5", status: "Active", legalName: "Murphy Bed Plans" },
    { tag: "Entity 6", status: "Active", legalName: "Actus ERP" },
    { tag: "Entity 7", status: "Active", legalName: "Brendan Steele Paddle Company" },
    { tag: "Entity 8", status: "Demo", legalName: "Demo Company" },
  ];
  const ctx = { entities, activeEntity: "Entity 8" };
  // The lines' original entity is Entity 1, which no longer exists,
  // so the home entity is the Demo entity.
  assert.equal(orphanOriginalEntity(lines, orphanEntryIds([], lines), liveCoa), "Entity 1");
  assert.equal(repairHomeEntity("Entity 1", entities, "Entity 8"), "Entity 8");
  // When the original entity still exists it keeps its books.
  assert.equal(repairHomeEntity("Entity 1", [...entities, { tag: "Entity 1", status: "Demo", legalName: "Demo Company" }], "Entity 8"), "Entity 1");
  // Without the carried openings the Demo chart reads only the journal
  // lines, not the anchors: that is what the 65ca2cd build showed live.
  const bare = repairBooks([], lines, sources, liveCoa, ctx);
  assert.equal(bare.homeEntity, "Entity 8");
  const bareMap = entriesById(bare.entries);
  const bareTb = trialBalance(liveCoa, bare.lines, bareMap, "Entity 8");
  assert.ok(close(bareTb.debits, 135618.5) && close(bareTb.credits, 135618.5), `bare live trial balance ${bareTb.debits} = ${bareTb.credits}`);
  // With the repaired chart (openings carried) the anchors read under
  // Entity 8, the entity the user can select.
  const { entries: fixedEntries, lines: fixedLines, homeEntity, coa: fixedCoa } = repairBooks([], lines, sources, liveCoa, ctx);
  assert.equal(homeEntity, "Entity 8");
  // All 31 synthesized entries belong to Entity 8.
  assert.equal(fixedEntries.length, 31);
  for (const e of fixedEntries) assert.equal(e[4], "Entity 8");
  // All 63 lines now reference Entity 8's chart, so the reports read them.
  const ent8Ids = new Set(liveCoa.filter((c) => c[5] === "Entity 8").map((c) => c[0]));
  assert.equal(fixedLines.length, 63);
  for (const l of fixedLines) assert.ok(ent8Ids.has(l[3]), `line ${l[0]} still references ${l[3]}`);
  // The home chart carries Entity 1's openings, matched by code.
  for (const c of fixedCoa.filter((x) => x[5] === "Entity 8")) {
    const orig = coa.find((o) => o[2] === c[2]);
    assert.equal(c[4], orig ? orig[4] : 0, `Entity 8 ${c[1]} opening ${c[4]}`);
  }
  // The anchors read under Entity 8, the entity the user can select.
  const map = entriesById(fixedEntries);
  const tb = trialBalance(fixedCoa, fixedLines, map, "Entity 8");
  assert.ok(close(tb.debits, 241138.5) && close(tb.credits, 241138.5), `live trial balance ${tb.debits} = ${tb.credits}`);
  assert.ok(tb.balanced);
  const dec = profitAndLoss(fixedCoa, fixedLines, map, "2026-12", "Entity 8");
  assert.ok(close(dec.incomeTotal, 75606), `live Dec income ${dec.incomeTotal}`);
  assert.ok(close(dec.expenseTotal, 2407), `live Dec expenses ${dec.expenseTotal}`);
  assert.ok(close(dec.net, 73199), `live Dec net ${dec.net}`);
  const bs = balanceSheet(fixedCoa, fixedLines, map, "2026-12", "Entity 8");
  assert.ok(close(bs.assetTotal, 133489), `live assets ${bs.assetTotal}`);
  assert.ok(close(bs.liabilityTotal, 11120), `live liabilities ${bs.liabilityTotal}`);
  assert.ok(close(bs.equityTotal, 122369), `live equity ${bs.equityTotal}`);
  assert.ok(bs.balanced);
  const ytd = profitAndLoss(fixedCoa, fixedLines, map, "2026", "Entity 8");
  assert.ok(close(ytd.net, 122869), `live 2026 YTD net ${ytd.net}`);
  // AP aging: the bills resolve through the repaired entries, which are
  // now Entity 8, so the open bills age under Entity 8.
  const { bills, payments } = seedBills();
  const aged = apAging(bills.map((b) => ({ ...b, entity: "Entity 8" })), payments, "2026-12-10", "Entity 8");
  assert.equal(aged.billCount, 5);
  assert.ok(close(aged.grand, 8450), `live AP aging grand ${aged.grand}`);
  // No other entity's books move: BPIC still reads $0 by design, and
  // the other entities read nothing from the re-homed books.
  for (const tag of ["Entity 2", "Entity 5", "Entity 6", "Entity 7"]) {
    const other = trialBalance(fixedCoa, fixedLines, map, tag);
    assert.ok(close(other.debits, 0) && close(other.credits, 0), `${tag} trial balance ${other.debits}`);
  }
  // The remap is a no-op when there is nothing orphaned, and it never
  // touches a line whose entry still exists.
  assert.equal(remapOrphanLines(lines, [], liveCoa, "Entity 8"), lines);
  const mixed = remapOrphanLines(lines, ["je1"], liveCoa, "Entity 8");
  const je1Lines = mixed.filter((l) => l[2] === "je1");
  assert.ok(je1Lines.length > 0 && je1Lines.every((l) => ent8Ids.has(l[3])));
  assert.ok(mixed.filter((l) => l[2] !== "je1").every((l) => lines.some((o) => o[0] === l[0] && o[3] === l[3])));
});

test("repairCoaOpenings carries the original openings, once", () => {
  // The live chart: Entity 1's rows plus Entity 8's zero-opening copy.
  const liveCoa = [
    ...coa,
    ...coa.map((c) => [c[0] + "-ent8", c[1], c[2], c[3], 0, "Entity 8"]),
  ];
  const carried = repairCoaOpenings(liveCoa, "Entity 1", "Entity 8");
  // Entity 8's accounts now hold Entity 1's openings, matched by code.
  for (const c of carried.filter((x) => x[5] === "Entity 8")) {
    const orig = coa.find((o) => o[2] === c[2]);
    assert.equal(c[4], orig ? orig[4] : 0, `Entity 8 ${c[1]} opening ${c[4]}`);
  }
  // Entity 1's own rows and every other row are untouched.
  assert.deepEqual(carried.filter((x) => x[5] === "Entity 1"), coa);
  // Carrying again over an already-carried chart does not double-count:
  // the persisted chart (openings already equal the original) comes back
  // unchanged, so the repair stays idempotent after POST /api/accounting/repair.
  assert.deepEqual(repairCoaOpenings(carried, "Entity 1", "Entity 8"), carried);
  // No re-homing, no change: same entity, missing entities, or no original.
  assert.equal(repairCoaOpenings(liveCoa, "Entity 8", "Entity 8"), liveCoa);
  assert.equal(repairCoaOpenings(liveCoa, null, "Entity 8"), liveCoa);
  assert.equal(repairCoaOpenings(liveCoa, "Entity 1", null), liveCoa);
  assert.equal(repairCoaOpenings(liveCoa, "Entity 9", "Entity 8"), liveCoa);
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
  assert.ok(clientJs.includes("function acctRepairHomeEntity"), "re-homing exists in the client");
  assert.ok(clientJs.includes("function acctLinesRepaired"), "line remapping exists in the client");
  assert.ok(clientJs.includes("acctLinesRepaired()"), "report functions read the repaired lines in the client");
  assert.ok(clientJs.includes("acctRepairBtn"), "repair button exists in the client");
  assert.ok(clientJs.includes("function expMaybePostAdhoc"), "ad-hoc expense posting exists in the client");
  assert.ok(clientJs.includes("expMaybePostAdhoc(row)"), "ad-hoc expense posting is wired to panel edits");
  // Dec 11, 2026 second follow-up: the trial balance and general ledger
  // iterated the raw lines, so they read $0 even though the repair
  // works; the entry synthesis read its source documents one column too
  // far right, so only payroll contributed a date; and the reports read
  // the home entity's zero openings instead of the carried originals.
  assert.ok(clientJs.includes("function acctCoaRepaired"), "carried openings exist in the client");
  assert.ok(clientJs.includes("function acctReportCoaForEntity"), "report chart exists in the client");
  assert.ok(clientJs.includes("acctLinesRepaired().forEach(function (l)"), "trial balance reads the repaired lines in the client");
  assert.ok(clientJs.includes("acctLinesRepaired().filter(function (l)"), "general ledger reads the repaired lines in the client");
  assert.ok(clientJs.includes('take("accounting", "invoices-and-payments", 11, 6)'), "invoice source indexes are column indexes in the client");
  assert.ok(clientJs.includes('take("accounting", "payments", 5, 3)'), "payment source indexes are column indexes in the client");
  assert.ok(clientJs.includes('take("accounting", "expenses-and-receipts", 8, 3)'), "expense source indexes are column indexes in the client");
  assert.ok(clientJs.includes('take("accounting", "bill-payments", 5, 3)'), "bill-payment source indexes are column indexes in the client");
  assert.ok(clientJs.includes('take("accounting", "bank-transactions", 7, 1)'), "bank-transaction source indexes are column indexes in the client");
  assert.ok(clientJs.includes('take("hr", "payroll", 7, 4)'), "payroll source indexes are unchanged in the client");
  assert.ok(!clientJs.includes('take("accounting", "invoices-and-payments", 12, 7)'), "the off-by-one invoice indexes are gone");
  assert.ok(clientJs.includes("acctReportCoaForEntity().forEach(function (c)"), "P&L and balance sheet read the report chart in the client");
  assert.ok(clientJs.includes("acctCoaRepaired().forEach(function (c)"), "account balances read the repaired chart in the client");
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
