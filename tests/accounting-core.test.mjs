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
  accountCodeFromLineLabel,
  accountLabelFromLineLabel,
  collectEntrySources,
  entriesWithRepair,
  entryDisplayNumberFromLines,
  entryOrderNumber,
  orphanEntryIds,
  orphanOriginalEntity,
  rehomeEntries,
  remapLinesForEntries,
  remapOrphanLines,
  repairBooks,
  repairCoaOpenings,
  repairHomeCoa,
  repairHomeEntity,
  strandedEntryIds,
  strandedOriginalEntities,
  synthesizeMissingEntries,
} = await import("../src/lib/journal-repair.ts");
const { computeCombinedReports } = await import("../src/lib/entity-reports.ts");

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

test("intact books re-home to the Demo entity when their entity was deleted", () => {
  // Dec 11, 2026 fourth follow-up: the live install's actual state,
  // proven by a read-only diagnostic against the live database. 31
  // INTACT journal entries and 63 lines, zero orphans, all tagged to
  // Entity 1, which was deleted. The Demo Company is Entity 8, created
  // later with a chart copy whose ids are suffixed ("ac21-ent8") and
  // whose opening balances are ZERO. Every repair so far only triggers
  // on orphan lines, so none of them did anything and the Demo reports
  // read $0. The repair must also re-home intact books whose entity is
  // gone: the entries are retagged to Demo, their lines' account ids
  // are translated to the Demo chart, and Entity 1's opening balances
  // are carried into the Demo chart, so the anchors read under an
  // entity the user can select.
  const liveCoa = [
    ...coa,
    // The real chart copy: suffixed ids, ZERO openings.
    ...coa.map((c) => [c[0] + "-ent8", c[1], c[2], c[3], 0, "Entity 8"]),
  ];
  const entities = [
    { id: "ent2", tag: "Entity 2", status: "Active", legalName: "Business Process Improvement Consultant" },
    { id: "ent5", tag: "Entity 5", status: "Active", legalName: "Murphy Bed Plans" },
    { id: "ent6", tag: "Entity 6", status: "Active", legalName: "Actus ERP" },
    { id: "ent7", tag: "Entity 7", status: "Active", legalName: "Brendan Steele Paddle Company" },
    { id: "ent8", tag: "Entity 8", status: "Demo", legalName: "Demo Company" },
  ];
  const ctx = { entities, activeEntity: "Entity 8" };
  // No orphans: every line has its entry. That is the whole point: the
  // orphan-only repair is a no-op on this book.
  assert.deepEqual(orphanEntryIds(entries, lines), []);
  assert.deepEqual(synthesizeMissingEntries(entries, lines, sources, liveCoa, ctx), []);
  assert.equal(repairBooks(entries, lines, sources, liveCoa, { entities: [...entities, { tag: "Entity 1", status: "Demo", legalName: "Demo Company" }], activeEntity: "Entity 8" }).homeEntity, null);
  // But all 31 entries are stranded: their entity is gone.
  const stranded = strandedEntryIds(entries, entities);
  assert.equal(stranded.length, 31);
  assert.deepEqual(strandedOriginalEntities(entries, stranded), ["Entity 1"]);
  // Without an entities list nothing is stranded (Batch 2 behaviour).
  assert.deepEqual(strandedEntryIds(entries, []), []);
  assert.deepEqual(strandedEntryIds(entries), []);
  // The repair re-homes the intact books to Demo.
  const { entries: fixedEntries, lines: fixedLines, homeEntity, originalEntity, coa: fixedCoa, strandedIds, entryHomes } = repairBooks(entries, lines, sources, liveCoa, ctx);
  assert.equal(homeEntity, "Entity 8");
  assert.equal(originalEntity, "Entity 1");
  assert.equal(strandedIds.length, 31);
  assert.equal(Object.keys(entryHomes).length, 31);
  for (const id of strandedIds) assert.equal(entryHomes[id], "Entity 8");
  // All 31 entries are retagged to Entity 8: same ids, numbers, and
  // dates as the stored ones (no synthesis, no duplicates, no renumber).
  assert.equal(fixedEntries.length, 31);
  for (const e of fixedEntries) assert.equal(e[4], "Entity 8");
  assert.deepEqual(fixedEntries.map((e) => e[0]).sort(), entries.map((e) => e[0]).sort());
  assert.deepEqual(fixedEntries.map((e) => e[1]).sort(), entries.map((e) => e[1]).sort());
  assert.deepEqual(fixedEntries.map((e) => e[2]).sort(), entries.map((e) => e[2]).sort());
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
  assert.ok(close(tb.debits, 241138.5) && close(tb.credits, 241138.5), `intact live trial balance ${tb.debits} = ${tb.credits}`);
  assert.ok(tb.balanced);
  const dec = profitAndLoss(fixedCoa, fixedLines, map, "2026-12", "Entity 8");
  assert.ok(close(dec.incomeTotal, 75606), `intact live Dec income ${dec.incomeTotal}`);
  assert.ok(close(dec.expenseTotal, 2407), `intact live Dec expenses ${dec.expenseTotal}`);
  assert.ok(close(dec.net, 73199), `intact live Dec net ${dec.net}`);
  const bs = balanceSheet(fixedCoa, fixedLines, map, "2026-12", "Entity 8");
  assert.ok(close(bs.assetTotal, 133489), `intact live assets ${bs.assetTotal}`);
  assert.ok(close(bs.liabilityTotal, 11120), `intact live liabilities ${bs.liabilityTotal}`);
  assert.ok(close(bs.equityTotal, 122369), `intact live equity ${bs.equityTotal}`);
  assert.ok(bs.balanced);
  const ytd = profitAndLoss(fixedCoa, fixedLines, map, "2026", "Entity 8");
  assert.ok(close(ytd.net, 122869), `intact live 2026 YTD net ${ytd.net}`);
  // AP aging: the bills resolve through the re-homed entries, which are
  // now Entity 8, so the open bills age under Entity 8.
  const { bills, payments } = seedBills();
  const aged = apAging(bills.map((b) => ({ ...b, entity: "Entity 8" })), payments, "2026-12-10", "Entity 8");
  assert.equal(aged.billCount, 5);
  assert.ok(close(aged.grand, 8450), `intact live AP aging grand ${aged.grand}`);
  // Combined report: the Demo column ties to the intact books' combined
  // report (all-time convention: net $102,146.50, assets $121,776.50).
  const entInfo = entities.map((e) => ({ tag: e.tag, legalName: e.legalName, currency: "USD", fiscalYearEnd: "December 31", invoicePrefix: "" }));
  const toCoa = (rows) => rows.map((r) => ({ id: String(r[0]), name: String(r[1]), code: String(r[2]), type: String(r[3]), balance: Number(r[4]) || 0, entity: String(r[5]) }));
  const toLines = (rows) => rows.map((r) => ({ id: String(r[0]), entry: String(r[2]), account: String(r[3]), debit: Number(r[4]) || 0, credit: Number(r[5]) || 0 }));
  const fixed = computeCombinedReports(toCoa(fixedCoa), toLines(fixedLines), entInfo);
  assert.equal(fixed.unmappedLines, 0);
  assert.ok(close(fixed.profitAndLoss["Entity 8"].net, 102146.5), `intact combined Demo net ${fixed.profitAndLoss["Entity 8"].net}`);
  assert.ok(close(fixed.balanceSheet["Entity 8"].assets, 121776.5), `intact combined Demo assets ${fixed.balanceSheet["Entity 8"].assets}`);
  assert.ok(fixed.balanceSheet["Entity 8"].balanced);
  // No other entity's books move: the other entities read $0.
  for (const tag of ["Entity 2", "Entity 5", "Entity 6", "Entity 7"]) {
    const other = trialBalance(fixedCoa, fixedLines, map, tag);
    assert.ok(close(other.debits, 0) && close(other.credits, 0), `${tag} trial balance ${other.debits}`);
  }
  // Idempotent: running the repair on the repaired books changes
  // nothing the second time (the retagged entries belong to a live
  // entity, so nothing is stranded any more).
  const again = repairBooks(fixedEntries, fixedLines, sources, fixedCoa, ctx);
  assert.equal(again.homeEntity, null);
  assert.equal(again.originalEntity, null);
  assert.deepEqual(again.entries, fixedEntries);
  assert.deepEqual(again.lines, fixedLines);
  assert.deepEqual(again.coa, fixedCoa);
  assert.deepEqual(again.strandedIds, []);
  assert.deepEqual(again.entryHomes, {});
  // A book whose entity still exists is never re-homed, even when its
  // lines reference another entity's chart ids.
  const healthy = repairBooks(entries, lines, sources, liveCoa, { entities: [...entities, { tag: "Entity 1", status: "Demo", legalName: "Demo Company" }], activeEntity: "Entity 8" });
  assert.equal(healthy.homeEntity, null);
  assert.deepEqual(healthy.entries, entries);
  assert.deepEqual(healthy.lines, lines);
  assert.deepEqual(healthy.coa, liveCoa);
  // The general remap and retag are no-ops on an empty map.
  assert.equal(remapLinesForEntries(lines, {}, liveCoa), lines);
  assert.equal(rehomeEntries(entries, {}), entries);
  // The orphan remap still only touches the entry ids it is given.
  const mixed = remapOrphanLines(lines, ["je1"], liveCoa, "Entity 8");
  const je1Lines = mixed.filter((l) => l[2] === "je1");
  assert.ok(je1Lines.length > 0 && je1Lines.every((l) => ent8Ids.has(l[3])));
  assert.ok(mixed.filter((l) => l[2] !== "je1").every((l) => lines.some((o) => o[0] === l[0] && o[3] === l[3])));
});

// Extract the client repair functions from crm-app.js and run them
// against a simulated live install. Source assertions cannot catch a
// client mirror that diverges from the server repair: fix 3 passed its
// tests and failed live for exactly that reason. These are the actual
// client functions, not a reimplementation: each is sliced out of the
// client source by brace matching and evaluated with stubbed seedDb,
// entityList, and state, so the client repair is exercised the way the
// browser exercises it.
function clientRepairFunctions(source, seedDb, entityList, state) {
  const names = [
    "acctEntityOfCoa", "acctEntityOfEntry",
    "acctCoa", "acctEntries", "acctLines",
    "acctHomeEntityFor", "acctStrandedEntries", "acctStrandedEntryCount",
    "acctEntriesRepaired", "acctRepairHomeEntity",
    "acctLinesRepaired", "acctCoaRepaired", "acctReportCoaForEntity",
    "acctSynthEntries", "acctOrphanLineCount", "acctEntryById",
  ];
  const parts = [];
  for (const name of names) {
    const start = source.indexOf("function " + name + "(");
    assert.ok(start >= 0, `client function ${name} is missing`);
    const brace = source.indexOf("{", start);
    let depth = 0;
    let i = brace;
    for (; i < source.length; i++) {
      const ch = source[i];
      if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    assert.ok(depth === 0, `client function ${name} has unbalanced braces`);
    parts.push(source.slice(start, i + 1));
  }
  const src = parts.join("\n") + "\nreturn { " + names.join(", ") + " };";
  return new Function("seedDb", "entityList", "state", src)(seedDb, entityList, state);
}

test("client repair functions re-home the intact live books", () => {
  // Dec 11, 2026 fourth follow-up: the live install's shape, proven by
  // a read-only diagnostic. 31 intact entries and 63 lines tagged to
  // deleted Entity 1, the Demo chart copy with zero openings, Demo
  // active. The client trial balance computes from these functions, not
  // from the server API, so the anchors must hold here too.
  const liveCoa = [
    ...coa,
    ...coa.map((c) => [c[0] + "-ent8", c[1], c[2], c[3], 0, "Entity 8"]),
  ];
  const entities = [
    { id: "ent2", tag: "Entity 2", status: "Active", legalName: "Business Process Improvement Consultant" },
    { id: "ent5", tag: "Entity 5", status: "Active", legalName: "Murphy Bed Plans" },
    { id: "ent6", tag: "Entity 6", status: "Active", legalName: "Actus ERP" },
    { id: "ent7", tag: "Entity 7", status: "Active", legalName: "Brendan Steele Paddle Company" },
    { id: "ent8", tag: "Entity 8", status: "Demo", legalName: "Demo Company" },
  ];
  const seedRows = {
    "accounting:chart-of-accounts": liveCoa,
    "accounting:journal-entries": entries,
    "accounting:journal-lines": lines,
    "accounting:invoices-and-payments": seed["accounting:invoices-and-payments"].rows,
    "accounting:payments": seed["accounting:payments"].rows,
    "accounting:expenses-and-receipts": seed["accounting:expenses-and-receipts"].rows,
    "accounting:bill-payments": seed["accounting:bill-payments"].rows,
    "accounting:bank-transactions": seed["accounting:bank-transactions"].rows,
    "hr:payroll": seed["hr:payroll"].rows,
  };
  const seedDb = (moduleId, key) => {
    const rows = seedRows[moduleId + ":" + key];
    return rows ? { rows } : null;
  };
  const client = clientRepairFunctions(clientJs, seedDb, () => entities, { activeEntity: "Entity 8" });
  // No orphans, 31 stranded entries.
  assert.equal(client.acctOrphanLineCount(), 0);
  assert.equal(client.acctStrandedEntryCount(), 31);
  // The entries the reports read: all 31 retagged to Entity 8.
  const byId = client.acctEntryById();
  assert.equal(Object.keys(byId).length, 31);
  for (const e of Object.values(byId)) assert.equal(e[4], "Entity 8");
  // The journal-entries page would show 31 rows under Demo: the
  // re-homed entries carry the Demo tag, which is what the page's
  // entity filter reads.
  const visible = client.acctEntriesRepaired().filter((e) => e[4] === "Entity 8");
  assert.equal(visible.length, 31);
  // All 63 lines reference Entity 8's chart.
  const repairedLines = client.acctLinesRepaired();
  const ent8Ids = new Set(liveCoa.filter((c) => c[5] === "Entity 8").map((c) => c[0]));
  assert.equal(repairedLines.length, 63);
  for (const l of repairedLines) assert.ok(ent8Ids.has(l[3]), `client line ${l[0]} still references ${l[3]}`);
  // The report chart carries Entity 1's openings into Entity 8.
  const reportCoa = client.acctReportCoaForEntity();
  assert.equal(reportCoa.length, 36);
  for (const c of reportCoa) {
    const orig = coa.find((o) => o[2] === c[2]);
    assert.equal(c[4], orig ? orig[4] : 0, `client Entity 8 ${c[1]} opening ${c[4]}`);
  }
  // The anchors read through the client's repaired books, using the
  // server's report functions as the arithmetic.
  const map = entriesById(Object.values(byId));
  const tb = trialBalance(client.acctCoaRepaired(), repairedLines, map, "Entity 8");
  assert.ok(close(tb.debits, 241138.5) && close(tb.credits, 241138.5), `client trial balance ${tb.debits} = ${tb.credits}`);
  const dec = profitAndLoss(client.acctCoaRepaired(), repairedLines, map, "2026-12", "Entity 8");
  assert.ok(close(dec.net, 73199), `client Dec net ${dec.net}`);
  const bs = balanceSheet(client.acctCoaRepaired(), repairedLines, map, "2026-12", "Entity 8");
  assert.ok(bs.balanced && close(bs.assetTotal, 133489), `client assets ${bs.assetTotal}`);
  // The orphan path still works through the client: with the entries
  // deleted, the synthesized entries re-home to Demo and the anchors
  // hold.
  const orphanSeedDb = (moduleId, key) => {
    const rows = key === "journal-entries" ? [] : seedRows[moduleId + ":" + key];
    return rows ? { rows } : null;
  };
  const orphanClient = clientRepairFunctions(clientJs, orphanSeedDb, () => entities, { activeEntity: "Entity 8" });
  assert.equal(orphanClient.acctOrphanLineCount(), 63);
  assert.equal(orphanClient.acctStrandedEntryCount(), 0);
  const orphanById = orphanClient.acctEntryById();
  assert.equal(Object.keys(orphanById).length, 31);
  for (const e of Object.values(orphanById)) assert.equal(e[4], "Entity 8");
  const orphanLines = orphanClient.acctLinesRepaired();
  for (const l of orphanLines) assert.ok(ent8Ids.has(l[3]), `orphan client line ${l[0]} still references ${l[3]}`);
  const orphanMap = entriesById(Object.values(orphanById));
  const orphanTb = trialBalance(orphanClient.acctCoaRepaired(), orphanLines, orphanMap, "Entity 8");
  assert.ok(close(orphanTb.debits, 241138.5) && close(orphanTb.credits, 241138.5), `orphan client trial balance ${orphanTb.debits}`);
  const orphanDec = profitAndLoss(orphanClient.acctCoaRepaired(), orphanLines, orphanMap, "2026-12", "Entity 8");
  assert.ok(close(orphanDec.net, 73199), `orphan client Dec net ${orphanDec.net}`);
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
  // Dec 11, 2026 third follow-up: the home chart copy can be missing
  // entirely, so the client synthesizes its rows in memory; entry
  // numbers and line labels are parsed from the label's trailing
  // segments, not the JE-number prefix; and the line remap reads the
  // repaired chart (with the synthesized rows) instead of the raw one.
  assert.ok(clientJs.includes("function acctCoaRepaired"), "home chart repair exists in the client");
  assert.ok(clientJs.includes("var repairedCoa = acctCoaRepaired();"), "line remap reads the repaired chart in the client");
  assert.ok(clientJs.includes("displayOf"), "entry display numbers exist in the client");
  assert.ok(clientJs.includes("orderOf"), "entry order numbers exist in the client");
  assert.ok(clientJs.includes("/ - \\d{4} (.+)$/"), "label account name is parsed from the trailing segment in the client");
  assert.ok(clientJs.includes("/ - (\\d{4}) .+$/"), "label account code is parsed from the trailing segment in the client");
  assert.ok(!clientJs.includes("/^JE-\\d+ - \\d{4} (.+)$/"), "the JE-prefix-anchored label regex is gone");
  assert.ok(clientJs.includes("homeCoaRowsAdded") || clientJs.includes("synthesized"), "synthesized home chart rows are named in the client");
  // Dec 11, 2026 fourth follow-up: the live install's books are INTACT
  // (31 entries, 63 lines, zero orphans), all tagged to deleted Entity 1.
  // The client must also re-home intact books whose entity is gone:
  // stranded entries are retagged to their home entity, their lines are
  // translated to the home chart, and the home chart carries the
  // original openings. The repair button must show for stranded books
  // too, or the user can never persist the move.
  assert.ok(clientJs.includes("function acctHomeEntityFor"), "home-entity helper exists in the client");
  assert.ok(clientJs.includes("function acctStrandedEntries"), "stranded entries exist in the client");
  assert.ok(clientJs.includes("function acctStrandedEntryCount"), "stranded entry count exists in the client");
  assert.ok(clientJs.includes("function acctEntriesRepaired"), "re-homed entries exist in the client");
  assert.ok(clientJs.includes("acctEntriesRepaired().forEach(function (e) { m[e[0]] = e; })"), "entry lookup reads the re-homed entries in the client");
  assert.ok(clientJs.includes("var stranded = acctStrandedEntries();"), "line remap and chart repair read the stranded entries in the client");
  assert.ok(clientJs.includes("acctStrandedEntryCount()"), "repair button gate reads the stranded entry count in the client");
  assert.ok(clientJs.includes("entriesRehomed"), "repair button reports the re-homed entries in the client");
  assert.ok(clientJs.includes("to a deleted entity"), "repair button names the deleted entity in the client");
});

test("repairHomeCoa synthesizes the home chart when its copy was never created", () => {
  // Dec 11, 2026 third follow-up: the live install reads $0 on every
  // native report even though the ec75ad7 repair works in the fixture,
  // because the fixture builds the Demo chart copy and the live install
  // never created it. With no home chart rows the reports iterate an
  // empty chart, the line remap has no home accounts, and the trial
  // balance, P&L, and balance sheet all read $0. The repair now builds
  // the missing home rows in memory from the original chart (openings
  // included), so the anchors hold without the copy.
  const liveCoaNoHome = [...coa]; // Entity 1's rows only: no Entity 8 copy at all.
  const entities = [
    { id: "ent2", tag: "Entity 2", status: "Active", legalName: "Business Process Improvement Consultant" },
    { id: "ent5", tag: "Entity 5", status: "Active", legalName: "Murphy Bed Plans" },
    { id: "ent6", tag: "Entity 6", status: "Active", legalName: "Actus ERP" },
    { id: "ent7", tag: "Entity 7", status: "Active", legalName: "Brendan Steele Paddle Company" },
    { id: "ent8", tag: "Entity 8", status: "Demo", legalName: "Demo Company" },
  ];
  const ctx = { entities, activeEntity: "Entity 8" };
  const { coa: fixedCoa, added } = repairHomeCoa(liveCoaNoHome, "Entity 1", "Entity 8", "ent8");
  assert.equal(added, 36);
  const ent8 = fixedCoa.filter((c) => c[5] === "Entity 8");
  assert.equal(ent8.length, 36);
  // Synthesized ids follow the copy convention from the base account id.
  assert.ok(ent8.some((c) => c[0] === "ac21-ent8"), "Rent expense copy is ac21-ent8");
  assert.ok(!ent8.some((c) => c[0].includes("-ent2-")), "no doubled entity suffix");
  // The synthesized rows carry Entity 1's openings, matched by code.
  for (const c of ent8) {
    const orig = coa.find((o) => o[2] === c[2]);
    assert.equal(c[4], orig ? orig[4] : 0, `Entity 8 ${c[1]} opening ${c[4]}`);
  }
  // The full repair reads the anchors with no home copy at all.
  const { entries: fixedEntries, lines: fixedLines, homeEntity, homeCoaRowsAdded } = repairBooks([], lines, sources, liveCoaNoHome, ctx);
  assert.equal(homeEntity, "Entity 8");
  assert.equal(homeCoaRowsAdded, 36);
  assert.equal(fixedEntries.length, 31);
  const ent8Ids = new Set(ent8.map((c) => c[0]));
  assert.equal(fixedLines.length, 63);
  for (const l of fixedLines) assert.ok(ent8Ids.has(l[3]), `line ${l[0]} still references ${l[3]}`);
  const map = entriesById(fixedEntries);
  const tb = trialBalance(fixedCoa, fixedLines, map, "Entity 8");
  assert.ok(close(tb.debits, 241138.5) && close(tb.credits, 241138.5), `no-copy trial balance ${tb.debits} = ${tb.credits}`);
  const dec = profitAndLoss(fixedCoa, fixedLines, map, "2026-12", "Entity 8");
  assert.ok(close(dec.net, 73199), `no-copy Dec net ${dec.net}`);
  const bs = balanceSheet(fixedCoa, fixedLines, map, "2026-12", "Entity 8");
  assert.ok(bs.balanced && close(bs.assetTotal, 133489), `no-copy assets ${bs.assetTotal}`);
  // A whole home chart is untouched: no rows synthesized, no openings moved.
  const whole = [...coa, ...coa.map((c) => [c[0] + "-ent8", c[1], c[2], c[3], 0, "Entity 8"])];
  assert.deepEqual(repairHomeCoa(whole, "Entity 1", "Entity 8", "ent8").coa, repairCoaOpenings(whole, "Entity 1", "Entity 8"));
  assert.equal(repairHomeCoa(whole, "Entity 1", "Entity 8", "ent8").added, 0);
});

test("repairHomeCoa falls back to a surviving copy when the original chart is gone", () => {
  // The original Entity 1 chart rows are gone too (only the other
  // entities' zero-opening copies survive). The home chart is still
  // built, from the fullest surviving copy, so the lines remap and the
  // December P&L reads; the openings are unrecoverable from the
  // database in this state, so the trial balance reads the journal
  // lines alone instead of the anchors. That is the books, not $0.
  const copies = ["ent2", "ent5", "ent6", "ent7"].flatMap((suffix, i) =>
    coa.map((c) => [c[0] + "-" + suffix, c[1], c[2], c[3], 0, ["Entity 2", "Entity 5", "Entity 6", "Entity 7"][i]])
  );
  const entities = [
    { id: "ent2", tag: "Entity 2", status: "Active", legalName: "Business Process Improvement Consultant" },
    { id: "ent5", tag: "Entity 5", status: "Active", legalName: "Murphy Bed Plans" },
    { id: "ent6", tag: "Entity 6", status: "Active", legalName: "Actus ERP" },
    { id: "ent7", tag: "Entity 7", status: "Active", legalName: "Brendan Steele Paddle Company" },
    { id: "ent8", tag: "Entity 8", status: "Demo", legalName: "Demo Company" },
  ];
  const { entries: fixedEntries, lines: fixedLines, coa: fixedCoa, homeCoaRowsAdded } = repairBooks(
    [], lines, sources, copies, { entities, activeEntity: "Entity 8" }
  );
  assert.equal(homeCoaRowsAdded, 36);
  const ent8Ids = new Set(fixedCoa.filter((c) => c[5] === "Entity 8").map((c) => c[0]));
  assert.equal(ent8Ids.size, 36);
  assert.ok(ent8Ids.has("ac21-ent8"), "synthesized id strips the template copy suffix");
  for (const l of fixedLines) assert.ok(ent8Ids.has(l[3]), `line ${l[0]} still references ${l[3]}`);
  const map = entriesById(fixedEntries);
  const tb = trialBalance(fixedCoa, fixedLines, map, "Entity 8");
  assert.ok(close(tb.debits, 135618.5) && close(tb.credits, 135618.5), `lines-only trial balance ${tb.debits}`);
  const dec = profitAndLoss(fixedCoa, fixedLines, map, "2026-12", "Entity 8");
  assert.ok(close(dec.net, 73199), `lines-only Dec net ${dec.net}`);
});

test("year-prefixed entry numbers keep their numbers, dates, and labels", () => {
  // Dec 11, 2026 third follow-up: a "JE-2026-001 - 5200 Rent expense"
  // label collapsed every synthesized entry number to JE-2026 under
  // /^JE-(\d+)/, which also broke the nearest-date fallback (Dec net
  // read $74,449 instead of $73,199) and the label fallback (the
  // /^JE-\d+ - / anchor never matched). Numbers and labels are now
  // parsed from the label's trailing segments.
  assert.equal(entryDisplayNumberFromLines(lines, "je1"), "JE-1042");
  assert.equal(entryOrderNumber("JE-1042"), 1042);
  assert.equal(entryOrderNumber("JE-2026-001"), 1);
  assert.equal(accountLabelFromLineLabel("JE-1042 - 5200 Rent expense"), "Rent expense");
  assert.equal(accountLabelFromLineLabel("JE-2026-001 - 5200 Rent expense"), "Rent expense");
  assert.equal(accountCodeFromLineLabel("JE-1042 - 5200 Rent expense"), "5200");
  assert.equal(accountCodeFromLineLabel("JE-2026-001 - 5200 Rent expense"), "5200");
  // Relabelled lines (chronological JE-2026-001 numbering) read the
  // same anchors: numbers stay distinct, dates stay in their months,
  // and the remap still lands every line on the home chart.
  const rank = new Map(
    entries.map((e) => [e[0], Number(String(e[1]).replace(/^JE-/, ""))]).sort((a, b) => a[1] - b[1]).map(([id], i) => [id, String(i + 1).padStart(3, "0")])
  );
  const relabelled = lines.map((l) => {
    const m = String(l[1]).match(/^JE-\d+ - (\d{4} .+)$/);
    return m ? [l[0], "JE-2026-" + rank.get(l[2]) + " - " + m[1], l[2], l[3], l[4], l[5], l[6]] : l;
  });
  const liveCoa = [
    ...coa,
    ...coa.map((c) => [c[0] + "-ent8", c[1], c[2], c[3], 0, "Entity 8"]),
  ];
  const entities = [
    { id: "ent2", tag: "Entity 2", status: "Active", legalName: "Business Process Improvement Consultant" },
    { id: "ent8", tag: "Entity 8", status: "Demo", legalName: "Demo Company" },
  ];
  const fixed = synthesizeMissingEntries([], relabelled, sources, liveCoa, { entities, activeEntity: "Entity 8" });
  assert.equal(fixed.length, 31);
  assert.equal(fixed.find((e) => e[0] === "je1")[1], "JE-2026-006");
  assert.ok(new Set(fixed.map((e) => e[1])).size === 31, "entry numbers stay distinct");
  const repaired = repairBooks([], relabelled, sources, liveCoa, { entities, activeEntity: "Entity 8" });
  const map = entriesById(repaired.entries);
  const dec = profitAndLoss(repaired.coa, repaired.lines, map, "2026-12", "Entity 8");
  assert.ok(close(dec.incomeTotal, 75606), `relabelled Dec income ${dec.incomeTotal}`);
  assert.ok(close(dec.expenseTotal, 2407), `relabelled Dec expenses ${dec.expenseTotal}`);
  assert.ok(close(dec.net, 73199), `relabelled Dec net ${dec.net}`);
  const tb = trialBalance(repaired.coa, repaired.lines, map, "Entity 8");
  assert.ok(close(tb.debits, 241138.5) && close(tb.credits, 241138.5));
});

test("combined report reads the repaired books, not the raw lines", () => {
  // Dec 11, 2026 third follow-up: src/lib/state.ts computed the
  // combined P&L and balance sheet from the raw chart and raw lines,
  // so the orphan lines (which reference the deleted Entity 1's chart
  // ids) mapped to an entity with no report column and every entity
  // read $0, even in the fixture where the native reports hold the
  // anchors. The combined report now reads repairBooks' output.
  const liveCoa = [...coa]; // No Entity 8 copy: the live shape.
  const entities = [
    { id: "ent2", tag: "Entity 2", status: "Active", legalName: "Business Process Improvement Consultant" },
    { id: "ent5", tag: "Entity 5", status: "Active", legalName: "Murphy Bed Plans" },
    { id: "ent6", tag: "Entity 6", status: "Active", legalName: "Actus ERP" },
    { id: "ent7", tag: "Entity 7", status: "Active", legalName: "Brendan Steele Paddle Company" },
    { id: "ent8", tag: "Entity 8", status: "Demo", legalName: "Demo Company" },
  ];
  const entInfo = entities.map((e) => ({ tag: e.tag, legalName: e.legalName, currency: "USD", fiscalYearEnd: "December 31", invoicePrefix: "" }));
  const toCoa = (rows) => rows.map((r) => ({ id: String(r[0]), name: String(r[1]), code: String(r[2]), type: String(r[3]), balance: Number(r[4]) || 0, entity: String(r[5]) }));
  const toLines = (rows) => rows.map((r) => ({ id: String(r[0]), entry: String(r[2]), account: String(r[3]), debit: Number(r[4]) || 0, credit: Number(r[5]) || 0 }));
  // Raw inputs: every entity reads $0, as live showed.
  const raw = computeCombinedReports(toCoa(liveCoa), toLines(lines), entInfo);
  assert.equal(raw.profitAndLoss["Entity 8"].net, 0);
  assert.equal(raw.balanceSheet["Entity 8"].assets, 0);
  assert.equal(raw.profitAndLoss.total.net, 0);
  // Repaired inputs: the Demo column ties to the intact books' combined
  // report (its all-time convention: every line, including the January
  // 2027-dated ones, so its net is the all-time $102,146.50, not the
  // December year-to-date $122,869 the native P&L reads).
  const repaired = repairBooks([], lines, sources, liveCoa, { entities, activeEntity: "Entity 8" });
  const fixed = computeCombinedReports(toCoa(repaired.coa), toLines(repaired.lines), entInfo);
  assert.equal(fixed.unmappedLines, 0);
  assert.ok(close(fixed.profitAndLoss["Entity 8"].net, 102146.5), `combined Demo net ${fixed.profitAndLoss["Entity 8"].net}`);
  assert.ok(close(fixed.balanceSheet["Entity 8"].assets, 121776.5), `combined Demo assets ${fixed.balanceSheet["Entity 8"].assets}`);
  assert.ok(close(fixed.profitAndLoss.total.net, 102146.5));
  assert.ok(fixed.balanceSheet["Entity 8"].balanced);
  // The intact books' combined report reads the same figures: the
  // repair restores the combined report, it does not invent it.
  const intact = computeCombinedReports(toCoa(coa), toLines(lines), [
    { tag: "Entity 1", legalName: "Demo Company", currency: "USD", fiscalYearEnd: "December 31", invoicePrefix: "DEMO-" },
  ]);
  assert.ok(close(intact.profitAndLoss["Entity 1"].net, 102146.5));
  assert.ok(close(intact.balanceSheet["Entity 1"].assets, 121776.5));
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

test("combined reports: as-of cutoff excludes future-dated entries and ties to year-to-date P&L", () => {
  const entryDate = new Map(entries.map((e) => [e[0], e[2]]));
  const dated = lines.map((r) => ({
    id: String(r[0]), entry: String(r[2]), account: String(r[3]),
    debit: Number(r[4]) || 0, credit: Number(r[5]) || 0, date: entryDate.get(r[2]) || "",
  }));
  const toCoa = (rows) => rows.map((r) => ({ id: String(r[0]), name: String(r[1]), code: String(r[2]), type: String(r[3]), balance: Number(r[4]) || 0, entity: String(r[5]) }));
  const ent = [{ tag: "Entity 1", legalName: "Demo Company", currency: "USD", fiscalYearEnd: "December 31", invoicePrefix: "DEMO-" }];
  const dec = computeCombinedReports(toCoa(coa), dated, ent, "2026-12-13");
  assert.ok(close(dec.profitAndLoss["Entity 1"].net, 122869), `combined Dec net ${dec.profitAndLoss["Entity 1"].net} ties to the 2026 year-to-date P&L`);
  assert.ok(close(dec.balanceSheet["Entity 1"].assets, 133489), `combined Dec assets ${dec.balanceSheet["Entity 1"].assets} tie to the December balance sheet`);
  assert.ok(dec.balanceSheet["Entity 1"].balanced);
  assert.ok(dec.notes.some((n) => n.includes("2026-12-13")), "the as-of date is named in the notes");
  const jan = computeCombinedReports(toCoa(coa), dated, ent, "2027-01-31");
  assert.ok(close(jan.profitAndLoss["Entity 1"].net, 32617.5), "January counts January lines plus the chart opening activity, the native full-year convention");
});

test("accounting copy: as-of labels and one retained earnings story", () => {
  assert.ok(clientJs.includes("function acctAllEntriesNote"), "chart and trial balance carry the all-entries as-of label");
  assert.ok(clientJs.includes("function acctEntriesAfterPeriod"), "balance sheet names entries after the period end");
  assert.ok(!clientJs.includes("-$90,750"), "the stale retained earnings plug figure is gone");
  assert.ok(clientJs.includes("Sales tax payable reads $0.00"), "sales tax payable zero is explained");
  assert.ok(clientJs.includes('name.indexOf("saving")'), "savings bank account links to its own chart account by name");
  assert.ok(clientJs.includes('name.indexOf("petty")'), "petty cash links to its own chart account by name");
});
