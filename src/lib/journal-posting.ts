// Shared journal posting (Batch A P0, Dec 14, 2026).
//
// One balanced entry plus its lines, in one transaction on a
// checked-out pool client (db.withTransaction, audit F06), with the
// entry id, line ids, and JE number allocated atomically under a
// Postgres advisory transaction lock, so a second process cannot
// claim the same number either. The per-business period lock is
// taken before the period is read and held through commit, with the
// period rechecked after the inserts (audit F10): a posting either
// commits before a close lands or is refused with no rows. A failed
// posting leaves no entry and no lines.
//
// An entry is [id, number, date, memo, entity]; a line is [id, label,
// entryId, accountId, debit, credit, memo].
import { withDbTransaction, type ActusDb } from "./db";
import { insertMeta, localToday } from "./crm-server";
import { assertIsoDate, assertPeriodOpen, isIsoDate, lockPeriodBusiness } from "./period-close";

export const ENTRIES_DB = "accounting:journal-entries";
export const LINES_DB = "accounting:journal-lines";

const CREATED_BY = "Ron Burgundy";

// Serialize journal postings in this process for callers whose whole
// flow must not interleave with another posting in this process
// (bank-feed accept, Stripe payment, expense posting). Cross-process
// safety comes from the advisory locks inside the transaction, not
// from this queue. Callers that already own a transaction pass
// inTransaction.
let journalQueue: Promise<unknown> = Promise.resolve();
export function withJournalLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = journalQueue.then(fn, fn);
  journalQueue = run.catch(() => undefined);
  return run;
}

export type JournalLineInput = {
  accountId: string;
  debit: number;
  credit: number;
  label?: string | ((entryNumber: string) => string);
};

export type PostJournalEntryInput = {
  date: string;
  memo: string;
  entity: string;
  lines: JournalLineInput[];
  /** Entry number this posting reverses, for linked corrections. */
  reversalOf?: string;
  /** Caller already holds BEGIN and the journal lock. */
  inTransaction?: boolean;
};

export type PostedJournalEntry = {
  entryId: string;
  entryNumber: string;
  /** True when this entry was already reversed and nothing posted. */
  alreadyRecorded?: boolean;
};

async function maxSuffix(db: ActusDb, dbKey: string, pattern: RegExp, cellIdx: number | null): Promise<number> {
  const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?").all(dbKey)) as {
    id: string;
    cells: string;
  }[];
  let max = 0;
  for (const r of rows) {
    const value = cellIdx === null ? r.id : String((JSON.parse(r.cells) as unknown[])[cellIdx] ?? "");
    const m = pattern.exec(value);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max;
}

/**
 * Allocate the next entry id, JE number, and line ids. Call only
 * inside a transaction that holds the journal lock; the advisory
 * lock makes the scan-and-claim atomic across processes too.
 */
export async function allocateJournalIds(
  db: ActusDb,
  lineCount: number
): Promise<{ entryId: string; entryNumber: string; lineIds: string[] }> {
  await db.prepare("SELECT pg_advisory_xact_lock(hashtext('actus-journal-posting'))").get();
  const jeMax = await maxSuffix(db, ENTRIES_DB, /^je(\d+)$/, null);
  const numMax = await maxSuffix(db, ENTRIES_DB, /^JE-(\d+)$/, 1);
  const jlMax = await maxSuffix(db, LINES_DB, /^jl(\d+)$/, null);
  return {
    entryId: "je" + (jeMax + 1),
    entryNumber: "JE-" + (numMax + 1),
    lineIds: Array.from({ length: lineCount }, (_, i) => "jl" + (jlMax + 1 + i)),
  };
}

async function insertSeedRow(db: ActusDb, dbKey: string, id: string, cells: unknown[]): Promise<void> {
  const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(dbKey)) as {
    m: number;
  };
  await db
    .prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)")
    .run(dbKey, id, JSON.stringify(cells), pos.m + 1);
}

function validate(input: PostJournalEntryInput): JournalLineInput[] {
  if (!input.date) throw new Error("A journal entry needs a date.");
  // Strict calendar date: a malformed date would bypass the
  // period-close lock (which compares ISO strings) and land in the
  // books as an unparseable entry date.
  assertIsoDate(input.date, "Journal entry date");
  if (!input.memo) throw new Error("A journal entry needs a memo.");
  if (!input.entity) throw new Error("A journal entry needs a business.");
  if (!input.lines.length) throw new Error("A journal entry needs at least one line.");
  const round = (n: number) => Math.round(n * 100) / 100;
  const lines = input.lines.map((l) => ({ ...l, debit: round(l.debit), credit: round(l.credit) }));
  const debit = lines.reduce((s, l) => s + l.debit, 0);
  const credit = lines.reduce((s, l) => s + l.credit, 0);
  if (Math.abs(debit - credit) >= 0.005) {
    throw new Error(`Unbalanced journal entry: debits ${debit} != credits ${credit}.`);
  }
  if (debit <= 0) throw new Error("A journal entry must move money: debits and credits are both zero.");
  for (const l of lines) {
    if (!l.accountId) throw new Error("Every journal line needs an account.");
    if (l.debit < 0 || l.credit < 0) throw new Error("Journal line amounts must not be negative.");
    if (l.debit > 0 && l.credit > 0) throw new Error("A journal line is a debit or a credit, never both.");
  }
  return lines;
}

async function postInTransaction(db: ActusDb, input: PostJournalEntryInput): Promise<PostedJournalEntry> {
  const lines = validate(input);
  // Business lock before the period read, held through commit by the
  // surrounding transaction (audit F10).
  await lockPeriodBusiness(db, input.entity);
  await assertPeriodOpen(db, input.entity, input.date);
  const { entryId, entryNumber, lineIds } = await allocateJournalIds(db, lines.length);
  const memo = input.reversalOf ? `Reversal of ${input.reversalOf}: ${input.memo}` : input.memo;
  await insertSeedRow(db, ENTRIES_DB, entryId, [entryId, entryNumber, input.date, memo, input.entity]);
  await insertMeta(db, ENTRIES_DB, entryId, localToday(), CREATED_BY);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const label = typeof l.label === "function" ? l.label(entryNumber) : l.label || memo;
    await insertSeedRow(db, LINES_DB, lineIds[i], [lineIds[i], label, entryId, l.accountId, l.debit, l.credit, memo]);
    await insertMeta(db, LINES_DB, lineIds[i], localToday(), CREATED_BY);
  }
  // Recheck under the same lock before commit: if the period closed
  // in a way the lock ordering could not see, this throw rolls the
  // entry and its lines back instead of landing in a closed period.
  await assertPeriodOpen(db, input.entity, input.date);
  return { entryId, entryNumber };
}

export async function postJournalEntry(db: ActusDb, input: PostJournalEntryInput): Promise<PostedJournalEntry> {
  validate(input);
  if (input.inTransaction) return postInTransaction(db, input);
  return withDbTransaction(db, (tx) => postInTransaction(tx, input));
}

/**
 * Correct a posted entry with a linked reversal: same accounts,
 * debits and credits swapped, dated in an open period (the caller
 * picks the date; a closed-period date is refused by the lock).
 * The original entry is never edited or deleted.
 *
 * A06: reversing the same entry twice would move the books past
 * zero, so a second call returns the reversal that already exists
 * and posts nothing. The read, the existing-reversal check, and
 * the posting run in one transaction under a per-entry advisory
 * lock, so two managers reversing at once cannot both post. An
 * entry with no business is refused instead of defaulting into
 * the first business.
 */
export async function reverseJournalEntry(
  db: ActusDb,
  input: { entryId: string; date: string; memo?: string }
): Promise<PostedJournalEntry> {
  assertIsoDate(input.date, "Reversal date");
  return withDbTransaction(db, async (tx) => {
    await tx.prepare("SELECT pg_advisory_xact_lock(hashtext(?))").get("actus-reversal:" + input.entryId);
    const entryRow = (await tx
      .prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?")
      .get(ENTRIES_DB, input.entryId)) as { cells: string } | undefined;
    if (!entryRow) throw new Error("That journal entry does not exist.");
    const entry = JSON.parse(entryRow.cells) as unknown[];
    const originalDate = String(entry[2] ?? "");
    if (isIsoDate(originalDate) && input.date < originalDate) {
      throw new Error(
        `A reversal cannot be dated before the entry it reverses (${originalDate}). Pick the original date or a later date in an open period.`
      );
    }
    const entryNumber = String(entry[1] ?? input.entryId);
    const entity = String(entry[4] ?? "").trim();
    if (!entity) {
      throw new Error("That journal entry names no business, so its reversal cannot be posted safely. Review the entry first.");
    }
    const allEntries = (await tx.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?").all(ENTRIES_DB)) as {
      id: string; cells: string;
    }[];
    const prefix = `Reversal of ${entryNumber}:`;
    for (const row of allEntries) {
      const cells = JSON.parse(row.cells) as unknown[];
      if (String(cells[4] ?? "").trim() === entity && String(cells[3] ?? "").startsWith(prefix)) {
        return { entryId: row.id, entryNumber: String(cells[1] ?? row.id), alreadyRecorded: true };
      }
    }
    const lineRows = (await tx.prepare("SELECT cells FROM seed_rows WHERE db_key = ?").all(LINES_DB)) as {
      cells: string;
    }[];
    const lines: JournalLineInput[] = lineRows
      .map((r) => JSON.parse(r.cells) as unknown[])
      .filter((c) => String(c[2] ?? "") === input.entryId)
      .map((c) => ({
        accountId: String(c[3] ?? ""),
        debit: Number(c[5]) || 0,
        credit: Number(c[4]) || 0,
        label: (n: string) => n + " - reversal of " + entryNumber,
      }));
    if (!lines.length) throw new Error("That journal entry has no lines to reverse.");
    const posted = await postJournalEntry(tx, {
      date: input.date,
      memo: input.memo || String(entry[3] ?? entryNumber),
      entity,
      lines,
      reversalOf: entryNumber,
      inTransaction: true,
    });
    return { ...posted, alreadyRecorded: false };
  });
}
