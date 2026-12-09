// Computed accounting reports from the live database: trial balance,
// profit and loss, balance sheet, cash flow, and bank reconciliation.
// All figures come from the chart of accounts plus journal lines
// (see src/lib/accounting.ts); nothing here is stored or hand-edited.
// Pass ?entity=Entity%202 for the other entity's books; the default is
// Entity 1, matching the client's default state. Every report, the
// account list, the entry list, and the bank rows are filtered to that
// entity, the same way the client filters its views.
import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import {
  DEFAULT_ENTITY,
  accountBalance,
  balanceSheet,
  cashFlow,
  coaForEntity,
  entityOfEntry,
  entryTotals,
  profitAndLoss,
  trialBalance,
} from "@/lib/accounting";
import type { CoaRow, EntryRow, LineRow } from "@/lib/accounting";

export const dynamic = "force-dynamic";

async function rows(db: ReturnType<typeof getDb>, key: string): Promise<unknown[][]> {
  return (
    (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC").all(key)) as { cells: string }[]
  ).map((r) => JSON.parse(r.cells) as unknown[]);
}

export async function GET(req: Request) {
  const db = getDb();
  const url = new URL(req.url);
  const period = url.searchParams.get("period") || "2026-12";
  const entity = url.searchParams.get("entity") || DEFAULT_ENTITY;
  const coa = (await rows(db, "accounting:chart-of-accounts")) as unknown as CoaRow[];
  const entries = (await rows(db, "accounting:journal-entries")) as unknown as EntryRow[];
  const lines = (await rows(db, "accounting:journal-lines")) as unknown as LineRow[];
  const entriesById = new Map(entries.map((e) => [e[0], e]));
  const entityCoa = coaForEntity(coa, entity);
  const entityEntries = entries.filter((e) => entityOfEntry(e) === entity);
  const totals = entryTotals(lines);
  const balances = entityCoa.map((c) => ({
    id: c[0],
    label: c[1],
    code: c[2],
    type: c[3],
    opening: c[4],
    balance: accountBalance(coa, lines, entriesById, c[0], entity),
  }));
  const bankTx = (await rows(db, "accounting:bank-transactions")) as unknown[][];
  const bankAccounts = (await rows(db, "accounting:bank-accounts")) as unknown[][];
  // Bank accounts carry an Entity column (index 5, blank means Entity 1),
  // the same rule the client's bank-reconciliation view uses; a
  // transaction belongs to the entity of the bank account it names.
  const entityBankAccounts = bankAccounts.filter((b) => {
    const tag = b[5] == null || b[5] === "" ? DEFAULT_ENTITY : String(b[5]);
    return tag === entity;
  });
  const entityBankNames = new Set(entityBankAccounts.map((b) => b[1]));
  const entityBankTx = bankTx.filter((b) => entityBankNames.has(b[3]));
  return jsonResponse({
    period,
    entity,
    trialBalance: trialBalance(coa, lines, entriesById, entity),
    profitAndLoss: profitAndLoss(coa, lines, entriesById, period, entity),
    balanceSheet: balanceSheet(coa, lines, entriesById, period, entity),
    cashFlow: cashFlow(coa, lines, entriesById, period, entity),
    accounts: balances,
    entries: entityEntries.map((e) => ({
      id: e[0],
      number: e[1],
      date: e[2],
      memo: e[3],
      debit: totals.get(e[0])?.debit ?? 0,
      credit: totals.get(e[0])?.credit ?? 0,
      balanced: Math.abs((totals.get(e[0])?.debit ?? 0) - (totals.get(e[0])?.credit ?? 0)) < 0.005,
    })),
    bankAccounts: entityBankAccounts.map((b) => ({ id: b[0], name: b[1], bank: b[2], balance: b[3], status: b[4] })),
    bankTransactions: entityBankTx.map((b) => ({
      id: b[0],
      number: b[1],
      date: b[2],
      account: b[3],
      description: b[4],
      amount: b[5],
      type: b[6],
      status: b[7],
      entry: b[8] || null,
    })),
  });
}
