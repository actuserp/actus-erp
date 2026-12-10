import type { ActusDb } from "./db";
// Social publishing (v1, Dec 8, 2026): LinkedIn + Facebook only.
// The Social media database lives in the generic seed tables
// (seed_dbs cols + seed_rows cells), like every other database.
//
// Existing installs were seeded with the OLD 5-column layout
// (Post, Platform, Scheduled, Status, Entity). ensureSocialSchema
// migrates those installs in place on boot, so a code-only update
// never needs a forced reseed (which would wipe the user's real
// BPIC data). Fresh installs seed the new columns directly from
// seed-data/seed.json, so this is a no-op there. Idempotent: once
// the LinkedIn text column exists, it returns without touching
// anything.

// NOTE on the row migration: the new columns sit BETWEEN the old
// ones, so a blind pad (append "") would scramble existing rows
// (the old Platform value would land under LinkedIn text, and so
// on). When the stored columns match the old 5-column layout, each
// old cell is moved to its new position instead:
//   Post -> Post, Platform -> Platform, Scheduled -> Scheduled,
//   Status -> Status, Entity -> Entity; the new LinkedIn text,
//   Facebook text, Image, Published link and Error cells start
//   empty. A layout that matches neither the old nor the new shape
//   (a user-edited column set) is only padded, never remapped.


export const SOCIAL_DB_KEY = "marketing:social-media";

// Final columns, exact order: Post | LinkedIn text | Facebook text |
// Image | Platform (chip) | Scheduled (date) | Status (chip) |
// Published link | Error | Entity. Types follow the seed.json
// format: "chip" renders a status pill, "date" a date cell,
// "file" an image thumb with the record-panel upload control.
export const SOCIAL_COLUMNS: [string, string?][] = [
  ["Post"],
  ["LinkedIn text"],
  ["Facebook text"],
  ["Image", "file"],
  ["Platform", "chip"],
  ["Scheduled", "date"],
  ["Status", "chip"],
  ["Published link"],
  ["Error"],
  ["Entity"],
];

export const SOCIAL_STATUSES = ["Draft", "Scheduled", "Publishing", "Published", "Failed"];

export const SOCIAL_PLATFORMS = ["LinkedIn", "Facebook", "LinkedIn + Facebook"];

const OLD_LABELS = ["Post", "Platform", "Scheduled", "Status", "Entity"];

export async function ensureSocialSchema(db: ActusDb): Promise<void> {
  const row = await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(SOCIAL_DB_KEY) as
    | { cols: string }
    | undefined;
  // No row yet: a fresh install, seeded with the new columns by
  // seedDatabase. Nothing to migrate.
  if (!row) return;
  let cols: [string, string?][];
  try {
    cols = JSON.parse(row.cols) as [string, string?][];
  } catch {
    return;
  }
  const labels = cols.map((c) => c[0]);
  // Already on the new layout.
  if (labels.indexOf("LinkedIn text") !== -1) return;
  const isOldLayout = OLD_LABELS.every((label, i) => labels[i] === label);

  await db.prepare("UPDATE seed_dbs SET cols = ? WHERE key = ?").run(JSON.stringify(SOCIAL_COLUMNS), SOCIAL_DB_KEY);

  const rows = await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?").all(SOCIAL_DB_KEY) as {
    id: string;
    cells: string;
  }[];
  const update = db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?");
  for (const r of rows) {
    let cells: unknown[];
    try {
      cells = JSON.parse(r.cells) as unknown[];
    } catch {
      continue;
    }
    let next: unknown[];
    if (isOldLayout && cells.length >= OLD_LABELS.length + 1) {
      // Remap old positions to new positions (cells[0] is the id).
      next = [cells[0], cells[1], "", "", "", cells[2], cells[3], cells[4], "", "", cells[5]];
    } else {
      next = cells.slice(0, SOCIAL_COLUMNS.length + 1);
      while (next.length < SOCIAL_COLUMNS.length + 1) next.push("");
    }
    await update.run(JSON.stringify(next), SOCIAL_DB_KEY, r.id);
  }

  if (isOldLayout) {
    // The stored views still point at the old positions: Scheduled
    // was c2 and is now c5, Status was c3 and is now c6. Without
    // this the calendar would place posts by the Facebook text
    // column and the board would group by it.
    await db.prepare(
      "UPDATE views SET date_by = 'c5' WHERE db_key = ? AND type = 'calendar' AND date_by = 'c2'"
    ).run(SOCIAL_DB_KEY);
    await db.prepare(
      "UPDATE views SET group_by = 'c6' WHERE db_key = ? AND type = 'board' AND group_by = 'c3'"
    ).run(SOCIAL_DB_KEY);
  }
}
