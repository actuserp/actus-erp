// Persist the journal-entry repair (Dec 10, 2026, Batch 2).
//
// POST /api/accounting/repair inserts the missing journal-entry rows
// for orphan journal lines, using the same synthesis as the
// /api/accounting reports (see src/lib/journal-repair.ts): the number
// from the lines' labels, the date from the source document that names
// the entry, the entity from the chart account the lines touch. It
// only inserts ids that do not exist yet, so it is idempotent and a
// second call repairs nothing. It never changes or deletes an existing
// row, and it never touches any other table: on a healthy book it
// inserts nothing and reports repaired 0.
import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import type { CoaRow, EntryRow, LineRow } from "@/lib/accounting";
import { collectEntrySources, synthesizeMissingEntries } from "@/lib/journal-repair";
import { insertSeedRow } from "@/lib/automation/store";

export const dynamic = "force-dynamic";

async function rows(db: ReturnType<typeof getDb>, key: string): Promise<unknown[][]> {
  return (
    (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC").all(key)) as { cells: string }[]
  ).map((r) => JSON.parse(r.cells) as unknown[]);
}

export async function POST() {
  const db = getDb();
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
  const missing = synthesizeMissingEntries(entries, lines, sources, coa);
  await db.exec("BEGIN");
  try {
    for (const e of missing) {
      await insertSeedRow(db, "accounting:journal-entries", e[0], [e[0], e[1], e[2], e[3], e[4]]);
    }
    await db.exec("COMMIT");
  } catch (err) {
    try {
      await db.exec("ROLLBACK");
    } catch {
      // Nothing to roll back.
    }
    throw err;
  }
  return jsonResponse({ ok: true, repaired: missing.length, ids: missing.map((e) => e[0]) });
}
