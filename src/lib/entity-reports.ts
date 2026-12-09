// Combined (group) P&L and Balance Sheet across entities — Part 3.
// Shared computation contract with the native-accounting build
// (src/lib/accounting.ts): a chart-of-accounts Balance is the opening
// balance for balance-sheet accounts and year-to-date activity for
// Income/Expense accounts. So the combined P&L is year-to-date:
//   income = Income opening activity + sum(Credit - Debit) on
//     Income-account lines;
//   expenses = Expense opening activity + sum(Debit - Credit) on
//     Expense-account lines; net = income - expenses.
//   Balance sheet: Assets = sum(Debit - Credit) on Asset lines + opening
//   balances; Liabilities + Equity = sum(Credit - Debit) on Liability /
//   Equity lines + opening balances. The year-to-date net income is
//   carried into the equity side (retained earnings holds it, as in the
//   native balance sheet), so a sheet built from complete opening
//   balances balances; with genuinely incomplete opening balances the
//   report shows the difference honestly instead of forcing it to zero.
// Intercompany balances are NOT eliminated in v1 (ERPNext's honest label),
// and consolidation assumes the same fiscal calendar in all entities.

export type CoaRow = {
  id: string;
  name: string;
  code: string;
  type: "Asset" | "Liability" | "Equity" | "Income" | "Expense" | string;
  balance: number;
  entity: string;
};

export type JournalLine = {
  id: string;
  entry: string;
  account: string;
  debit: number;
  credit: number;
};

export type EntityInfo = {
  tag: string;
  legalName: string;
  currency: string;
  fiscalYearEnd: string;
  invoicePrefix: string;
};

export type EntityPL = { income: number; expenses: number; net: number };
export type EntityBS = {
  assets: number;
  liabilities: number;
  equity: number;
  netIncome: number;
  totalLiabEquity: number;
  difference: number;
  balanced: boolean;
};

export type CombinedReports = {
  entities: EntityInfo[];
  profitAndLoss: Record<string, EntityPL> & { total: EntityPL };
  balanceSheet: Record<string, EntityBS> & { total: EntityBS };
  unmappedLines: number;
  notes: string[];
};

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export function computeCombinedReports(coa: CoaRow[], lines: JournalLine[], entities: EntityInfo[]): CombinedReports {
  const byId = new Map(coa.map((a) => [a.id, a]));
  const tags = entities.length ? entities.map((e) => e.tag) : [...new Set(coa.map((a) => a.entity))];
  const pl: Record<string, EntityPL> = {};
  const bs: Record<string, EntityBS> = {};
  for (const t of tags) {
    pl[t] = { income: 0, expenses: 0, net: 0 };
    bs[t] = { assets: 0, liabilities: 0, equity: 0, netIncome: 0, totalLiabEquity: 0, difference: 0, balanced: true };
  }
  // Opening balances: balance-sheet accounts open on the balance sheet;
  // Income/Expense balances are year-to-date activity, so they open on
  // the P&L (the combined P&L is year-to-date, the same convention as
  // the native full-year P&L). Without them the balance sheet would show
  // a phantom imbalance equal to the opening P&L activity.
  for (const a of coa) {
    const p = pl[a.entity];
    const b = bs[a.entity];
    if (!p || !b) continue;
    if (a.type === "Asset") b.assets += num(a.balance);
    else if (a.type === "Liability") b.liabilities += num(a.balance);
    else if (a.type === "Equity") b.equity += num(a.balance);
    else if (a.type === "Income") p.income += num(a.balance);
    else if (a.type === "Expense") p.expenses += num(a.balance);
  }
  let unmappedLines = 0;
  for (const l of lines) {
    const a = byId.get(l.account);
    if (!a) { unmappedLines += 1; continue; }
    const p = pl[a.entity];
    const b = bs[a.entity];
    if (!p || !b) continue;
    const d = num(l.debit);
    const c = num(l.credit);
    if (a.type === "Income") p.income += c - d;
    else if (a.type === "Expense") p.expenses += d - c;
    else if (a.type === "Asset") b.assets += d - c;
    else if (a.type === "Liability") b.liabilities += c - d;
    else if (a.type === "Equity") b.equity += c - d;
  }
  const sumPL = (key: "income" | "expenses" | "net") =>
    tags.reduce((s, t) => s + pl[t][key], 0);
  const sumBS = (key: "assets" | "liabilities" | "equity" | "netIncome" | "totalLiabEquity" | "difference") =>
    tags.reduce((s, t) => s + bs[t][key], 0);
  for (const t of tags) {
    pl[t].net = pl[t].income - pl[t].expenses;
    bs[t].netIncome = pl[t].net;
    bs[t].totalLiabEquity = bs[t].liabilities + bs[t].equity + bs[t].netIncome;
    bs[t].difference = bs[t].assets - bs[t].totalLiabEquity;
    bs[t].balanced = Math.abs(bs[t].difference) < 0.005;
  }
  const totalPL: EntityPL = { income: sumPL("income"), expenses: sumPL("expenses"), net: 0 };
  totalPL.net = totalPL.income - totalPL.expenses;
  const totalBS: EntityBS = {
    assets: sumBS("assets"),
    liabilities: sumBS("liabilities"),
    equity: sumBS("equity"),
    netIncome: sumBS("netIncome"),
    totalLiabEquity: 0,
    difference: 0,
    balanced: true,
  };
  totalBS.totalLiabEquity = totalBS.liabilities + totalBS.equity + totalBS.netIncome;
  totalBS.difference = totalBS.assets - totalBS.totalLiabEquity;
  totalBS.balanced = Math.abs(totalBS.difference) < 0.005;
  return {
    entities,
    profitAndLoss: { ...pl, total: totalPL },
    balanceSheet: { ...bs, total: totalBS },
    unmappedLines,
    notes: [
      "Intercompany balances are NOT eliminated. A sale from one entity to another counts in both entities' figures, so the total double-counts internal trade.",
      "Consolidation assumes the same fiscal calendar in all entities (v1). Fiscal year-end is stored per entity; different calendars are not reconciled.",
      "P&L is year-to-date: opening Income/Expense activity on the chart of accounts plus all journal lines, the same convention as the native full-year P&L.",
    ],
  };
}
