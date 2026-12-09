// Native accounting (module 8) for service businesses: double-entry books
// computed from the chart of accounts plus journal lines. No inventory or
// stock flows: the quote-to-cash chain posts invoices, payments, and
// expenses straight to the ledger (see seed-data/seed.json).
//
// Canonical math, used by the seed validator and the /api/accounting route.
// The client (crm-app.js) mirrors this in plain JS; keep the two in sync
// and let scripts/check-accounting.mjs be the tie-breaker.
//
// MULTI-ENTITY: every report function takes an `entity` (default
// "Entity 1", the client's default state). A chart row belongs to the
// entity in its Entity column (blank means Entity 1); a journal line
// belongs to its entry's entity. Reports show only the active entity's
// chart and lines. Account identity across entities is by CODE, not id:
// Entity 2's chart is a copy whose ids are the Entity 1 id plus "-ent2"
// (see copyChartOfAccounts in src/lib/seed.ts), so any hardcoded Entity 1
// id (ac1, ac17, ...) would silently read the wrong entity's books.
// Cash accounts, receivables, payables, and retained earnings are all
// found by code in the entity-filtered chart instead.
//
// Conventions:
// - A chart-of-accounts Balance is the opening balance for balance-sheet
//   accounts (Asset/Liability/Equity) and year-to-date activity for
//   Income/Expense accounts.
// - A journal line is [id, entryId, accountId, debit, credit, memo].
//   Every entry must balance: total debits = total credits.
// - Normal balances: Asset/Expense accounts go up with debits,
//   Liability/Equity/Income accounts go up with credits.
// - Periods are "YYYY-MM" months, "YYYY-Qn" quarters, or "YYYY" years,
//   matched against the journal entry's date.

export type CoaRow = [string, string, string, string, number, string]; // id, label, code, type, opening, entity
export type EntryRow = [string, string, string, string, string]; // id, number, date, memo, entity
export type LineRow = [string, string, string, string, number, number, string]; // id, label, entry, account, debit, credit, memo

export const DEFAULT_ENTITY = "Entity 1";

/** Entity 1 ids of the seed template's cash accounts (codes 1000, 1010, 1020, 1110).
 *  Template only: Entity 2's copies have ids like "ac1-ent2", so cashFlow
 *  derives the active entity's cash ids from CASH_ACCOUNT_CODES below. */
export const CASH_ACCOUNTS = new Set(["ac1", "ac6", "ac7", "ac8"]); // 1000, 1010, 1020, 1110
/** Bank-account name -> CoA account id, for the Entity 1 seed template.
 *  Unused by the report math (the client bank-reconciliation view reads it
 *  by account name); kept as the template's mapping. Entity 2's bank
 *  account ("BPIC operating") has no entry here, so its ledger side is 0,
 *  which is correct while Entity 2 has no journal entries. */
export const BANK_ACCOUNT_MAP: Record<string, string> = {
  "Business checking": "ac1",
  "Savings reserve": "ac6",
  "Payroll account": "ac1", // No separate cash account in the CoA template; see note in the rec view.
  "Petty cash": "ac7",
};

/** Cash accounts, receivables, payables, and retained earnings are found
 *  by code in the active entity's chart, never by hardcoded id, because
 *  each entity's chart copy has its own ids. */
export const CASH_ACCOUNT_CODES = new Set(["1000", "1010", "1020", "1110"]);
export const RECEIVABLES_CODE = "1100"; // Accounts receivable
export const PAYABLES_CODE = "2000"; // Accounts payable
export const RETAINED_EARNINGS_CODE = "3010";

/** Entity of a chart row: the Entity column, blank meaning Entity 1. */
export function entityOfCoa(c: CoaRow): string {
  return c[5] == null || c[5] === "" ? DEFAULT_ENTITY : String(c[5]);
}

/** Entity of a journal entry: the Entity column, blank meaning Entity 1. */
export function entityOfEntry(e: EntryRow): string {
  return e[4] == null || e[4] === "" ? DEFAULT_ENTITY : String(e[4]);
}

/** The chart rows belonging to one entity, in chart order. */
export function coaForEntity(coa: CoaRow[], entity: string = DEFAULT_ENTITY): CoaRow[] {
  return coa.filter((c) => entityOfCoa(c) === entity);
}

/** Ids of the entity's cash accounts, by code. */
export function cashAccountIds(coa: CoaRow[], entity: string = DEFAULT_ENTITY): Set<string> {
  return new Set(coaForEntity(coa, entity).filter((c) => CASH_ACCOUNT_CODES.has(c[2])).map((c) => c[0]));
}

/** Id of one account in the entity's chart, by code (undefined when the
 *  entity's chart has no account with that code). */
export function accountIdByCode(coa: CoaRow[], entity: string, code: string): string | undefined {
  return coaForEntity(coa, entity).find((c) => c[2] === code)?.[0];
}

export function entryPeriod(date: string, period: string): boolean {
  if (!date) return false;
  if (/^\d{4}-\d{2}$/.test(period)) return date.slice(0, 7) === period;
  if (/^\d{4}$/.test(period)) return date.slice(0, 4) === period;
  const q = period.match(/^(\d{4})-Q([1-4])$/);
  if (q) {
    const m = Number(date.slice(5, 7));
    return date.slice(0, 4) === q[1] && Math.ceil(m / 3) === Number(q[2]);
  }
  return false;
}

export function entryTotals(lines: LineRow[]): Map<string, { debit: number; credit: number }> {
  const out = new Map<string, { debit: number; credit: number }>();
  for (const l of lines) {
    const t = out.get(l[2]) || { debit: 0, credit: 0 };
    t.debit += Number(l[4]) || 0;
    t.credit += Number(l[5]) || 0;
    out.set(l[2], t);
  }
  return out;
}

/** Throw if any journal entry does not balance. Called at seed time. */
export function validateJournalEntries(entries: EntryRow[], lines: LineRow[]): void {
  const totals = entryTotals(lines);
  for (const e of entries) {
    const t = totals.get(e[0]) || { debit: 0, credit: 0 };
    if (Math.abs(t.debit - t.credit) > 0.005) {
      throw new Error(
        `Unbalanced journal entry ${e[1]} (${e[0]}): debits ${t.debit} != credits ${t.credit}. ` +
          `Seed refused: fix the lines in seed-data/seed.json before seeding.`
      );
    }
  }
  const known = new Set(entries.map((e) => e[0]));
  for (const l of lines) {
    if (!known.has(l[2])) throw new Error(`Journal line ${l[0]} points at unknown entry ${l[2]}.`);
  }
}

/** Net movement (debit - credit) on one account's lines, optionally in a
 *  period. Only lines whose entry belongs to `entity` count: a journal
 *  line belongs to its entry's entity. */
export function accountMovement(
  lines: LineRow[],
  entriesById: Map<string, EntryRow>,
  accountId: string,
  period?: string,
  entity: string = DEFAULT_ENTITY
): number {
  let net = 0;
  for (const l of lines) {
    if (l[3] !== accountId) continue;
    // The entry must exist in the map passed in. The balance sheet passes
    // a scoped map (entries up to the period end), so lines from later
    // entries are skipped even when no period filter is given.
    const e = entriesById.get(l[2]);
    if (!e) continue;
    if (entityOfEntry(e) !== entity) continue;
    if (period && !entryPeriod(e[2], period)) continue;
    net += (Number(l[4]) || 0) - (Number(l[5]) || 0);
  }
  return net;
}

/** Current balance of an account: opening, signed by its normal balance. */
export function accountBalance(
  coa: CoaRow[],
  lines: LineRow[],
  entriesById: Map<string, EntryRow>,
  accountId: string,
  entity: string = DEFAULT_ENTITY
): number {
  const row = coa.find((c) => c[0] === accountId);
  if (!row) return 0;
  const opening = Number(row[4]) || 0;
  const movement = accountMovement(lines, entriesById, accountId, undefined, entity);
  // Asset/Expense are debit-normal: balance = opening + (debits - credits).
  // Liability/Equity/Income are credit-normal: balance = opening + (credits - debits).
  return row[3] === "Asset" || row[3] === "Expense" ? opening + movement : opening - movement;
}

export type PL = {
  income: { accountId: string; label: string; amount: number }[];
  expenses: { accountId: string; label: string; amount: number }[];
  incomeTotal: number;
  expenseTotal: number;
  net: number;
};

export function profitAndLoss(
  coa: CoaRow[],
  lines: LineRow[],
  entriesById: Map<string, EntryRow>,
  period: string,
  entity: string = DEFAULT_ENTITY
): PL {
  // A full-year period is year-to-date, so it includes the opening
  // year-to-date activity on Income/Expense accounts; a month or quarter
  // shows only that period's journal activity.
  const includeOpening = /^\d{4}$/.test(period);
  const income: PL["income"] = [];
  const expenses: PL["expenses"] = [];
  for (const c of coaForEntity(coa, entity)) {
    const movement = accountMovement(lines, entriesById, c[0], period, entity);
    if (c[3] === "Income") {
      const amount = -movement + (includeOpening ? Number(c[4]) || 0 : 0);
      if (amount !== 0) income.push({ accountId: c[0], label: c[1], amount });
    } else if (c[3] === "Expense") {
      const amount = movement + (includeOpening ? Number(c[4]) || 0 : 0);
      if (amount !== 0) expenses.push({ accountId: c[0], label: c[1], amount });
    }
  }
  const incomeTotal = income.reduce((s, x) => s + x.amount, 0);
  const expenseTotal = expenses.reduce((s, x) => s + x.amount, 0);
  return { income, expenses, incomeTotal, expenseTotal, net: incomeTotal - expenseTotal };
}

export type BalanceSheet = {
  assets: { accountId: string; label: string; amount: number }[];
  liabilities: { accountId: string; label: string; amount: number }[];
  equity: { accountId: string; label: string; amount: number }[];
  assetTotal: number;
  liabilityTotal: number;
  equityTotal: number;
  ytdNet: number;
  balanced: boolean;
};

/**
 * Balance sheet as of the end of a period: opening balances plus all
 * journal activity up to and including that period, with the period's
 * P&L net folded into retained earnings (code 3010 in the active
 * entity's chart, never a hardcoded id) so the sheet balances.
 * Pass period "" for all activity. Only the entity's own accounts are
 * listed, and $0 rows are dropped (they add nothing to any total).
 */
export function balanceSheet(
  coa: CoaRow[],
  lines: LineRow[],
  entriesById: Map<string, EntryRow>,
  period: string,
  entity: string = DEFAULT_ENTITY
): BalanceSheet {
  const inScope = (date: string): boolean => {
    if (!period) return true;
    if (/^\d{4}-\d{2}$/.test(period)) return date.slice(0, 7) <= period;
    if (/^\d{4}$/.test(period)) return date.slice(0, 4) <= period;
    const q = period.match(/^(\d{4})-Q([1-4])$/);
    if (q) return date.slice(0, 4) < q[1] || (date.slice(0, 4) === q[1] && Math.ceil(Number(date.slice(5, 7)) / 3) <= Number(q[2]));
    return true;
  };
  const scoped = new Map<string, EntryRow>();
  for (const [id, e] of entriesById) if (entityOfEntry(e) === entity && inScope(e[2])) scoped.set(id, e);
  // Year-to-date net through the period end: opening Income/Expense
  // year-to-date activity plus the scoped journal activity. That net is
  // what retained earnings must hold for the sheet to balance.
  const entityCoa = coaForEntity(coa, entity);
  let ytdNet = 0;
  for (const c of entityCoa) {
    const movement = accountMovement(lines, scoped, c[0], undefined, entity);
    if (c[3] === "Income") ytdNet += (Number(c[4]) || 0) - movement;
    else if (c[3] === "Expense") ytdNet -= (Number(c[4]) || 0) + movement;
  }
  const assets: BalanceSheet["assets"] = [];
  const liabilities: BalanceSheet["liabilities"] = [];
  const equity: BalanceSheet["equity"] = [];
  for (const c of entityCoa) {
    const bal = accountBalance(coa, lines, scoped, c[0], entity);
    if (c[3] === "Asset") assets.push({ accountId: c[0], label: c[1], amount: bal });
    else if (c[3] === "Liability") liabilities.push({ accountId: c[0], label: c[1], amount: bal });
    else if (c[3] === "Equity") {
      // Retained earnings holds the year-to-date P&L net on top of its
      // opening balance (which is the plug that balances the opening
      // trial balance; see the seed data). It is found by code 3010 in
      // this entity's chart, not by the Entity 1 id ac17.
      const amount = c[2] === RETAINED_EARNINGS_CODE ? bal + ytdNet : bal;
      equity.push({ accountId: c[0], label: c[1], amount });
    }
  }
  // Only rows with data appear: a $0 row adds nothing to its total, so
  // dropping it leaves every total unchanged (same as the client).
  const nonZero = <T extends { amount: number }>(rows: T[]): T[] => rows.filter((x) => Math.abs(x.amount) >= 0.005);
  const nzAssets = nonZero(assets);
  const nzLiabilities = nonZero(liabilities);
  const nzEquity = nonZero(equity);
  const assetTotal = nzAssets.reduce((s, x) => s + x.amount, 0);
  const liabilityTotal = nzLiabilities.reduce((s, x) => s + x.amount, 0);
  const equityTotal = nzEquity.reduce((s, x) => s + x.amount, 0);
  return { assets: nzAssets, liabilities: nzLiabilities, equity: nzEquity, assetTotal, liabilityTotal, equityTotal, ytdNet, balanced: Math.abs(assetTotal - liabilityTotal - equityTotal) < 0.01 };
}

function periodYear(period: string): string {
  return period.slice(0, 4);
}

export { periodYear };

export type CashFlow = {
  operatingIn: number;
  operatingOut: number;
  financingIn: number;
  financingOut: number;
  otherIn: number;
  otherOut: number;
  net: number;
};

/**
 * Cash flow for a period from journal lines touching the entity's cash
 * accounts. Cash accounts are found by code (1000, 1010, 1020, 1110) in
 * the entity's chart, not by the Entity 1 ids: Entity 2's copies are
 * "ac1-ent2" and friends, and a hardcoded id set would silently report
 * $0 cash flow for every other entity. The other side of each cash line
 * decides the bucket: an Asset/Liability counterpart other than
 * receivables (1100) / payables (2000) is investing/other, an Equity
 * counterpart (owner draw, contributions) is financing, everything else
 * (income, expense, receivables, payables) is operating. Only lines
 * whose entry belongs to the entity count.
 */
export function cashFlow(
  coa: CoaRow[],
  lines: LineRow[],
  entriesById: Map<string, EntryRow>,
  period: string,
  entity: string = DEFAULT_ENTITY
): CashFlow {
  const typeById = new Map(coa.map((c) => [c[0], c[3]]));
  const cashIds = cashAccountIds(coa, entity);
  const receivablesId = accountIdByCode(coa, entity, RECEIVABLES_CODE);
  const payablesId = accountIdByCode(coa, entity, PAYABLES_CODE);
  const out: CashFlow = { operatingIn: 0, operatingOut: 0, financingIn: 0, financingOut: 0, otherIn: 0, otherOut: 0, net: 0 };
  const linesByEntry = new Map<string, LineRow[]>();
  for (const l of lines) {
    const arr = linesByEntry.get(l[2]) || [];
    arr.push(l);
    linesByEntry.set(l[2], arr);
  }
  for (const l of lines) {
    if (!cashIds.has(l[3])) continue;
    const e = entriesById.get(l[2]);
    if (!e || entityOfEntry(e) !== entity || !entryPeriod(e[2], period)) continue;
    const debit = Number(l[4]) || 0;
    const credit = Number(l[5]) || 0;
    if (debit === 0 && credit === 0) continue;
    const others = (linesByEntry.get(l[2]) || []).filter((x) => x[3] !== l[3]);
    const counterpart = others[0];
    const cType = counterpart ? typeById.get(counterpart[3]) : undefined;
    let bucket: "operating" | "financing" | "other" = "operating";
    if (cType === "Equity") bucket = "financing";
    else if (cType === "Asset" && counterpart && counterpart[3] !== receivablesId) bucket = "other";
    else if (cType === "Liability" && counterpart && counterpart[3] !== payablesId) bucket = "other";
    if (debit > 0) out[bucket + "In" as "operatingIn" | "financingIn" | "otherIn"] += debit;
    if (credit > 0) out[bucket + "Out" as "operatingOut" | "financingOut" | "otherOut"] += credit;
  }
  out.net = out.operatingIn + out.financingIn + out.otherIn - out.operatingOut - out.financingOut - out.otherOut;
  return out;
}

/** Trial balance: total debits and credits across the entity's lines plus
 *  its chart openings. When `entriesById` is passed, only lines whose
 *  entry belongs to the entity count; without it every line counts (the
 *  old whole-book behaviour, kept for the seed-time whole-book check). */
export function trialBalance(
  coa: CoaRow[],
  lines: LineRow[],
  entriesById?: Map<string, EntryRow>,
  entity: string = DEFAULT_ENTITY
): { debits: number; credits: number; balanced: boolean } {
  let debits = 0;
  let credits = 0;
  for (const c of coaForEntity(coa, entity)) {
    const opening = Number(c[4]) || 0;
    if (c[3] === "Asset" || c[3] === "Expense") debits += opening;
    else credits += opening;
  }
  for (const l of lines) {
    if (entriesById) {
      const e = entriesById.get(l[2]);
      if (!e || entityOfEntry(e) !== entity) continue;
    }
    debits += Number(l[4]) || 0;
    credits += Number(l[5]) || 0;
  }
  return { debits, credits, balanced: Math.abs(debits - credits) < 0.01 };
}
