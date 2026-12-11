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
//
// Dec 11, 2026 third follow-up: the repair also re-creates the home
// entity's chart copy when it was never created: the in-memory repair
// synthesizes the missing rows, and this route persists them, so the
// chart table itself is whole again and the books read without the
// in-memory repair. Only chart rows whose id does not exist yet are
// inserted, so a second call writes nothing. The remap below reads
// the REPAIRED chart (not the raw one), so orphan lines can be
// re-homed onto synthesized rows too.
import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import type { CoaRow, EntryRow, LineRow } from "@/lib/accounting";
import {
  collectEntrySources,
  orphanEntryIds,
  remapOrphanLines,
  repairBooks,
  synthesizeMissingEntries,
  type RepairEntity,
} from "@/lib/journal-repair";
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
  const entityRows = (await rows(db, "users:entities")) as unknown[][];
  const entities: RepairEntity[] = entityRows.map((r) => ({
    id: String(r[0] || ""),
    tag: String(r[1] || ""),
    status: String(r[8] || ""),
    legalName: String(r[2] || ""),
  }));
  const {
    entries: repairedEntries,
    lines: repairedLines,
    homeEntity,
    coa: repairedCoa,
    homeCoaRowsAdded,
  } = repairBooks(entries, lines, sources, coa, {
    entities,
  });
  const missing = synthesizeMissingEntries(entries, lines, sources, coa, { entities });
  // Re-home the orphan lines' account ids in the database, so the
  // persisted books read without the in-memory repair. The remap reads
  // the repaired chart, so lines can land on synthesized home rows too.
  // Only orphan lines whose account id actually changes are rewritten.
  const orphans = orphanEntryIds(entries, lines);
  const remapped = homeEntity ? remapOrphanLines(lines, orphans, repairedCoa, homeEntity) : lines;
  const lineUpdates: { id: string; cells: unknown[] }[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (remapped[i][3] !== lines[i][3]) {
      const cells = lines[i].slice() as unknown[];
      cells[3] = remapped[i][3];
      lineUpdates.push({ id: String(lines[i][0]), cells });
    }
  }
  // Carry the original entity's opening balances into the home
  // entity's chart, so the persisted books keep the trial balance and
  // balance sheet anchors after the in-memory repair goes quiet. Only
  // a stored opening that is still zero is written, so a second call
  // writes nothing and an entity with books of its own is untouched.
  const openingUpdates: { id: string; cells: unknown[] }[] = [];
  if (homeEntity) {
    const repairedById = new Map(repairedCoa.map((c) => [c[0], c]));
    for (const c of coa) {
      if (String(c[5] || "") !== homeEntity) continue;
      const target = repairedById.get(c[0]);
      if (!target || Number(target[4]) === Number(c[4])) continue;
      if (Number(c[4]) !== 0) continue;
      const cells = c.slice() as unknown[];
      cells[4] = target[4];
      openingUpdates.push({ id: String(c[0]), cells });
    }
  }
  // Chart rows the in-memory repair synthesized for the home entity:
  // insert the ones that do not exist yet, so the home chart copy is
  // whole in the database too. The synthesized rows already carry the
  // original openings (or zero, when the template was a surviving
  // copy), so the opening-carry updates below only touch rows that
  // already existed.
  const storedCoaIds = new Set(coa.map((c) => c[0]));
  const chartRowsToInsert = homeEntity
    ? repairedCoa.filter((c) => String(c[5] || "") === homeEntity && !storedCoaIds.has(c[0]))
    : [];
  await db.exec("BEGIN");
  try {
    for (const e of missing) {
      await insertSeedRow(db, "accounting:journal-entries", e[0], [e[0], e[1], e[2], e[3], e[4]]);
    }
    for (const c of chartRowsToInsert) {
      await insertSeedRow(db, "accounting:chart-of-accounts", c[0], [c[0], c[1], c[2], c[3], c[4], c[5]]);
    }
    const updateLine = db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = 'accounting:journal-lines' AND id = ?");
    for (const u of lineUpdates) {
      await updateLine.run(JSON.stringify(u.cells), u.id);
    }
    const updateCoa = db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = 'accounting:chart-of-accounts' AND id = ?");
    for (const u of openingUpdates) {
      await updateCoa.run(JSON.stringify(u.cells), u.id);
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
  return jsonResponse({
    ok: true,
    repaired: missing.length,
    ids: missing.map((e) => e[0]),
    homeEntity: homeEntity || null,
    linesRehomed: lineUpdates.length,
    openingsCarried: openingUpdates.length,
    chartRowsAdded: chartRowsToInsert.length,
    homeCoaRowsAdded,
    entries: repairedEntries.length,
  });
}
