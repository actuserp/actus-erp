// Bank feed posting (Dec 11, 2026, Batch 4): accepting a categorized
// bank feed transaction now posts it to the ledger, the way QuickBooks
// does. Before this batch, accept recorded the categorization only and
// never moved the books, so a connected bank fed an inbox, not the
// ledger.
//
// The entry is balanced and dated at the transaction date, in the
// entity of the bank account the transaction names:
//   money out (amount negative, the feed convention shared by CSV,
//   SimpleFIN, and, after the Plaid sign fix in src/lib/plaid.ts,
//   Plaid): Dr categorized account / Cr the bank's chart account.
//   money in (amount positive): Dr the bank's chart account / Cr the
//   categorized account.
// The bank's chart account is the per-bank-account mapping Batch 2
// added (custom_values col "coaAccount" on accounting:bank-accounts),
// falling back to the entity's Business checking account (code 1000),
// the same fallback the accounting report route uses.
//
// DOUBLE-POSTING GUARD: the posted entry id is written to
// bank_feed_txns.posted_entry (migration 0010) in the same transaction
// as the entry. Accepting a row that already posted returns the
// original entry and writes nothing. A row accepted before this batch
// (the seeded bf0 learning row) has status Accepted with no entry: it
// stays unposted forever and re-accepting it returns alreadyPosted
// with no entry, so the seeded anchors never move.
//
// The whole accept runs under the journal lock in one transaction
// (Batch A P0), so two accepts cannot interleave on the shared
// connection or claim the same journal number. The column is created
// here first with IF NOT EXISTS so accept still works on a database
// whose owner has not run `npm run db:migrate` yet.
import type { ActusDb } from "./db";
import { getDb } from "./db";
import { accountIdByCode, type CoaRow } from "./accounting";
import { feedTxnJson, type FeedTxnRow } from "./bank-feed";
import { postJournalEntry, withJournalLock } from "./journal-posting";

export const BANK_ACCOUNTS_DB = "accounting:bank-accounts";
export const COA_DB = "accounting:chart-of-accounts";

export type PostFeedTransactionResult = {
  ok: true;
  /** True when the row had already been accepted: nothing was posted. */
  alreadyPosted: boolean;
  entryId: string | null;
  entryNumber: string | null;
  txn: Record<string, unknown>;
};

export async function ensurePostedEntryColumn(db: ActusDb): Promise<void> {
  await db.exec("ALTER TABLE bank_feed_txns ADD COLUMN IF NOT EXISTS posted_entry TEXT");
}

type BankAccountRow = [string, string, string, number, string, string];

function bankAccountEntity(bankRow: BankAccountRow): string {
  return bankRow[5] == null || bankRow[5] === "" ? "Entity 1" : String(bankRow[5]);
}

async function readCoa(db: ActusDb): Promise<CoaRow[]> {
  return (
    (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ?").all(COA_DB)) as { cells: string }[]
  ).map((r) => JSON.parse(r.cells) as unknown as CoaRow);
}

async function bankChartAccount(db: ActusDb, bankRowId: string, entity: string, coa: CoaRow[]): Promise<string> {
  const saved = (await db
    .prepare("SELECT value FROM custom_values WHERE db_key = ? AND col_id = 'coaAccount' AND row_id = ?")
    .get(BANK_ACCOUNTS_DB, bankRowId)) as { value: string } | undefined;
  if (saved) {
    try {
      const v = JSON.parse(saved.value);
      if (typeof v === "string" && v) return v;
    } catch {
      // A non-string mapping is not a mapping; fall through.
    }
  }
  const fallback = accountIdByCode(coa, entity, "1000");
  if (!fallback) throw new Error("No Business checking account (code 1000) for entity " + entity + ".");
  return fallback;
}

async function entryNumberFor(db: ActusDb, entryId: string): Promise<string | null> {
  const row = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get("accounting:journal-entries", entryId)) as
    | { cells: string }
    | undefined;
  if (!row) return null;
  const cells = JSON.parse(row.cells) as unknown[];
  return typeof cells[1] === "string" ? cells[1] : null;
}

/**
 * Accept a feed transaction and post it. `accountId` is the categorized
 * chart account (the suggestion when omitted); `entity` is the active
 * entity the user accepted from, used to pick which bank account of
 * that name the transaction belongs to. Throws with a plain message
 * for every case the route turns into a 400/404.
 */
async function postFeedTransactionInTx(
  db: ActusDb,
  txnId: string,
  opts: { accountId?: string | null; entity?: string | null } = {}
): Promise<PostFeedTransactionResult> {
  await ensurePostedEntryColumn(db);
  const row = (await db.prepare("SELECT * FROM bank_feed_txns WHERE id = ?").get(txnId)) as FeedTxnRow | undefined;
  if (!row) throw new Error("unknown transaction");
  if (row.status === "Matched") {
    throw new Error("This transaction is already matched to the books.");
  }
  if (row.status === "Accepted") {
    // Idempotent re-accept: the entry posted the first time is the
    // answer. A pre-Batch 4 Accepted row has no entry; it stays
    // unposted and reports alreadyPosted with no entry.
    const entryId = row.posted_entry || null;
    const entryNumber = entryId ? await entryNumberFor(db, entryId) : null;
    const updated = (await db.prepare("SELECT * FROM bank_feed_txns WHERE id = ?").get(txnId)) as FeedTxnRow;
    return { ok: true, alreadyPosted: true, entryId, entryNumber, txn: feedTxnJson(updated) };
  }
  const accountId =
    typeof opts.accountId === "string" && opts.accountId ? opts.accountId : row.suggested_account;
  if (!accountId) {
    throw new Error("Pick an account first: this transaction has no suggested category.");
  }
  const known = await db
    .prepare("SELECT id FROM seed_rows WHERE db_key = ? AND id = ?")
    .get(COA_DB, accountId);
  if (!known) throw new Error("unknown account");
  const amount = Number(row.amount);
  if (!isFinite(amount) || amount === 0) {
    throw new Error("A zero-amount transaction has nothing to post.");
  }
  // The bank account the transaction names, in the accepting entity
  // when one matches that name there, else any account of that name.
  const bankRows = (
    (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ?").all(BANK_ACCOUNTS_DB)) as { cells: string }[]
  ).map((r) => JSON.parse(r.cells) as unknown as BankAccountRow);
  const named = bankRows.filter((b) => String(b[1]) === row.bank_account);
  if (!named.length) throw new Error("Unknown bank account: " + row.bank_account + ".");
  const bankRow =
    (opts.entity && named.find((b) => bankAccountEntity(b) === opts.entity)) || named[0];
  const entity = bankAccountEntity(bankRow);
  const coa = await readCoa(db);
  const bankCoaId = await bankChartAccount(db, String(bankRow[0]), entity, coa);
  const categorized = coa.find((c) => c[0] === accountId);
  const bankAccount = coa.find((c) => c[0] === bankCoaId);
  if (!bankAccount) throw new Error("The bank account has no chart account for entity " + entity + ".");
  const abs = Math.round(Math.abs(amount) * 100) / 100;
  const memo =
    "Bank transaction: " + row.payee + (row.description && row.description !== row.payee ? " - " + row.description : "");
  const catLabel = categorized ? categorized[2] + " " + categorized[1] : accountId;
  const bankLabel = bankAccount[2] + " " + bankAccount[1];
  const posted = await postJournalEntry(db, {
    inTransaction: true,
    date: row.date,
    memo: memo.slice(0, 200),
    entity,
    lines:
      amount < 0
        ? [
            { accountId, debit: abs, credit: 0, label: (n: string) => n + " - " + catLabel },
            { accountId: bankCoaId, debit: 0, credit: abs, label: (n: string) => n + " - " + bankLabel },
          ]
        : [
            { accountId: bankCoaId, debit: abs, credit: 0, label: (n: string) => n + " - " + bankLabel },
            { accountId, debit: 0, credit: abs, label: (n: string) => n + " - " + catLabel },
          ],
  });
  await db
    .prepare("UPDATE bank_feed_txns SET status = 'Accepted', account_id = ?, posted_entry = ? WHERE id = ?")
    .run(accountId, posted.entryId, txnId);
  const updated = (await db.prepare("SELECT * FROM bank_feed_txns WHERE id = ?").get(txnId)) as FeedTxnRow;
  return { ok: true, alreadyPosted: false, entryId: posted.entryId, entryNumber: posted.entryNumber, txn: feedTxnJson(updated) };
}

/** Accept through the shared database (route convenience). */
export async function acceptFeedTransaction(
  txnId: string,
  opts: { accountId?: string | null; entity?: string | null } = {}
): Promise<PostFeedTransactionResult> {
  return postFeedTransaction(getDb(), txnId, opts);
}

export async function postFeedTransaction(
  db: ActusDb,
  txnId: string,
  opts: { accountId?: string | null; entity?: string | null } = {}
): Promise<PostFeedTransactionResult> {
  return withJournalLock(async () => {
    await db.exec("BEGIN");
    try {
      const result = await postFeedTransactionInTx(db, txnId, opts);
      await db.exec("COMMIT");
      return result;
    } catch (err) {
      try { await db.exec("ROLLBACK"); } catch { /* nothing to roll back */ }
      throw err;
    }
  });
}
