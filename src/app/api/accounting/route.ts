// Computed accounting reports from the live database: trial balance,
// profit and loss, balance sheet, cash flow, and bank reconciliation.
// All figures come from the chart of accounts plus journal lines
// (see src/lib/accounting.ts); nothing here is stored or hand-edited.
// Pass ?entity=Entity%202 for the other entity's books; the default is
// Entity 1, matching the client's default state. Every report, the
// account list, the entry list, and the bank rows are filtered to that
// entity, the same way the client filters its views.
//
// Orphan journal lines (Dec 10, 2026, Batch 2): the live install lost
// its journal-entry rows while the lines survived, so a plain join
// reads $0. The reports below read the entries with the repair from
// src/lib/journal-repair.ts applied in memory: a line whose entry is
// missing is dated from the source document that names the entry, so
// the books read again with no write. POST /api/accounting/repair
// persists the same rows. A healthy book is untouched: the synthesis
// returns [] when nothing is orphaned.
//
// Dec 11, 2026 follow-up: the Batch 2 repair attributed the orphan
// books to Entity 1, which was deleted and is not selectable, and the
// lines referenced Entity 1's chart ids, which no live entity's chart
// carries. The reports below now use repairBooks, which re-homes the
// orphan books to the Demo entity (or the active entity when there is
// none) and translates the orphan lines' account ids to that entity's
// chart, so the books read under an entity the user can select.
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
import { collectEntrySources, repairBooks, synthesizeMissingEntries, type RepairEntity } from "@/lib/journal-repair";
import { isResponse, requireBusinessSession } from "@/lib/route-auth";

export const dynamic = "force-dynamic";

async function rows(db: ReturnType<typeof getDb>, key: string): Promise<unknown[][]> {
  return (
    (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC").all(key)) as { cells: string }[]
  ).map((r) => JSON.parse(r.cells) as unknown[]);
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  // Audit Batch 1: reports are one business's books. The handler, not
  // middleware alone, proves an Active profile assigned to that
  // business; a cross-business request is 403, never a fallback.
  const gate = await requireBusinessSession(req, url.searchParams.get("entity"));
  if (isResponse(gate)) return gate;
  const db = getDb();
  const period = url.searchParams.get("period") || "2026-12";
  const entity = gate.entity;
  const coa = (await rows(db, "accounting:chart-of-accounts")) as unknown as CoaRow[];
  const entries = (await rows(db, "accounting:journal-entries")) as unknown as EntryRow[];
  const lines = (await rows(db, "accounting:journal-lines")) as unknown as LineRow[];
  const sources = collectEntrySources({
    invoices: await rows(db, "accounting:invoices-and-payments"),
    payments: await rows(db, "accounting:payments"),
    expenses: await rows(db, "accounting:expenses-and-receipts"),
    billPayments: await rows(db, "accounting:bill-payments"),
    bankTransactions: await rows(db, "accounting:bank-transactions"),
    payRuns: await rows(db, "hr:payroll"),
  });
  // Reports read the repaired books: on a healthy book this is the
  // stored list unchanged, so the anchors cannot move. The repair
  // re-homes orphan books to the Demo entity (or the active entity
  // when there is none), translates the orphan lines' account ids to
  // that entity's chart, and carries the original entity's opening
  // balances into the home entity's chart (a new entity's chart copy
  // starts with zero openings, so without the carry the trial balance
  // and balance sheet read only the journal lines). The report
  // functions below take the repaired lines and the repaired chart.
  const entityRows = (await rows(db, "users:entities")) as unknown[][];
  const entities: RepairEntity[] = entityRows.map((r) => ({
    id: String(r[0] || ""),
    tag: String(r[1] || ""),
    status: String(r[8] || ""),
    legalName: String(r[2] || ""),
  }));
  const { entries: repairedEntries, lines: repairedLines, coa: repairedCoa, homeCoaRowsAdded } = repairBooks(entries, lines, sources, coa, {
    entities,
    activeEntity: entity,
  });
  const repaired = synthesizeMissingEntries(entries, lines, sources, coa, { entities, activeEntity: entity });
  const entriesById = new Map(repairedEntries.map((e) => [e[0], e]));
  const entityCoa = coaForEntity(repairedCoa, entity);
  const entityEntries = repairedEntries.filter((e) => entityOfEntry(e) === entity);
  const totals = entryTotals(repairedLines);
  const balances = entityCoa.map((c) => ({
    id: c[0],
    label: c[1],
    code: c[2],
    type: c[3],
    opening: c[4],
    balance: accountBalance(repairedCoa, repairedLines, entriesById, c[0], entity),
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
  // Join on business AND account: two businesses can both have a
  // "Business checking" account, and a name-only join leaked the
  // other business's transactions into this report. The transaction
  // Entity cell (index 9, blank means the default entity) must match
  // as well as the account name.
  const entityBankTx = bankTx.filter((b) => {
    const tag = b[9] == null || b[9] === "" ? DEFAULT_ENTITY : String(b[9]);
    return tag === entity && entityBankNames.has(b[3]);
  });
  // Per-bank-account chart mapping (Batch 2): the CoA account id saved
  // for each bank account in custom_values (col "coaAccount"), chosen
  // in the reconciliation view. Falls back to the entity's Business
  // checking account (code 1000) for an unmapped account, so the sample
  // BPIC operating account links to Business checking until the user
  // picks otherwise. The old name-keyed constant is gone.
  const mappingRows = (await db
    .prepare("SELECT row_id, value FROM custom_values WHERE db_key = 'accounting:bank-accounts' AND col_id = 'coaAccount'")
    .all()) as { row_id: string; value: string }[];
  const savedMapping = new Map<string, string>();
  for (const r of mappingRows) {
    try {
      const v = JSON.parse(r.value);
      if (typeof v === "string" && v) savedMapping.set(r.row_id, v);
    } catch {
      // A non-JSON value is not a mapping.
    }
  }
  const cashId = coaForEntity(repairedCoa, entity).find((c) => c[2] === "1000")?.[0] || "";
  const bankMappings: Record<string, string> = {};
  const entityCoaIds = new Set(entityCoa.map((c) => c[0]));
  for (const b of entityBankAccounts) {
    const saved = savedMapping.get(String(b[0]));
    // A saved mapping that points at another business's chart account
    // is ignored: the join stays inside this business.
    bankMappings[String(b[0])] = saved && entityCoaIds.has(saved) ? saved : cashId;
  }
  return jsonResponse({
    period,
    entity,
    trialBalance: trialBalance(repairedCoa, repairedLines, entriesById, entity),
    profitAndLoss: profitAndLoss(repairedCoa, repairedLines, entriesById, period, entity),
    balanceSheet: balanceSheet(repairedCoa, repairedLines, entriesById, period, entity),
    cashFlow: cashFlow(repairedCoa, repairedLines, entriesById, period, entity),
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
    bankMappings,
    repairedEntries: repaired.map((e) => ({ id: e[0], number: e[1], date: e[2] })),
    homeCoaRowsAdded,
    // Lines whose entry was missing and is now read through a repaired
    // entry. Zero on a healthy book.
    orphanLines: (() => {
      const repairedIds = new Set(repaired.map((e) => e[0]));
      return repairedLines.filter((l) => repairedIds.has(l[2])).length;
    })(),
  });
}
