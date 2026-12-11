// Repair for orphan journal lines (Dec 10, 2026, Batch 2).
//
// What happened: the live install's journal-entries table is empty while
// 63 journal lines still reference entries je1-je32, so every report
// that joins lines to entries reads $0. The seed (seed-data/seed.json)
// is complete and balanced, 31 entries for those 63 lines, so this is
// not a seed gap: the entries were lost on the live install. The loss
// path is in src/lib/company-onboarding.ts: clearEntityTaggedData
// deletes an entity's journal-entry headers in its Entity-column loop
// BEFORE collectEntityBookSeedRows runs, so the line-collection step
// finds no entry ids and leaves the lines orphaned. That ordering is
// fixed (see the call site), and this module repairs the books that
// are already orphaned.
//
// Dec 11, 2026 follow-up: the Batch 2 repair did not work on the live
// install. The synthesized entries were attributed to Entity 1 (the
// chart account the lines touch), but Entity 1 was deleted and is not
// in the entity switcher, so no active view could select them and every
// entity still read $0. Worse, the lines reference Entity 1's chart
// account ids (ac21), while each live entity's chart copy has suffixed
// ids (ac21-ent8), so the reports (which match lines to the active
// entity's chart by account id) could not read them even under the
// right entity. The repair now re-homes the orphan books: the entries
// are attributed to a live entity (the Demo entity when the original
// is gone), and the orphan lines' account ids are translated to that
// entity's chart by account code (falling back to the account name in
// the line label, which always matches the chart label; the code in
// the label is not trusted, 13 receivable lines carry a stale 1200
// for an 1100 account).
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
//   - The entity is the home entity for the orphan books (see
//     repairHomeEntity): the original entity when it still exists, the
//     Demo entity when it was deleted, else the active entity. The
//     orphan lines' account ids are translated to the home entity's
//     chart by code (see remapOrphanLines), so the reports read them.
//   - Two consumers share this one implementation: the /api/accounting
//     route and the client mirror in crm-app.js use the synthesized
//     entries in memory (reports read the books again with no write),
//     and POST /api/accounting/repair persists the same rows so the
//     journal-entries table shows them again.
//
// Dec 11, 2026 second follow-up: the 65ca2cd re-homing still did not
// work on the live install, for three reasons the live-install test
// did not catch. (1) The client trial balance and general ledger
// iterate the RAW journal lines, not the repaired ones, so they read
// $0 even though the repair works. (2) The client entry synthesis
// reads its source documents one column too far right (it passes the
// server's row indexes to a helper that adds one for the id column),
// so only payroll contributes a date and every synthesized entry lands
// on 2027-01-04, which no December 2026 report includes. (3) The test
// fixture gave the Demo entity's chart copy Entity 1's opening
// balances, but copyChartOfAccountsForEntity zeroes them, so the
// trial balance and balance sheet anchors ($241,138.50 and $133,489)
// are unreachable under the Demo entity unless the repair also
// carries the original entity's opening balances into the home
// entity's chart (matched by code). repairBooks now returns that
// repaired chart, and POST /api/accounting/repair persists the carried
// openings (only where the stored opening is still zero), so the
// reports stay right after the repair is persisted and the in-memory
// repair becomes a no-op.
//
// The client (crm-app.js) mirrors this in plain JS; keep the two in
// sync and let tests/accounting-core.test.mjs be the tie-breaker.
import { DEFAULT_ENTITY, entityOfCoa, type CoaRow, type EntryRow, type LineRow } from "./accounting";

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

/** One entity row (users:entities): tag is "Entity N", status is
 *  "Active" or "Demo", legalName is the business name. */
export type RepairEntity = { tag: string; status: string; legalName?: string };

/** Extra context for the repair. Without it the repair behaves as in
 *  Batch 2 (entries keep the original entity, lines are not remapped),
 *  so existing callers and tests keep working. With it the orphan books
 *  are re-homed to a live entity and the lines are remapped to that
 *  entity's chart. */
export type RepairContext = {
  entities?: RepairEntity[];
  activeEntity?: string;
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

/** The entity the orphan books belong under. When the lines' original
 *  entity still exists it keeps its books. When it was deleted, the
 *  books move to the Demo entity (the one a new user would open), or
 *  to an entity whose name says Demo, or to the active entity when
 *  there is no Demo entity at all. Without an entities list the
 *  original entity is returned unchanged. */
export function repairHomeEntity(
  originalEntity: string,
  entities: RepairEntity[],
  activeEntity: string
): string {
  if (entities.some((e) => e.tag === originalEntity)) return originalEntity;
  const demo = entities.find((e) => e.status === "Demo");
  if (demo) return demo.tag;
  const named = entities.find((e) => /demo/i.test(e.legalName || ""));
  if (named) return named.tag;
  return activeEntity;
}

/** The original entity of the orphan books: the entity of the chart
 *  account the orphan lines touch, or the default when no line's
 *  account is in the chart. */
export function orphanOriginalEntity(lines: LineRow[], orphanIds: string[], coa: CoaRow[]): string {
  const orphanSet = new Set(orphanIds);
  for (const l of lines) {
    if (!orphanSet.has(l[2])) continue;
    const row = coa.find((c) => c[0] === l[3]);
    if (row) return entityOfCoa(row);
  }
  return DEFAULT_ENTITY;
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
 *  and the accounting anchors cannot move. With a repair context the
 *  entries are attributed to the home entity (see repairHomeEntity);
 *  without one they keep the original entity, as in Batch 2. */
export function synthesizeMissingEntries(
  entries: EntryRow[],
  lines: LineRow[],
  sources: EntrySource[],
  coa: CoaRow[],
  ctx?: RepairContext
): EntryRow[] {
  const orphans = orphanEntryIds(entries, lines);
  if (!orphans.length) return [];
  const coaEntity = new Map(coa.map((c) => [c[0], entityOfCoa(c)]));
  const homeEntity =
    ctx?.entities && ctx.entities.length
      ? repairHomeEntity(
          orphanOriginalEntity(lines, orphans, coa),
          ctx.entities,
          ctx.activeEntity || DEFAULT_ENTITY
        )
      : null;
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
    // Re-home: when the original entity is gone, the books belong
    // under the home entity, not under a deleted tag no view can select.
    if (homeEntity) entity = homeEntity;
    const firstMemo = String(entryLines[0]?.[6] || "");
    out.push([id, number, date, "Repaired entry " + number + (firstMemo ? ": " + firstMemo : ""), entity]);
  }
  return out;
}

/** Account label from a journal-line label ("JE-1042 - 5200 Rent
 *  expense" -> "Rent expense"). The label's code is not used: 13
 *  receivable lines carry a stale 1200 for an 1100 account, but the
 *  name always matches the chart label. */
export function accountLabelFromLineLabel(label: string): string | null {
  const m = /^JE-\d+ - \d{4} (.+)$/.exec(String(label || ""));
  return m ? m[1] : null;
}

/** Translate orphan lines' account ids to the home entity's chart, so
 *  the reports (which iterate the home entity's chart and match lines
 *  by account id) read them. A line whose account is already in the
 *  home entity's chart is untouched. Otherwise the account is found by
 *  code in the full chart, or by the account name in the line label.
 *  Non-orphan lines are never touched: a healthy line keeps its own
 *  account, so no other entity's books can leak into the home entity.
 *  Returns the same array when nothing is orphaned. */
export function remapOrphanLines(
  lines: LineRow[],
  orphanIds: string[],
  coa: CoaRow[],
  homeEntity: string
): LineRow[] {
  if (!orphanIds.length) return lines;
  const orphanSet = new Set(orphanIds);
  const homeByCode = new Map<string, string>();
  const homeByLabel = new Map<string, string>();
  const homeIds = new Set<string>();
  for (const c of coa) {
    if (entityOfCoa(c) !== homeEntity) continue;
    homeIds.add(c[0]);
    if (!homeByCode.has(c[2])) homeByCode.set(c[2], c[0]);
    if (!homeByLabel.has(c[1])) homeByLabel.set(c[1], c[0]);
  }
  const codeById = new Map<string, string>();
  for (const c of coa) if (!codeById.has(c[0])) codeById.set(c[0], c[2]);
  return lines.map((l) => {
    if (!orphanSet.has(l[2])) return l;
    if (homeIds.has(l[3])) return l;
    const code = codeById.get(l[3]);
    const byCode = code ? homeByCode.get(code) : undefined;
    if (byCode) return [l[0], l[1], l[2], byCode, l[4], l[5], l[6]];
    const label = accountLabelFromLineLabel(l[1]);
    const byLabel = label ? homeByLabel.get(label) : undefined;
    if (byLabel) return [l[0], l[1], l[2], byLabel, l[4], l[5], l[6]];
    return l;
  });
}

/** The entry list the reports should read: the stored entries plus the
 *  synthesized rows for orphan lines. Stored entries always win: a
 *  synthesized row is only added when its id is missing. */
export function entriesWithRepair(
  entries: EntryRow[],
  lines: LineRow[],
  sources: EntrySource[],
  coa: CoaRow[],
  ctx?: RepairContext
): EntryRow[] {
  const missing = synthesizeMissingEntries(entries, lines, sources, coa, ctx);
  if (!missing.length) return entries;
  return [...entries, ...missing];
}

/** The chart the reports should read when orphan books are re-homed:
 *  the home entity's accounts carry the original entity's opening
 *  balances (matched by code), so the trial balance and balance sheet
 *  read the re-homed books' anchors. A new entity's chart copy starts
 *  with zero openings (see copyChartOfAccountsForEntity), so without
 *  this the trial balance under the home entity is only the journal
 *  lines ($135,618.50) instead of the anchors ($241,138.50). The
 *  carried opening is added to the stored home opening, so an entity
 *  with books of its own keeps them; when the stored opening already
 *  equals the original (the repair was persisted), it is not added
 *  again. Returns the same array when there is no re-homing to do. */
export function repairCoaOpenings(coa: CoaRow[], originalEntity: string | null, homeEntity: string | null): CoaRow[] {
  if (!originalEntity || !homeEntity || originalEntity === homeEntity) return coa;
  const origByCode = new Map<string, number>();
  for (const c of coa) {
    if (entityOfCoa(c) !== originalEntity) continue;
    if (!origByCode.has(c[2])) origByCode.set(c[2], Number(c[4]) || 0);
  }
  if (!origByCode.size) return coa;
  return coa.map((c) => {
    if (entityOfCoa(c) !== homeEntity) return c;
    const orig = origByCode.get(c[2]);
    if (orig == null || orig === 0) return c;
    const stored = Number(c[4]) || 0;
    if (stored === orig) return c;
    return [c[0], c[1], c[2], c[3], stored + orig, c[5]];
  });
}

/** The full in-memory repair: the entry list the reports should read
 *  plus the line list with orphan lines re-homed to the home entity's
 *  chart, plus the chart with the original entity's opening balances
 *  carried into the home entity's chart. On a healthy book all three
 *  come back unchanged. Callers pass the returned lines and chart (not
 *  the raw ones) to the report functions, so the repaired books read
 *  under an entity the user can select. */
export function repairBooks(
  entries: EntryRow[],
  lines: LineRow[],
  sources: EntrySource[],
  coa: CoaRow[],
  ctx?: RepairContext
): { entries: EntryRow[]; lines: LineRow[]; homeEntity: string | null; originalEntity: string | null; coa: CoaRow[] } {
  const orphans = orphanEntryIds(entries, lines);
  if (!orphans.length) return { entries, lines, homeEntity: null, originalEntity: null, coa };
  const repairedEntries = entriesWithRepair(entries, lines, sources, coa, ctx);
  const originalEntity = orphanOriginalEntity(lines, orphans, coa);
  const homeEntity =
    ctx?.entities && ctx.entities.length
      ? repairHomeEntity(originalEntity, ctx.entities, ctx.activeEntity || DEFAULT_ENTITY)
      : null;
  if (!homeEntity) return { entries: repairedEntries, lines, homeEntity: null, originalEntity, coa };
  return {
    entries: repairedEntries,
    lines: remapOrphanLines(lines, orphans, coa, homeEntity),
    homeEntity,
    originalEntity,
    coa: repairCoaOpenings(coa, originalEntity, homeEntity),
  };
}
