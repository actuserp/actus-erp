// Shared journal posting (Dec 11, 2026, Batch 4): the one place that
// writes a balanced journal entry plus its lines, following the seed
// pattern exactly (see src/lib/stripe-payments.ts, which predates this
// module and keeps its own local copy; new posting paths use this one).
//
// An entry is [id, number, date, memo, entity]; a line is [id, label,
// entryId, accountId, debit, credit, memo]. The entry must balance to
// the cent and must not be all zeros, or the write fails before
// anything is inserted. Ids are jeN / jlN after the highest present;
// numbers are JE-N after the highest present.
import type { ActusDb } from "./db";
import { insertMeta, localToday } from "./crm-server";

export const ENTRIES_DB = "accounting:journal-entries";
export const LINES_DB = "accounting:journal-lines";

const CREATED_BY = "Ron Burgundy";

export type JournalLineInput = {
  accountId: string;
  debit: number;
  credit: number;
  /** Line label, e.g. "JE-1042 - 5200 Rent expense". A function receives
   *  the entry number once it is known, so callers can build the
   *  seed-pattern label without guessing the number first. Defaults to
   *  the memo. */
  label?: string | ((entryNumber: string) => string);
};

export type PostJournalEntryInput = {
  date: string;
  memo: string;
  entity: string;
  lines: JournalLineInput[];
};

export type PostedJournalEntry = {
  entryId: string;
  entryNumber: string;
};

async function nextId(db: ActusDb, dbKey: string, prefix: string): Promise<string> {
  const rows = (await db.prepare("SELECT id FROM seed_rows WHERE db_key = ?").all(dbKey)) as { id: string }[];
  let max = 0;
  for (const r of rows) {
    const m = r.id.match(new RegExp("^" + prefix + "(\\d+)$"));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return prefix + (max + 1);
}

async function nextDocNumber(db: ActusDb, dbKey: string, cellIdx: number, prefix: string): Promise<number> {
  const rows = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ?").all(dbKey)) as { cells: string }[];
  let max = 0;
  for (const r of rows) {
    const cells = JSON.parse(r.cells) as unknown[];
    const m = String(cells[cellIdx] || "").match(new RegExp("^" + prefix + "-(\\d+)$"));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

async function insertSeedRow(db: ActusDb, dbKey: string, id: string, cells: unknown[]): Promise<void> {
  const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(dbKey)) as {
    m: number;
  };
  await db
    .prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)")
    .run(dbKey, id, JSON.stringify(cells), pos.m + 1);
}

export async function postJournalEntry(db: ActusDb, input: PostJournalEntryInput): Promise<PostedJournalEntry> {
  if (!input.date) throw new Error("A journal entry needs a date.");
  if (!input.memo) throw new Error("A journal entry needs a memo.");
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
  const jeId = await nextId(db, ENTRIES_DB, "je");
  const jeNumber = "JE-" + (await nextDocNumber(db, ENTRIES_DB, 1, "JE"));
  await insertSeedRow(db, ENTRIES_DB, jeId, [jeId, jeNumber, input.date, input.memo, input.entity]);
  await insertMeta(db, ENTRIES_DB, jeId, localToday(), CREATED_BY);
  // Line ids are claimed in order after the highest present, so two
  // lines never share an id even when the table already holds jlN rows
  // the nextId scan has not seen yet (it scans before each insert).
  for (const l of lines) {
    const jlId = await nextId(db, LINES_DB, "jl");
    const label = typeof l.label === "function" ? l.label(jeNumber) : l.label || input.memo;
    await insertSeedRow(db, LINES_DB, jlId, [jlId, label, jeId, l.accountId, l.debit, l.credit, input.memo]);
    await insertMeta(db, LINES_DB, jlId, localToday(), CREATED_BY);
  }
  return { entryId: jeId, entryNumber: jeNumber };
}
