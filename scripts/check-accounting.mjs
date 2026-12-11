// Verify the seeded books with real-book logic, not sample-data spot checks.
// Usage: node scripts/check-accounting.mjs
// Reads seed-data/seed.json (the seed source of truth) and asserts:
//  1. every journal entry balances (debits = credits)
//  2. every journal line points at a known entry and a known CoA account
//  3. the trial balance balances (openings + all lines)
//  4. the balance sheet balances at Nov and Dec 2026 (Assets = Liab + Equity,
//     with the year-to-date P&L net folded into retained earnings)
//  5. the period P&L net ties to the movement in retained earnings
//     (Dec net = Dec RE movement + Dec owner draws)
//  6. bank reconciliation differences match the seeded states
//     (Nov checking 0, Nov payroll 0, Nov savings 125, Dec checking -420)
//  7. the seeded cash-flow rows match the journal lines touching cash accounts
//  8. every invoice / payment / expense names its posting journal entry,
//     and that entry exists and balances
//  9. Entity 2 (the seed-time chart copy: ids suffixed "-ent2", zero
//     openings, no journal entries) reports all-zero books that still
//     balance, and its presence does not change Entity 1's figures.
// Exit code 1 (with a loud failure list) on any failed assertion.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const seed = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "seed.json"), "utf8"));
const failures = [];
const notes = [];
function check(name, ok, detail) {
  console.log((ok ? "PASS" : "FAIL") + "  " + name + (detail !== undefined ? "  (" + detail + ")" : ""));
  if (!ok) failures.push(name + (detail !== undefined ? ": " + detail : ""));
}
const money = (n) => "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const close = (a, b) => Math.abs(a - b) < 0.01;

const coa = seed["accounting:chart-of-accounts"].rows; // [id,label,code,type,opening,entity]
const entries = seed["accounting:journal-entries"].rows; // [id,number,date,memo,entity]
const lines = seed["accounting:journal-lines"].rows; // [id,entry,account,debit,credit,memo]
const coaById = new Map(coa.map((c) => [c[0], c]));
const entryById = new Map(entries.map((e) => [e[0], e]));
const entryDate = new Map(entries.map((e) => [e[0], e[2]]));

// 1 + 2. Every entry balances; every line references known records.
const totals = new Map();
for (const l of lines) {
  if (!entryById.has(l[2])) failures.push(`line ${l[0]} points at unknown entry ${l[2]}`);
  if (!coaById.has(l[3])) failures.push(`line ${l[0]} points at unknown account ${l[3]}`);
  const t = totals.get(l[2]) || [0, 0];
  t[0] += l[4]; t[1] += l[5];
  totals.set(l[2], t);
}
let unbalanced = [];
for (const e of entries) {
  const t = totals.get(e[0]) || [0, 0];
  if (!close(t[0], t[1])) unbalanced.push(`${e[1]} Dr ${t[0]} Cr ${t[1]}`);
}
check("every journal entry balances", unbalanced.length === 0, `${entries.length} entries, ${lines.length} lines` + (unbalanced.length ? "; unbalanced: " + unbalanced.join("; ") : ""));
check("every journal line references a known entry and account", failures.length === 0);

// 3. Trial balance: openings (Asset/Expense debit-normal, Liability/Equity/Income credit-normal) + all lines.
let tbDr = 0, tbCr = 0;
for (const c of coa) {
  if (c[3] === "Asset" || c[3] === "Expense") tbDr += c[4]; else tbCr += c[4];
}
for (const l of lines) { tbDr += l[4]; tbCr += l[5]; }
check("trial balance balances", close(tbDr, tbCr), `debits ${money(tbDr)} = credits ${money(tbCr)}`);

// Helpers for the period reports. Every helper takes an entity (default
// Entity 1): a chart row belongs to its Entity column (blank means
// Entity 1), a journal line belongs to its entry's entity, and reports
// show only the active entity's chart and lines.
const entityOfCoa = (c) => (c[5] == null || c[5] === "" ? "Entity 1" : String(c[5]));
const entityOfEntry = (e) => (e[4] == null || e[4] === "" ? "Entity 1" : String(e[4]));
const inPeriod = (date, period) => {
  if (/^\d{4}-\d{2}$/.test(period)) return date.slice(0, 7) === period;
  if (/^\d{4}$/.test(period)) return date.slice(0, 4) === period;
  const q = period.match(/^(\d{4})-Q([1-4])$/);
  return !!q && date.slice(0, 4) === q[1] && Math.ceil(Number(date.slice(5, 7)) / 3) === Number(q[2]);
};
const upTo = (date, period) => {
  if (/^\d{4}-\d{2}$/.test(period)) return date.slice(0, 7) <= period;
  if (/^\d{4}$/.test(period)) return date.slice(0, 4) <= period;
  const q = period.match(/^(\d{4})-Q([1-4])$/);
  return !!q && (date.slice(0, 4) < q[1] || (date.slice(0, 4) === q[1] && Math.ceil(Number(date.slice(5, 7)) / 3) <= Number(q[2])));
};
function movement(accountId, period, through, entity = "Entity 1") {
  let net = 0; // debit - credit
  for (const l of lines) {
    if (l[3] !== accountId) continue;
    const e = entryById.get(l[2]);
    if (!e || entityOfEntry(e) !== entity) continue;
    const d = entryDate.get(l[2]);
    if (period && !inPeriod(d, period)) continue;
    if (through && !upTo(d, through)) continue;
    net += l[4] - l[5];
  }
  return net;
}
function plNet(period, entity = "Entity 1", coaArr = coa) {
  // Period activity only (a full-year period adds the opening YTD activity).
  let income = 0, expenses = 0;
  for (const c of coaArr) {
    if (entityOfCoa(c) !== entity) continue;
    const m = movement(c[0], period, undefined, entity);
    if (c[3] === "Income") income += -m + (/^\d{4}$/.test(period) ? c[4] : 0);
    if (c[3] === "Expense") expenses += m + (/^\d{4}$/.test(period) ? c[4] : 0);
  }
  return { income, expenses, net: income - expenses };
}
function balanceSheet(period, entity = "Entity 1", coaArr = coa) {
  // Balances as of the end of `period`: openings + activity through it,
  // with the year-to-date P&L net folded into retained earnings (code
  // 3010 in the entity's chart, not the Entity 1 id ac17).
  let assets = 0, liab = 0, equity = 0;
  for (const c of coaArr) {
    if (entityOfCoa(c) !== entity) continue;
    const m = movement(c[0], null, period, entity);
    const bal = (c[3] === "Asset" || c[3] === "Expense") ? c[4] + m : c[4] - m;
    if (c[3] === "Asset") assets += bal;
    else if (c[3] === "Liability") liab += bal;
    else if (c[3] === "Equity") equity += bal;
  }
  let ytdNet = 0;
  for (const c of coaArr) {
    if (entityOfCoa(c) !== entity) continue;
    const m = movement(c[0], null, period, entity);
    if (c[3] === "Income") ytdNet += c[4] - m;
    else if (c[3] === "Expense") ytdNet -= c[4] + m;
  }
  equity += ytdNet; // retained earnings holds the YTD net
  return { assets, liab, equity, ytdNet, balanced: close(assets, liab + equity) };
}

// 4. Balance sheet balances at Nov and Dec 2026.
for (const per of ["2026-11", "2026-12"]) {
  const bs = balanceSheet(per);
  check(`balance sheet balances (${per})`, bs.balanced,
    `assets ${money(bs.assets)} = liabilities ${money(bs.liab)} + equity ${money(bs.equity)} (YTD net ${money(bs.ytdNet)})`);
  notes.push(`${per} P&L activity net ${money(plNet(per).net)}; YTD net ${money(bs.ytdNet)}`);
}

// 5. P&L net ties to retained-earnings movement: Dec RE movement =
//    Dec P&L net minus Dec owner draws (equity lines other than RE).
const dec = plNet("2026-12");
const novBs = balanceSheet("2026-11");
const decBs = balanceSheet("2026-12");
const reMovement = decBs.equity - novBs.equity; // includes owner-draw movement on ac16
let decDraws = 0;
for (const l of lines) {
  if (l[3] === "ac16" && inPeriod(entryDate.get(l[2]), "2026-12")) decDraws += l[4] - l[5];
}
check("P&L net ties to retained-earnings movement (Dec 2026)", close(dec.net - decDraws, reMovement),
  `Dec net ${money(dec.net)} - owner draws ${money(decDraws)} = RE/equity movement ${money(reMovement)}`);
check("December P&L", true, `income ${money(dec.income)}, expenses ${money(dec.expenses)}, net ${money(dec.net)}`);
for (const n of notes) console.log("      " + n);

// 6. Bank reconciliation: difference = statement total - ledger cash movement,
//     per bank account and period. Ledger side is the journal lines touching
//     the account's CoA cash account in the period.
const bankTx = seed["accounting:bank-transactions"].rows; // [id,num,date,account,desc,amount,type,status,entry]
const acctMap = { "Business checking": "ac1", "Savings reserve": "ac6", "Payroll account": null, "Petty cash": "ac7" };
function recDiff(account, period) {
  const stmt = bankTx.filter((b) => b[3] === account && inPeriod(b[2], period)).reduce((s, b) => s + b[5], 0);
  const coaId = acctMap[account];
  let ledger = 0;
  if (coaId) for (const l of lines) {
    if (l[3] !== coaId) continue;
    if (!inPeriod(entryDate.get(l[2]), period)) continue;
    ledger += l[4] - l[5];
  }
  return { stmt, ledger, diff: stmt - ledger };
}
const expected = [
  ["Business checking", "2026-11", 0, "seeded br1 Reconciled"],
  ["Payroll account", "2026-11", 0, "seeded br2 Reconciled"],
  ["Savings reserve", "2026-11", 125, "seeded br3 In review"],
  ["Business checking", "2026-10", 0, "seeded br4 Reconciled (no Oct activity)"],
  ["Business checking", "2026-12", -420, "outstanding cheque BT-115, not yet cleared"],
];
for (const [acct, per, want, why] of expected) {
  const r = recDiff(acct, per);
  check(`reconciliation difference ${acct} ${per}`, close(r.diff, want),
    `statement ${money(r.stmt)} - ledger ${money(r.ledger)} = ${money(r.diff)} (expected ${money(want)}; ${why})`);
}
// The seeded bank-reconciliation summary rows must agree with the computed ones.
const br = seed["accounting:bank-reconciliation"].rows;
const brWant = { "Business checking|November 2026": 0, "Payroll account|November 2026": 0, "Savings reserve|November 2026": 125, "Business checking|October 2026": 0 };
let brOk = true;
for (const r of br) {
  if (!close(r[3], brWant[r[1] + "|" + r[2]] ?? NaN)) brOk = false;
}
check("seeded bank-reconciliation summary matches computed differences", brOk, `${br.length} summary rows`);

// 7. Seeded cash-flow rows match the journal lines touching cash accounts.
const CASH = new Set(["ac1", "ac6", "ac7", "ac8"]);
const cf = seed["accounting:cash-flow"].rows; // [id, period label, in, out, net]
const cfPer = { "November 2026": "2026-11", "December 2026": "2026-12" };
let cfOk = true;
for (const r of cf) {
  const per = cfPer[r[1]];
  let inn = 0, out = 0;
  for (const l of lines) {
    if (!CASH.has(l[3])) continue;
    if (!inPeriod(entryDate.get(l[2]), per)) continue;
    inn += l[4]; out += l[5];
  }
  if (!close(inn, r[2]) || !close(out, r[3]) || !close(inn - out, r[4])) cfOk = false;
  console.log(`      cash flow ${r[1]}: in ${money(inn)} out ${money(out)} net ${money(inn - out)} (seeded ${money(r[2])} / ${money(r[3])} / ${money(r[4])})`);
}
check("seeded cash-flow rows match journal cash lines", cfOk);

// 8. Invoices, payments, expenses, vendor bills, and bill payments
// name their posting journal entry.
// The Journal entry column is found by label, not by fixed index, so the
// check survives added columns (e.g. multi-entity Location/Department/
// Project tags appended before it).
const links = [
  "accounting:invoices-and-payments",
  "accounting:payments",
  "accounting:expenses-and-receipts",
  "accounting:vendor-bills",
  "accounting:bill-payments",
];
let linkOk = true, linkCount = 0;
for (const key of links) {
  const idx = seed[key].cols.findIndex((c) => c[0] === "Journal entry") + 1; // +1: rows carry the id in cell 0
  for (const r of seed[key].rows) {
    linkCount++;
    const je = r[idx];
    const t = totals.get(je);
    if (!entryById.has(je) || !t || !close(t[0], t[1])) { linkOk = false; console.log(`      unlinked/unbalanced: ${key} ${r[0]} -> ${je}`); }
  }
}
check("invoices, payments, expenses, vendor bills, bill payments link to a balanced journal entry", linkOk, `${linkCount} records linked`);

// 9. Entity 2: the seed-time chart copy (same rows as Entity 1, ids
// suffixed "-ent2", zero openings, Entity 2 tag, no journal entries).
// Its books must be all zero and still balance, and its presence must
// not change Entity 1's figures (the duplicate-$0-rows regression).
const ent2Coa = coa.map((c) => {
  const copy = c.slice();
  copy[0] = c[0] + "-ent2";
  copy[4] = 0;
  copy[5] = "Entity 2";
  return copy;
});
const coaAll = coa.concat(ent2Coa);
const dec1WithCopy = plNet("2026-12", "Entity 1", coaAll);
const decBs1WithCopy = balanceSheet("2026-12", "Entity 1", coaAll);
check("Entity 1 December P&L unchanged with Entity 2 chart present", close(dec1WithCopy.net, 73199),
  `net ${money(dec1WithCopy.net)} (expected $73,199.00)`);
check("Entity 1 December balance sheet unchanged with Entity 2 chart present",
  decBs1WithCopy.balanced && close(decBs1WithCopy.assets, 133489) && close(decBs1WithCopy.liab, 11120) && close(decBs1WithCopy.equity, 122369),
  `assets ${money(decBs1WithCopy.assets)} = liabilities ${money(decBs1WithCopy.liab)} + equity ${money(decBs1WithCopy.equity)}`);
const dec2 = plNet("2026-12", "Entity 2", coaAll);
check("Entity 2 December P&L is all zero", close(dec2.net, 0) && close(dec2.income, 0) && close(dec2.expenses, 0),
  `income ${money(dec2.income)}, expenses ${money(dec2.expenses)}, net ${money(dec2.net)}`);
const decBs2 = balanceSheet("2026-12", "Entity 2", coaAll);
check("Entity 2 December balance sheet balances at zero",
  decBs2.balanced && close(decBs2.assets, 0) && close(decBs2.liab, 0) && close(decBs2.equity, 0),
  `assets ${money(decBs2.assets)} = liabilities ${money(decBs2.liab)} + equity ${money(decBs2.equity)} (YTD net ${money(decBs2.ytdNet)})`);
// Entity 2 trial balance: zero openings plus no lines of its own.
let tb2Dr = 0, tb2Cr = 0;
for (const c of ent2Coa) {
  if (c[3] === "Asset" || c[3] === "Expense") tb2Dr += c[4]; else tb2Cr += c[4];
}
for (const l of lines) {
  const e = entryById.get(l[2]);
  if (e && entityOfEntry(e) === "Entity 2") { tb2Dr += l[4]; tb2Cr += l[5]; }
}
check("Entity 2 trial balance is zero and balanced", close(tb2Dr, 0) && close(tb2Cr, 0),
  `debits ${money(tb2Dr)} = credits ${money(tb2Cr)}`);
// Entity 2 cash flow: its cash accounts are found by code (1000, 1010,
// 1020, 1110), so their ids are ac1-ent2, ac6-ent2, ac7-ent2, ac8-ent2;
// no journal line touches them, so in, out, and net are all zero.
const cash2 = new Set(ent2Coa.filter((c) => ["1000", "1010", "1020", "1110"].includes(c[2])).map((c) => c[0]));
let cf2In = 0, cf2Out = 0;
for (const l of lines) {
  if (!cash2.has(l[3])) continue;
  const e = entryById.get(l[2]);
  if (e && entityOfEntry(e) === "Entity 2" && inPeriod(entryDate.get(l[2]), "2026-12")) { cf2In += l[4]; cf2Out += l[5]; }
}
check("Entity 2 December cash flow is all zero", close(cf2In, 0) && close(cf2Out, 0),
  `in ${money(cf2In)} out ${money(cf2Out)} net ${money(cf2In - cf2Out)} (cash ids ${[...cash2].join(", ")})`);

// 10. AP aging (Batch 2): the amount still owed is recomputed from the
// bill payments, never trusted from the stored Amount owed cell. Five
// open bills total $8,450 owed (vb6 is paid in full and excluded).
const billRows = seed["accounting:vendor-bills"].rows;
const billPayRows = seed["accounting:bill-payments"].rows;
const billAmtIdx = seed["accounting:vendor-bills"].cols.findIndex((c) => c[0] === "Amount") + 1;
const billPayBillIdx = seed["accounting:bill-payments"].cols.findIndex((c) => c[0] === "Bill") + 1;
const billPayAmtIdx = seed["accounting:bill-payments"].cols.findIndex((c) => c[0] === "Amount") + 1;
let apGrand = 0, apOpen = 0;
for (const b of billRows) {
  const paid = billPayRows
    .filter((p) => String(p[billPayBillIdx]) === "@sb:accounting:vendor-bills:" + b[0])
    .reduce((s, p) => s + (Number(p[billPayAmtIdx]) || 0), 0);
  const owed = Math.max(0, (Number(b[billAmtIdx]) || 0) - paid);
  if (owed > 0) { apGrand += owed; apOpen += 1; }
}
check("AP aging totals the open vendor bills", close(apGrand, 8450) && apOpen === 5,
  `${apOpen} open bills totalling ${money(apGrand)} (expected 5 bills, $8,450.00)`);

// Opening-balance note: retained earnings is the plug that balances the
// opening trial balance (the fictional sample openings never balanced).
const re = coaById.get("ac17");
console.log(`      note: retained earnings opening ${money(re[4])} is the plug balancing the opening trial balance.`);

if (failures.length) {
  console.error(`\nACCOUNTING CHECK FAILED: ${failures.length} failure(s)`);
  for (const f of failures) console.error("  - " + f);
  process.exit(1);
}
console.log("\nAll accounting checks passed.");
