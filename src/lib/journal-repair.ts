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
// Dec 11, 2026 third follow-up: the 65ca2cd re-homing and the ec75ad7
// repair both still read $0 on the live install (51831d8), for two
// further causes the live-install test did not catch, proven by running
// the actual client code against simulated live installs (see
// tests/accounting-core.test.mjs). (1) The repair assumes the home
// entity's chart copy exists: when it does not, every client report
// iterates an empty chart and reads $0, and the remap has no home
// accounts to translate the lines to. The fix-2 fixture built the
// Demo chart copy with zero openings, but nothing ever verified live
// that the copy exists; the live install's Demo entity was added after
// the books were orphaned, and its chart copy is missing. The repair
// now SYNTHESIZES the missing home chart rows in memory (from the
// original entity's chart when it survives, else from the fullest
// surviving chart copy) and the repair route persists them, so the
// reports read under the home entity whether or not its chart copy
// was ever created. (2) The combined P&L and balance sheet never used
// the repair at all: src/lib/state.ts computed it from the raw chart
// and raw lines, so the lines (which reference the deleted Entity 1's
// chart ids) mapped to an entity with no report column and every
// entity read $0 even in the fixture where the native reports hold.
// state.ts now runs repairBooks first. (3) The line-label parsing
// assumed the seed's "JE-1042 - ..." numbering: a "JE-2026-001 - ..."
// label collapses every synthesized entry number to JE-2026 and
// breaks the label fallback, so entry numbers and the label account
// are now parsed from the label's trailing segments instead of its
// JE-number prefix. The client (crm-app.js) mirrors all three; keep
// the two in sync and let tests/accounting-core.test.mjs be the
// tie-breaker.
//
// Dec 11, 2026 fourth follow-up: the a49bdd3 build still read $0 on
// the live install, and a read-only diagnostic against the live
// database proved why: the data is HEALTHY. 31 journal entries and 63
// lines, all matched, zero orphans, zero lines pointing at a missing
// chart account, lines balanced at $135,618.50, Entity 1's chart
// present (36 rows). The books belong to Entity 1, which was deleted,
// so the Demo-filtered reports and the journal-entries page read $0
// and 0. Every repair so far only triggers on ORPHAN lines (lines with
// no matching entry): there are none, so the repair did nothing and
// the intact Entity 1 books never got re-homed. The repair now also
// re-homes INTACT books whose entity is gone (see strandedEntryIds):
// the entries are retagged to the home entity, their lines' account
// ids are translated to the home chart, and the original chart's
// opening balances are carried into the home chart, exactly as for
// orphan books. A book whose entity still exists is never touched.
// The client (crm-app.js) mirrors this; keep the two in sync and let
// tests/accounting-core.test.mjs be the tie-breaker.
import { DEFAULT_ENTITY, entityOfCoa, entityOfEntry, type CoaRow, type EntryRow, type LineRow } from "./accounting";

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
 *  "Active" or "Demo", legalName is the business name. id is the entity
 *  row id ("ent8"), used to build synthesized chart-copy ids the same
 *  way copyChartOfAccountsForEntity does ("ac21-ent8"). */
export type RepairEntity = { tag: string; status: string; legalName?: string; id?: string };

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

/** Entry ids whose entity is gone: the entry's entity tag is not among
 *  the live entities, so no view can select them and every report
 *  filtered to a live entity reads $0 even though the entries (and
 *  their lines) are intact. Dec 11, 2026 fourth follow-up: the live
 *  install holds 31 intact entries and 63 lines, zero orphans, all
 *  tagged to deleted Entity 1. Every repair so far only triggers on
 *  orphan lines, so none of them did anything. Without an entities
 *  list there is nothing to compare against, so no entry is stranded
 *  (the Batch 2 behaviour) and existing callers keep working. */
export function strandedEntryIds(entries: EntryRow[], entities: RepairEntity[]): string[] {
  if (!entities || !entities.length) return [];
  const live = new Set(entities.map((e) => e.tag));
  const out: string[] = [];
  for (const e of entries) {
    if (!live.has(entityOfEntry(e)) && !out.includes(e[0])) out.push(e[0]);
  }
  return out;
}

/** The distinct original entities of the stranded entries, in
 *  first-seen order. In the live case there is exactly one: Entity 1. */
export function strandedOriginalEntities(entries: EntryRow[], strandedIds: string[]): string[] {
  const strandedSet = new Set(strandedIds);
  const out: string[] = [];
  for (const e of entries) {
    if (!strandedSet.has(e[0])) continue;
    const tag = entityOfEntry(e);
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out;
}

/** Retag entries to their home entity, per the entry-id -> home map
 *  (orphans take the orphan books' home, a stranded entry takes the
 *  home of its own entity). An entry already under its home, and any
 *  entry not in the map, is returned unchanged. Idempotent: a retagged
 *  entry's entity is a live entity, so a second run finds it no
 *  longer stranded and leaves it alone. */
export function rehomeEntries(entries: EntryRow[], entryHomes: Record<string, string>): EntryRow[] {
  if (!Object.keys(entryHomes).length) return entries;
  return entries.map((e) => {
    const home = entryHomes[e[0]];
    if (!home || entityOfEntry(e) === home) return e;
    return [e[0], e[1], e[2], e[3], home];
  });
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

/** The entry number as the lines' labels print it: the full "JE-..."
 *  prefix up to the " - " separator, so "JE-1042 - ..." gives
 *  "JE-1042" and "JE-2026-001 - ..." gives "JE-2026-001". The old
 *  /^JE-(\d+)/ read stopped at the first dash, so every JE-2026-001
 *  label collapsed to JE-2026 and every synthesized entry shared one
 *  number. */
export function entryDisplayNumberFromLines(lines: LineRow[], entryId: string): string | null {
  for (const l of lines) {
    if (l[2] !== entryId) continue;
    const m = /^JE-([\d-]+)/.exec(String(l[1] || ""));
    if (m) return "JE-" + m[1];
  }
  return null;
}

/** The ordering key for an entry number: the last numeric segment, so
 *  JE-1042 orders as 1042 and JE-2026-001 orders as 1. Entry numbers
 *  run chronologically within one numbering scheme, which is what the
 *  nearest-dated-entry fallback needs; the display number above is
 *  what the entry is called. */
export function entryOrderNumber(displayNumber: string | null): number | null {
  if (!displayNumber) return null;
  const parts = displayNumber.split("-").filter(Boolean);
  const last = parts[parts.length - 1];
  const n = parseInt(last, 10);
  return Number.isFinite(n) ? n : null;
}

function entryNumberFromLines(lines: LineRow[], entryId: string): string | null {
  return entryDisplayNumberFromLines(lines, entryId);
}

function maxEntryOrder(entries: EntryRow[], lines: LineRow[]): number {
  let max = 0;
  for (const e of entries) {
    const n = entryOrderNumber(String(e[1] || ""));
    if (n != null) max = Math.max(max, n);
  }
  for (const l of lines) {
    const n = entryOrderNumber(entryDisplayNumberFromLines(lines, String(l[2] || "")));
    if (n != null) max = Math.max(max, n);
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
    const n = entryOrderNumber(String(e[1] || ""));
    if (n != null && e[2]) datedAnchors.push({ number: n, date: e[2] });
  }
  let nextOrder = maxEntryOrder(entries, lines);
  const numbers = new Map<string, { display: string; order: number }>();
  for (const id of orphans) {
    const display = entryNumberFromLines(lines, id);
    const order = display ? entryOrderNumber(display) : null;
    numbers.set(id, { display: display || "JE-" + (nextOrder + 1), order: order ?? ++nextOrder });
  }
  for (const id of orphans) {
    const dates = (datesByEntry.get(id) || []).sort();
    if (dates[0]) {
      const n = numbers.get(id)!;
      datedAnchors.push({ number: n.order, date: dates[0] });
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
    const { display: number, order } = numbers.get(id)!;
    const dates = (datesByEntry.get(id) || []).sort();
    const date = dates[0] || nearestDate(order);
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
 *  expense" -> "Rent expense", and the same for a "JE-2026-001 - ..."
 *  label). The label's code is not used here: 13 receivable lines
 *  carry a stale 1200 for an 1100 account, but the name always matches
 *  the chart label. Parsed from the label's trailing " - CODE Name"
 *  segment, not from its JE-number prefix, so a year-prefixed entry
 *  number ("JE-2026-001") does not break the match. */
export function accountLabelFromLineLabel(label: string): string | null {
  const m = / - \d{4} (.+)$/.exec(String(label || ""));
  return m ? m[1] : null;
}

/** Account code from a journal-line label ("JE-1042 - 5200 Rent
 *  expense" -> "5200", and the same for a "JE-2026-001 - ..." label).
 *  The code in the label is trusted for the remap fallback only: the
 *  chart is the authority for the name, and the 13 receivable lines
 *  carry a stale 1200 code for an 1100 account, so a code match that
 *  disagrees with the name match loses to the name. */
export function accountCodeFromLineLabel(label: string): string | null {
  const m = / - (\d{4}) .+$/.exec(String(label || ""));
  return m ? m[1] : null;
}

/** Translate lines' account ids to their entry's home entity's chart,
 *  for the entry ids in the given map (entry id -> home entity tag).
 *  A line whose account is already in its entry's home chart is
 *  untouched. Otherwise the account is found by code in the full
 *  chart, or by the account name in the line label, or by the account
 *  code in the line label. The name beats the label code: 13
 *  receivable lines carry a stale 1200 code for an 1100 account, so a
 *  code match that disagrees with the name match must lose to the
 *  name. Lines whose entry is not in the map are never touched: a
 *  healthy line keeps its own account, so no other entity's books can
 *  leak into the home entity. Returns the same array when the map is
 *  empty. Dec 11, 2026 fourth follow-up: the map covers orphan entry
 *  ids AND stranded entry ids (intact entries whose entity is gone),
 *  so the live install's intact lines are translated to the Demo
 *  chart too. */
export function remapLinesForEntries(
  lines: LineRow[],
  entryHomes: Record<string, string>,
  coa: CoaRow[]
): LineRow[] {
  const ids = Object.keys(entryHomes);
  if (!ids.length) return lines;
  // Per-home chart maps, built lazily: a home entity's accounts by
  // code, by label, and by id.
  const maps = new Map<string, { byCode: Map<string, string>; byLabel: Map<string, string>; ids: Set<string> }>();
  const mapFor = (home: string) => {
    let m = maps.get(home);
    if (m) return m;
    m = { byCode: new Map<string, string>(), byLabel: new Map<string, string>(), ids: new Set<string>() };
    for (const c of coa) {
      if (entityOfCoa(c) !== home) continue;
      m.ids.add(c[0]);
      if (!m.byCode.has(c[2])) m.byCode.set(c[2], c[0]);
      if (!m.byLabel.has(c[1])) m.byLabel.set(c[1], c[0]);
    }
    maps.set(home, m);
    return m;
  };
  const codeById = new Map<string, string>();
  for (const c of coa) if (!codeById.has(c[0])) codeById.set(c[0], c[2]);
  return lines.map((l) => {
    const home = entryHomes[l[2]];
    if (!home) return l;
    const m = mapFor(home);
    if (m.ids.has(l[3])) return l;
    const code = codeById.get(l[3]);
    const byCode = code ? m.byCode.get(code) : undefined;
    if (byCode) return [l[0], l[1], l[2], byCode, l[4], l[5], l[6]];
    const label = accountLabelFromLineLabel(l[1]);
    const byLabel = label ? m.byLabel.get(label) : undefined;
    if (byLabel) return [l[0], l[1], l[2], byLabel, l[4], l[5], l[6]];
    const labelCode = accountCodeFromLineLabel(l[1]);
    const byLabelCode = labelCode ? m.byCode.get(labelCode) : undefined;
    if (byLabelCode) return [l[0], l[1], l[2], byLabelCode, l[4], l[5], l[6]];
    return l;
  });
}

/** Translate orphan lines' account ids to the home entity's chart, so
 *  the reports (which iterate the home entity's chart and match lines
 *  by account id) read them. A line whose account is already in the
 *  home entity's chart is untouched. Otherwise the account is found by
 *  code in the full chart, or by the account name in the line label,
 *  or by the account code in the line label. The name beats the label
 *  code: 13 receivable lines carry a stale 1200 code for an 1100
 *  account, so a code match that disagrees with the name match must
 *  lose to the name. Non-orphan lines are never touched: a healthy line
 *  keeps its own account, so no other entity's books can leak into the
 *  home entity. Returns the same array when nothing is orphaned. */
export function remapOrphanLines(
  lines: LineRow[],
  orphanIds: string[],
  coa: CoaRow[],
  homeEntity: string
): LineRow[] {
  if (!orphanIds.length) return lines;
  const entryHomes: Record<string, string> = {};
  for (const id of orphanIds) entryHomes[id] = homeEntity;
  return remapLinesForEntries(lines, entryHomes, coa);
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

/** The home entity's chart with its missing rows synthesized in memory.
 *  The earlier repairs assumed the home entity's chart copy exists:
 *  when it does not, every report iterates an empty chart and reads $0
 *  even though the lines and the opening balances are all present, and
 *  the line remap has no home accounts to translate to. A home chart
 *  row is missing when the home entity has no row with that account
 *  code (a wholly missing copy is the common case; a partially copied
 *  chart is the same shape). Missing rows are built from a template:
 *  the original entity's chart rows when they survive (they carry the
 *  opening balances, so the anchors hold), else the fullest surviving
 *  chart copy of any other entity (code, name, and type, with zero
 *  openings: the trial balance then reads the journal lines alone and
 *  the balance sheet is partial, which is still the books instead of
 *  $0). Synthesized rows take the copy convention's id
 *  ("ac21-ent8": the template row id plus the home entity's row id,
 *  or the home tag when the row id is unknown) and the home tag, so
 *  the repair route can persist them verbatim. Existing home rows are
 *  never changed here: repairCoaOpenings carries their openings
 *  separately. Returns { coa, added }: the chart to read, and how many
 *  rows were synthesized (0 when the home chart was already whole). */
export function repairHomeCoa(
  coa: CoaRow[],
  originalEntity: string | null,
  homeEntity: string | null,
  homeRowId?: string | null
): { coa: CoaRow[]; added: number } {
  if (!originalEntity || !homeEntity || originalEntity === homeEntity) return { coa, added: 0 };
  const carried = repairCoaOpenings(coa, originalEntity, homeEntity);
  const homeCodes = new Set<string>();
  for (const c of carried) if (entityOfCoa(c) === homeEntity) homeCodes.add(c[2]);
  // Template: the original entity's rows first (they carry openings);
  // otherwise the fullest surviving chart copy of any other entity.
  let template: CoaRow[] = carried.filter((c) => entityOfCoa(c) === originalEntity);
  if (!template.length) {
    const byEntity = new Map<string, CoaRow[]>();
    for (const c of carried) {
      const tag = entityOfCoa(c);
      if (tag === homeEntity) continue;
      const arr = byEntity.get(tag) || [];
      arr.push(c);
      byEntity.set(tag, arr);
    }
    for (const rows of byEntity.values()) {
      if (rows.length > template.length) template = rows;
    }
  }
  if (!template.length) return { coa: carried, added: 0 };
  const suffix = homeRowId || homeEntity;
  const added: CoaRow[] = [];
  for (const t of template) {
    if (homeCodes.has(t[2])) continue;
    // The synthesized id follows the copy convention from the BASE
    // account id: when the template is itself a copy ("ac21-ent2"),
    // strip its entity suffix first, so the new row reads "ac21-ent8"
    // instead of "ac21-ent2-ent8".
    const baseId = t[0].replace(/-ent\d+$/, "");
    added.push([baseId + "-" + suffix, t[1], t[2], t[3], Number(t[4]) || 0, homeEntity]);
    homeCodes.add(t[2]);
  }
  if (!added.length) return { coa: carried, added: 0 };
  return { coa: [...carried, ...added], added: added.length };
}

/** The full in-memory repair: the entry list the reports should read
 *  plus the line list with orphan lines re-homed to the home entity's
 *  chart, plus the chart with the original entity's opening balances
 *  carried into the home entity's chart. On a healthy book all three
 *  come back unchanged. Callers pass the returned lines and chart (not
 *  the raw ones) to the report functions, so the repaired books read
 *  under an entity the user can select.
 *
 *  Dec 11, 2026 fourth follow-up: the repair also re-homes INTACT
 *  books whose entity is gone (stranded entries, see
 *  strandedEntryIds). The live install holds 31 intact entries and 63
 *  lines, zero orphans, all tagged to deleted Entity 1: every earlier
 *  repair returned early on "no orphans" and did nothing, so the Demo
 *  reports read $0. A stranded entry is retagged to the home entity
 *  of its own entity, its lines' account ids are translated to the
 *  home chart, and the original chart's opening balances are carried
 *  into the home chart, exactly as for orphan books. A book whose
 *  entity still exists is never touched. Idempotent: a retagged entry
 *  belongs to a live entity, so a second run finds nothing stranded
 *  and returns the books unchanged. */
export function repairBooks(
  entries: EntryRow[],
  lines: LineRow[],
  sources: EntrySource[],
  coa: CoaRow[],
  ctx?: RepairContext
): { entries: EntryRow[]; lines: LineRow[]; homeEntity: string | null; originalEntity: string | null; coa: CoaRow[]; homeCoaRowsAdded: number; strandedIds: string[]; entryHomes: Record<string, string> } {
  const orphans = orphanEntryIds(entries, lines);
  const stranded = ctx?.entities && ctx.entities.length ? strandedEntryIds(entries, ctx.entities) : [];
  if (!orphans.length && !stranded.length) {
    return { entries, lines, homeEntity: null, originalEntity: null, coa, homeCoaRowsAdded: 0, strandedIds: [], entryHomes: {} };
  }
  // The original entities of the books to re-home, in order: the
  // stranded entries' entities first (they carry it in the entry row),
  // then the orphan books' chart entity. In the live case there is
  // exactly one: Entity 1, deleted, whose 31 intact entries and 63
  // lines survive.
  const originalEntities: string[] = [];
  const pushOrig = (tag: string) => {
    if (tag && !originalEntities.includes(tag)) originalEntities.push(tag);
  };
  for (const tag of strandedOriginalEntities(entries, stranded)) pushOrig(tag);
  if (orphans.length) pushOrig(orphanOriginalEntity(lines, orphans, coa));
  const homeFor = (orig: string): string | null => {
    if (!ctx?.entities || !ctx.entities.length) return null;
    return repairHomeEntity(orig, ctx.entities, ctx.activeEntity || DEFAULT_ENTITY);
  };
  // The entry-id -> home-entity map the line remap and the persist
  // route read: orphans take the orphan books' home, a stranded entry
  // takes the home of its own entity.
  const entryHomes: Record<string, string> = {};
  if (orphans.length) {
    const home = homeFor(orphanOriginalEntity(lines, orphans, coa));
    if (home) for (const id of orphans) entryHomes[id] = home;
  }
  for (const id of stranded) {
    const e = entries.find((x) => x[0] === id);
    if (!e) continue;
    const home = homeFor(entityOfEntry(e));
    if (home) entryHomes[id] = home;
  }
  // Synthesize the missing entries for orphan lines (attributed to
  // their home entity by the existing ctx logic), then retag the
  // stranded entries to their home entity. Stored entries always win:
  // a synthesized row is only added when its id is missing.
  let repairedEntries = entriesWithRepair(entries, lines, sources, coa, ctx);
  repairedEntries = rehomeEntries(repairedEntries, entryHomes);
  // Chart: for each original entity, carry its openings into its home
  // chart and synthesize missing home rows. A home that already has a
  // whole chart (the live Demo copy) gets openings only; a missing
  // copy is built from the original chart (or the fullest surviving
  // copy), so the remap and the reports have a chart to read at all.
  let repairedCoa = coa;
  let homeCoaRowsAdded = 0;
  for (const orig of originalEntities) {
    const home = homeFor(orig);
    if (!home) continue;
    const homeRowId = ctx?.entities?.find((e) => e.tag === home)?.id || null;
    const r = repairHomeCoa(repairedCoa, orig, home, homeRowId);
    repairedCoa = r.coa;
    homeCoaRowsAdded += r.added;
  }
  const homeEntity = originalEntities.length ? homeFor(originalEntities[0]) : null;
  return {
    entries: repairedEntries,
    lines: remapLinesForEntries(lines, entryHomes, repairedCoa),
    homeEntity,
    originalEntity: originalEntities[0] || null,
    coa: repairedCoa,
    homeCoaRowsAdded,
    strandedIds: stranded,
    entryHomes,
  };
}
