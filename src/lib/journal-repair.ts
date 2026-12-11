// Repair for orphan journal lines (Dec 10, 2026, Batch 2).
//
// What happened: the live install's journal-entries table is empty while
// 63 journal lines still reference entries je1-je32, so every report
// that joins lines to entries reads $0. The seed (seed-data/seed.json)
// is complete and balanced, 31 entries for those 63 lines, so this is
// not a seed gap: the entries were lost on the live install. The loss
// path is in src/lib/company-onboarding.ts: clearEntityTaggedData
// deletes an entity's journal entries in its Entity-column loop BEFORE
// collectEntityBookSeedRows runs, so the line-collection step finds no
// entry ids and leaves the lines orphaned. That ordering is fixed here
// (see the call site), and this module repairs the books that are
// already orphaned.
//
// The repair is conservative and idempotent:
//   - It never changes, deletes, or renumbers an existing entry or line.
//   - It only synthesizes an entry row for an entry id that lines
//     reference and no entry row exists for.
//   - The entry number comes from the lines' own labels ("JE-1042 - ...").
//   - The entry date comes from the source document that names the entry
//     (invoice, payment, expense, bill payment, bank transaction, or pay
//     run), earliest date wins; a vendor bill is not a date source (its
//     date is the document date, not the posting date), and an entry no
//     document names takes the date of the nearest dated entry by JE
//     number, which lands in the right month. An entry with no dated
//     neighbour at all stays dateless and still counts in all-time
//     reports.
//   - The entity comes from the chart account the entry's lines touch,
//     falling back to the source document's entity, then Entity 1.
//   - Two consumers share this one implementation: the /api/accounting
//     route and the client mirror in crm-app.js use the synthesized
//     entries in memory (reports read the books again with no write),
//     and POST /api/accounting/repair persists the same rows so the
//     journal-entries table shows them again.
//
// The client (crm-app.js) mirrors this in plain JS; keep the two in
// sync and let tests/accounting-core.test.mjs be the tie-breaker.
import { DEFAULT_ENTITY, type CoaRow, type EntryRow, type LineRow } from "./accounting";

/** One source document that names a journal entry and carries its date. */
export type EntrySource = { entryId: string; date: string; entity?: string };

/** Raw seed rows for every table that can name a journal entry, by the
 *  cell indexes of that table's columns (see seed-data/seed.json). */
export type EntrySourceTables = {
  invoices?: unknown[][]; // entry cells[12], date cells[7]
  payments?: unknown[][]; // entry cells[6], date cells[4]
  expenses?: unknown[][]; // entry cells[9], date cells[4]
  // No vendor bills (see collectEntrySources): a bill's date is the
  // document date, not the posting date.
  billPayments?: unknown[][]; // entry cells[6], date cells[4]
  bankTransactions?: unknown[][]; // entry cells[8], date cells[2]
  payRuns?: unknown[][]; // entry cells[7], pay date cells[4]
};

/** Collect the (entry id, date) pairs from every source document. A
 *  document with no entry id or no date contributes nothing. */
export function collectEntrySources(tables: EntrySourceTables): EntrySource[] {
  const out: EntrySource[] = [];
  const take = (rows: unknown[][] | undefined, entryIdx: number, dateIdx: number) => {
    for (const r of rows || []) {
      const entryId = String(r[entryIdx] ?? "");
      const date = String(r[dateIdx] ?? "");
      if (entryId && /^\d{4}-\d{2}-\d{2}$/.test(date)) out.push({ entryId, date });
    }
  };
  take(tables.invoices, 12, 7);
  take(tables.payments, 6, 4);
  take(tables.expenses, 9, 4);
  // No vendor bills: a bill's date is the document date, not the posting
  // date. The seed dates every bill entry 2027-01-04 while the bills
  // themselves fall in Aug-Dec, so bill dates would pull $2,400 of
  // January expense into December and break the anchors. A bill entry
  // takes the nearest dated entry by JE number instead (below), which
  // recovers the posting month. Bill payments stay: their dates are the
  // payment dates the entries were posted on.
  take(tables.billPayments, 6, 4);
  take(tables.bankTransactions, 8, 2);
  take(tables.payRuns, 8, 5); // pay date is cells[4], the row carries the id in [0]
  return out;
}

/** Entry ids that journal lines reference but no entry row exists for. */
export function orphanEntryIds(entries: EntryRow[], lines: LineRow[]): string[] {
  const known = new Set(entries.map((e) => e[0]));
  const orphans: string[] = [];
  for (const l of lines) {
    if (!known.has(l[2]) && !orphans.includes(l[2])) orphans.push(l[2]);
  }
  return orphans;
}

function entryNumberFromLines(lines: LineRow[], entryId: string): string | null {
  for (const l of lines) {
    if (l[2] !== entryId) continue;
    const m = /^JE-(\d+)/.exec(String(l[1] || ""));
    if (m) return "JE-" + m[1];
  }
  return null;
}

function maxEntryNumber(entries: EntryRow[], lines: LineRow[]): number {
  let max = 0;
  for (const e of entries) {
    const m = /^JE-(\d+)$/.exec(String(e[1] || ""));
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  for (const l of lines) {
    const m = /^JE-(\d+)/.exec(String(l[1] || ""));
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return max;
}

/** Synthesize the missing entry rows for orphan lines, in id order.
 *  Returns [] when nothing is orphaned, so a healthy book is untouched
 *  and the accounting anchors cannot move. */
export function synthesizeMissingEntries(
  entries: EntryRow[],
  lines: LineRow[],
  sources: EntrySource[],
  coa: CoaRow[]
): EntryRow[] {
  const orphans = orphanEntryIds(entries, lines);
  if (!orphans.length) return [];
  const coaEntity = new Map(coa.map((c) => [c[0], c[5] == null || c[5] === "" ? DEFAULT_ENTITY : String(c[5])]));
  const datesByEntry = new Map<string, string[]>();
  for (const s of sources) {
    const arr = datesByEntry.get(s.entryId) || [];
    arr.push(s.date);
    datesByEntry.set(s.entryId, arr);
  }
  // Dates the repair can anchor on: every stored entry's date, plus
  // every source-document date for a synthesized entry. Journal entry
  // numbers are assigned chronologically, so an entry no document
  // names (the December rent accrual, the depreciation entry) takes
  // the date of the nearest dated entry by JE number: that lands in
  // the right month, which is all period reporting needs. An entry
  // with no dated neighbour at all stays dateless and still counts in
  // all-time reports.
  const datedAnchors: { number: number; date: string }[] = [];
  for (const e of entries) {
    const m = /^JE-(\d+)$/.exec(String(e[1] || ""));
    if (m && e[2]) datedAnchors.push({ number: parseInt(m[1], 10), date: e[2] });
  }
  let nextNumber = maxEntryNumber(entries, lines);
  const numbers = new Map<string, number>();
  for (const id of orphans) {
    const n = entryNumberFromLines(lines, id);
    numbers.set(id, n ? parseInt(n.slice(3), 10) : ++nextNumber);
  }
  for (const id of orphans) {
    const dates = (datesByEntry.get(id) || []).sort();
    if (dates[0]) {
      const n = numbers.get(id)!;
      datedAnchors.push({ number: n, date: dates[0] });
    }
  }
  const nearestDate = (number: number): string => {
    let best: { number: number; date: string } | null = null;
    for (const a of datedAnchors) {
      if (!best || Math.abs(a.number - number) < Math.abs(best.number - number)) best = a;
    }
    return best ? best.date : "";
  };
  const out: EntryRow[] = [];
  for (const id of [...orphans].sort()) {
    const entryLines = lines.filter((l) => l[2] === id);
    const number = "JE-" + numbers.get(id)!;
    const dates = (datesByEntry.get(id) || []).sort();
    const date = dates[0] || nearestDate(numbers.get(id)!);
    let entity = "";
    for (const l of entryLines) {
      const tag = coaEntity.get(l[3]);
      if (tag) {
        entity = tag;
        break;
      }
    }
    if (!entity) {
      const src = sources.find((s) => s.entryId === id && s.entity);
      entity = src?.entity || DEFAULT_ENTITY;
    }
    const firstMemo = String(entryLines[0]?.[6] || "");
    out.push([id, number, date, "Repaired entry " + number + (firstMemo ? ": " + firstMemo : ""), entity]);
  }
  return out;
}

/** The entry list the reports should read: the stored entries plus the
 *  synthesized rows for orphan lines. Stored entries always win: a
 *  synthesized row is only added when its id is missing. */
export function entriesWithRepair(
  entries: EntryRow[],
  lines: LineRow[],
  sources: EntrySource[],
  coa: CoaRow[]
): EntryRow[] {
  const missing = synthesizeMissingEntries(entries, lines, sources, coa);
  if (!missing.length) return entries;
  return [...entries, ...missing];
}
