// Audit-log viewer (Dec 10, 2026, pre-public four, item 3).
//
// Pure checks (no database): parseAuditEntry reads the action, entity
// and before/after values out of the Change text, and
// auditEntriesToCsv renders the filtered list. Live checks (scratch
// Postgres when one is reachable, else skipped): the seeded trail
// lists and filters, and a logAudit entry with before/after values
// shows up with them parsed.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const { auditEntriesToCsv, auditFilterOptions, listAuditEntries, parseAuditEntry } = await import("../src/lib/audit-view.ts");

// --- Pure: parsing ------------------------------------------------------------

test("parseAuditEntry reads action, entity and record out of a Change line", () => {
  const e = parseAuditEntry("au-x", ["au-x", 'Created "Acme" in Companies · Entity 1', "@co:c1", "Ron Burgundy", "2026-12-03"]);
  assert.equal(e.action, "created");
  assert.equal(e.entity, "Entity 1");
  assert.equal(e.record, "@co:c1");
  assert.equal(e.by, "Ron Burgundy");
  assert.equal(e.when, "2026-12-03");
  assert.equal(e.before, undefined);
  assert.equal(e.after, undefined);
});

test("parseAuditEntry reads before/after values off an edit", () => {
  const e = parseAuditEntry("au-y", [
    "au-y",
    'Edited Status on "Draft quarterly review" in Tasks · Entity 1 (was "In progress", now "Done")',
    "@sb:projects:tasks:t1",
    "Ron Burgundy",
    "2026-12-09",
  ]);
  assert.equal(e.action, "edited");
  assert.equal(e.entity, "Entity 1");
  assert.equal(e.before, "In progress");
  assert.equal(e.after, "Done");
});

test("parseAuditEntry reads structured before/after from the Details column", () => {
  // Entries written after Dec 10, 2026 carry no suffix on the Change
  // text: the values live as JSON in the Details column (cells[5]).
  const e = parseAuditEntry("au-new", [
    "au-new",
    'Edited Status on "Draft quarterly review" in Tasks · Entity 1',
    "@sb:projects:tasks:t1",
    "Ron Burgundy",
    "2026-12-10",
    JSON.stringify({ before: "In progress", after: "Done" }),
  ]);
  assert.equal(e.action, "edited");
  assert.equal(e.entity, "Entity 1");
  assert.equal(e.before, "In progress");
  assert.equal(e.after, "Done");
  // The Details column wins over a suffix when both are present.
  const both = parseAuditEntry("au-both", [
    "au-both",
    'Edited Status on "X" in Tasks · Entity 1 (was "Old", now "Older")',
    "@sb:projects:tasks:t1",
    "Ron Burgundy",
    "2026-12-10",
    JSON.stringify({ before: "Structured before", after: "Structured after" }),
  ]);
  assert.equal(both.before, "Structured before");
  assert.equal(both.after, "Structured after");
  // A Details cell that is not JSON falls back to the old suffix.
  const broken = parseAuditEntry("au-broken", [
    "au-broken",
    'Edited Status on "X" in Tasks · Entity 1 (was "Open", now "Done")',
    "@sb:projects:tasks:t1",
    "Ron Burgundy",
    "2026-12-10",
    "not json",
  ]);
  assert.equal(broken.before, "Open");
  assert.equal(broken.after, "Done");
});

test("parseAuditEntry reads event entries as other", () => {
  const e = parseAuditEntry("au-ev", [
    "au-ev",
    "Downloaded a backup (encrypted): 179 databases, 1,839 seeded rows",
    "",
    "Brendan Steele",
    "2026-12-10",
    "",
  ]);
  assert.equal(e.action, "other");
  assert.equal(e.entity, "");
  assert.equal(e.before, undefined);
  assert.equal(e.after, undefined);
});

test("parseAuditEntry handles deletes and entries with no action or entity", () => {
  const d = parseAuditEntry("au-z", ["au-z", 'Deleted "Old deal" from Deals · Entity 2', "@dl:d9", "Veronica Corningstone", "2026-12-01"]);
  assert.equal(d.action, "deleted");
  assert.equal(d.entity, "Entity 2");
  // The seeded rows (au1-au8) carry plain Change text with no action
  // prefix and no entity tag: they parse as "other" with no entity.
  const plain = parseAuditEntry("au1", ["au1", "Stage moved to Proposal", "@dl:d1", "Veronica Corningstone", "2026-12-03"]);
  assert.equal(plain.action, "other");
  assert.equal(plain.entity, "");
  assert.equal(plain.before, undefined);
});

test("auditEntriesToCsv renders the filtered list with a header", () => {
  const csv = auditEntriesToCsv([
    {
      id: "au-y",
      action: "edited",
      change: 'Edited Status on "X" in Tasks · Entity 1 (was "Open", now "Done")',
      record: "@sb:projects:tasks:t1",
      by: "Ron Burgundy",
      when: "2026-12-09",
      entity: "Entity 1",
      before: "Open",
      after: "Done",
    },
  ]);
  const lines = csv.split(/\r?\n/).filter((l) => l !== "");
  assert.equal(lines[0], "Date,Actor,Action,Entity,Record,Change,Before,After");
  assert.match(lines[1], /2026-12-09/);
  assert.match(lines[1], /Ron Burgundy/);
  assert.match(lines[1], /edited/);
  assert.match(lines[1], /Open/);
  assert.match(lines[1], /Done/);
});

// --- Live Postgres setup ------------------------------------------------------

import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
if (!live) {
  console.log(
    "audit-viewer: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; live audit tests skipped."
  );
}

let dbName = null;
let liveDb = null;
let closeDb = null;

if (live) {
  const scratch = await setupMigratedScratchDb(admin, adminUrl, "actus_audit_test", (m) => console.log("audit-viewer: " + m));
  dbName = scratch.dbName;
  process.env.DATABASE_URL = scratch.url;
  const dbMod = await import("../src/lib/db.ts");
  liveDb = dbMod.getDb();
  closeDb = dbMod.closeDb;
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(liveDb);
}

test.after(async () => {
  if (!live) return;
  if (closeDb) await closeDb();
  if (dbName) await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  await admin.end();
});

const liveTest = live ? test : test.skip;

liveTest("the seeded trail lists newest first and filters by actor and date", async () => {
  // The seed ships 8 audit rows (au1-au8); the private bundle adds
  // none, so the count is 8 in both environments.
  const all = await listAuditEntries(liveDb, {}, 200, 0);
  assert.equal(all.total, 8);
  assert.equal(all.entries.length, 8);
  // Newest first: the last seeded row (au8) is first.
  assert.equal(all.entries[0].when, "2026-12-08");
  // Actor filter: the seeded rows are split between two actors.
  const ron = await listAuditEntries(liveDb, { actor: "Demo Admin" }, 200, 0);
  assert.ok(ron.total > 0 && ron.total < 8, `expected some but not all, got ${ron.total}`);
  assert.ok(ron.entries.every((e) => e.by === "Demo Admin"));
  // Date filter: only the Dec 3 rows.
  const dec3 = await listAuditEntries(liveDb, { from: "2026-12-03", to: "2026-12-03" }, 200, 0);
  assert.equal(dec3.total, 1);
  assert.equal(dec3.entries[0].when, "2026-12-03");
  // Search: the word in au1's Change text.
  const found = await listAuditEntries(liveDb, { q: "proposal" }, 200, 0);
  assert.equal(found.total, 1);
  assert.match(found.entries[0].change, /Proposal/);
  // Filter options carry both seeded actors.
  const options = await auditFilterOptions(liveDb);
  assert.ok(options.actors.includes("Demo Admin"));
  assert.ok(options.actors.includes("Veronica Corningstone"));
});

liveTest("a logAudit edit with before/after shows up with the values parsed", async () => {
  const { logAudit } = await import("../src/lib/audit.ts");
  const id = await logAudit(liveDb, {
    action: "edited",
    dbKey: "projects:tasks",
    dbLabel: "Tasks",
    rowId: "t1",
    title: "Draft quarterly review",
    detail: "Status",
    entity: "Entity 1",
    before: "In progress",
    after: "Done",
  });
  assert.ok(id, "logAudit should return an id");
  const edited = await listAuditEntries(liveDb, { action: "edited" }, 200, 0);
  assert.equal(edited.total, 1);
  assert.equal(edited.entries[0].before, "In progress");
  assert.equal(edited.entries[0].after, "Done");
  assert.equal(edited.entries[0].entity, "Demo Company");
  assert.equal(edited.entries[0].entityTag, "Entity 1");
  // The new entry is the newest row.
  const all = await listAuditEntries(liveDb, {}, 1, 0);
  assert.equal(all.entries[0].id, id);
  // Structured storage (item 7): the row carries six cells, the Change
  // text has no before/after suffix, and the values live as JSON in
  // the Details column.
  const stored = await liveDb
    .prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:audit-trail' AND id = ?")
    .get(id);
  const cells = JSON.parse(stored.cells);
  assert.equal(cells.length, 6);
  assert.doesNotMatch(String(cells[1]), /was "/);
  assert.deepEqual(JSON.parse(String(cells[5])), { before: "In progress", after: "Done" });
});

liveTest("a logAudit event entry shows up under the other action filter", async () => {
  const { logAuditEvent } = await import("../src/lib/audit.ts");
  const id = await logAuditEvent(liveDb, {
    detail: "Downloaded a backup (encrypted): 179 databases, 1,839 seeded rows",
    dbKey: "",
    dbLabel: "Backups",
    actor: "Brendan Steele",
  });
  assert.ok(id, "logAuditEvent should return an id");
  const other = await listAuditEntries(liveDb, { action: "other" }, 200, 0);
  assert.ok(other.entries.some((e) => e.id === id), "the event entry should list under other");
  const found = other.entries.find((e) => e.id === id);
  assert.match(found.change, /Downloaded a backup \(encrypted\)/);
  assert.equal(found.by, "Brendan Steele");
});
