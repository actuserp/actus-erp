// Bank feed posting tests (Dec 11, 2026, Batch 4).
//
// Accepting a categorized bank feed transaction now posts a balanced
// journal entry, dated at the transaction date, in the bank account's
// entity. These tests prove the posting, the double-posting guard, the
// pre-Batch 4 grandfathering, the per-bank-account chart mapping, and
// that the posted entries read through the same report math as the
// seeded books. Pure tests run without a database; the live tests
// seed a scratch Postgres and are skipped when none is reachable.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const clientJs = fs.readFileSync(path.join(root, "src", "app", "erp", "crm-app.js"), "utf8");
const close = (a, b) => Math.abs(a - b) < 0.01;

const { feedTxnJson } = await import("../src/lib/bank-feed.ts");
const { trialBalance, profitAndLoss } = await import("../src/lib/accounting.ts");

// --- Pure: the posted entry rides the feed JSON ---------------------------

test("feedTxnJson carries the posted entry id, null when unposted", () => {
  const base = {
    id: "bf1",
    bank_account: "Business checking",
    date: "2026-12-08",
    payee: "Office Depot",
    description: "Office Depot, printer paper",
    amount: -86.4,
    status: "Inbox",
    suggested_account: "ac26",
    suggested_confidence: 0.9,
    suggested_rule_id: "bfr1",
    suggested_source: "rule",
    account_id: null,
    matched_entry: null,
    matched_kind: null,
    dismissed_match: null,
    posted_entry: null,
  };
  assert.equal(feedTxnJson(base).postedEntry, null);
  assert.equal(feedTxnJson({ ...base, posted_entry: "je99" }).postedEntry, "je99");
});

// --- Source assertions ------------------------------------------------------

test("source: migration 0010 adds posted_entry to bank_feed_txns", () => {
  const sql = fs.readFileSync(path.join(root, "supabase", "migrations", "0010_bank_feed_posting.sql"), "utf8");
  assert.ok(sql.includes("ADD COLUMN IF NOT EXISTS posted_entry"), "migration does not add posted_entry");
  assert.ok(sql.includes("bank_feed_txns"), "migration does not touch bank_feed_txns");
});

test("source: the backup export carries posted_entry, so a restore never loses the double-posting guard", () => {
  const src = fs.readFileSync(path.join(root, "src", "lib", "backup.ts"), "utf8");
  assert.ok(src.includes('{ name: "posted_entry", nullable: true }'), "BACKUP_TABLES has no posted_entry column for bank_feed_txns");
});

test("source: the accept route posts through the shared posting module", () => {
  const src = fs.readFileSync(path.join(root, "src", "app", "api", "bank-feed", "accept", "route.ts"), "utf8");
  assert.ok(src.includes("postFeedTransaction"), "the accept route never calls postFeedTransaction");
  assert.ok(!src.includes("categorization decision only"), "the accept route still carries the v1 categorization-only comment");
});

test("source: the feed page says accepting posts, and the Filed table shows the entry", () => {
  assert.ok(clientJs.includes("Accepting a transaction posts it to the ledger as a balanced journal entry"), "the feed page never says accepting posts");
  assert.ok(clientJs.includes("feedPostedLabel"), "the Filed table never shows the posted entry");
  assert.ok(clientJs.includes("posted to the ledger as"), "the accept toast never names the posted entry");
  assert.ok(clientJs.includes("bankFeedAccept(id, acct, state.activeEntity)"), "accept never sends the active entity");
});

test("source: no em dashes in the new user-facing copy", () => {
  for (const rel of [
    "src/lib/bank-feed-posting.ts",
    "src/lib/journal-posting.ts",
    "src/app/api/bank-feed/accept/route.ts",
    "supabase/migrations/0010_bank_feed_posting.sql",
  ]) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    assert.ok(!src.includes("—"), `${rel} contains an em dash`);
    assert.ok(!src.includes("–"), `${rel} contains an en dash`);
  }
});

// --- Live Postgres tests -------------------------------------------------------

import { createScratchDb, findLivePostgres, scratchDbUrl, setupMigratedScratchDb } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
if (!live) {
  console.log(
    "bank-feed-posting: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; live bank-feed posting tests skipped."
  );
}

let scratchDbName = null;
let dbMod = null;
let liveDb = null;
let closeDb = null;
let posting = null;
let journalPosting = null;

if (live) {
  const scratch = await setupMigratedScratchDb(admin, adminUrl, "actus_bankfeed", (m) =>
    console.log("bank-feed-posting: " + m)
  );
  scratchDbName = scratch.dbName;
  process.env.DATABASE_URL = scratch.url;
  dbMod = await import("../src/lib/db.ts");
  liveDb = dbMod.getDb();
  closeDb = dbMod.closeDb;
  posting = await import("../src/lib/bank-feed-posting.ts");
  journalPosting = await import("../src/lib/journal-posting.ts");
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(liveDb);
}

test.after(async () => {
  if (!live) return;
  if (closeDb) await closeDb();
  if (scratchDbName) await admin.query(`DROP DATABASE IF EXISTS "${scratchDbName}"`);
  await admin.end();
});

const liveTest = live ? test : test.skip;
const ENTITY = "Entity 1";

async function seedRows(dbKey) {
  const rows = await liveDb.prepare("SELECT cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC").all(dbKey);
  return rows.map((r) => JSON.parse(r.cells));
}

async function feedTxn(id) {
  return liveDb.prepare("SELECT * FROM bank_feed_txns WHERE id = ?").get(id);
}

async function entryCount() {
  const row = await liveDb.prepare("SELECT COUNT(*) AS n FROM seed_rows WHERE db_key = ?").get("accounting:journal-entries");
  return Number(row.n);
}

async function reportTotals() {
  const coa = await seedRows("accounting:chart-of-accounts");
  const entries = await seedRows("accounting:journal-entries");
  const lines = await seedRows("accounting:journal-lines");
  const byId = new Map(entries.map((e) => [e[0], e]));
  return {
    tb: trialBalance(coa, lines, byId, ENTITY),
    dec: profitAndLoss(coa, lines, byId, "2026-12", ENTITY),
  };
}

async function insertFeedTxn(id, bankAccount, date, payee, amount, suggested = null) {
  await liveDb
    .prepare(
      "INSERT INTO bank_feed_txns (id, bank_account, date, payee, description, amount, status, suggested_account, suggested_confidence, suggested_rule_id, suggested_source, account_id, matched_entry, matched_kind, dismissed_match, created_at) VALUES (?, ?, ?, ?, ?, ?, 'Inbox', ?, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?)"
    )
    .run(id, bankAccount, date, payee, payee, amount, suggested, date);
}

liveTest("accepting bf1 posts a balanced entry dated at the transaction date, and the reports read it", async () => {
  const before = await reportTotals();
  assert.ok(close(before.tb.debits, 241138.5), `seed trial balance debits ${before.tb.debits}`);
  assert.ok(close(before.dec.net, 73199), `seed Dec net ${before.dec.net}`);
  const entriesBefore = await entryCount();
  const result = await posting.postFeedTransaction(liveDb, "bf1", { entity: ENTITY });
  assert.equal(result.ok, true);
  assert.equal(result.alreadyPosted, false);
  assert.ok(result.entryId);
  assert.match(result.entryNumber || "", /^JE-\d+$/);
  assert.equal(result.txn.status, "Accepted");
  assert.equal(result.txn.accountId, "ac26");
  assert.equal(result.txn.postedEntry, result.entryId);
  const entries = await seedRows("accounting:journal-entries");
  const entry = entries.find((e) => e[0] === result.entryId);
  assert.ok(entry, "the posted entry is stored");
  assert.equal(entry[2], "2026-12-08", "the entry is dated at the transaction date");
  assert.equal(entry[4], ENTITY);
  assert.match(String(entry[3]), /Office Depot/);
  const lines = (await seedRows("accounting:journal-lines")).filter((l) => l[2] === result.entryId);
  assert.equal(lines.length, 2);
  const byAccount = new Map(lines.map((l) => [l[3], l]));
  assert.ok(close(Number(byAccount.get("ac26")?.[4] || 0), 86.4), "Office supplies debited 86.40");
  assert.equal(Number(byAccount.get("ac26")?.[5] || 0), 0);
  assert.ok(close(Number(byAccount.get("ac1")?.[5] || 0), 86.4), "Business checking credited 86.40");
  assert.equal(Number(byAccount.get("ac1")?.[4] || 0), 0);
  const stored = await feedTxn("bf1");
  assert.equal(stored.status, "Accepted");
  assert.equal(stored.account_id, "ac26");
  assert.equal(stored.posted_entry, result.entryId);
  // The reports read the posted entry: both sides of the trial balance
  // rise by the amount, and December expenses (and only expenses) move.
  const after = await reportTotals();
  assert.ok(close(after.tb.debits, 241138.5 + 86.4), `trial balance debits ${after.tb.debits}`);
  assert.ok(close(after.tb.credits, 241138.5 + 86.4), `trial balance credits ${after.tb.credits}`);
  assert.ok(after.tb.balanced);
  assert.ok(close(after.dec.expenseTotal, 2407 + 86.4), `Dec expenses ${after.dec.expenseTotal}`);
  assert.ok(close(after.dec.net, 73199 - 86.4), `Dec net ${after.dec.net}`);
  assert.equal(await entryCount(), entriesBefore + 1);
});

liveTest("re-accepting bf1 posts nothing and returns the original entry", async () => {
  const entriesBefore = await entryCount();
  const first = await feedTxn("bf1");
  const result = await posting.postFeedTransaction(liveDb, "bf1", { entity: ENTITY });
  assert.equal(result.alreadyPosted, true);
  assert.equal(result.entryId, first.posted_entry);
  assert.equal(await entryCount(), entriesBefore, "a second accept must not write a second entry");
});

liveTest("bf0, accepted before Batch 4, stays unposted and reports already filed with no entry", async () => {
  const entriesBefore = await entryCount();
  const result = await posting.postFeedTransaction(liveDb, "bf0", { entity: ENTITY });
  assert.equal(result.alreadyPosted, true);
  assert.equal(result.entryId, null);
  assert.equal(result.entryNumber, null);
  assert.equal(await entryCount(), entriesBefore);
});

liveTest("money in posts the other way round: bank debited, revenue credited", async () => {
  const result = await posting.postFeedTransaction(liveDb, "bf3", { accountId: "ac4", entity: ENTITY });
  assert.equal(result.alreadyPosted, false);
  const lines = (await seedRows("accounting:journal-lines")).filter((l) => l[2] === result.entryId);
  const byAccount = new Map(lines.map((l) => [l[3], l]));
  assert.ok(close(Number(byAccount.get("ac1")?.[4] || 0), 2500), "Business checking debited 2500");
  assert.ok(close(Number(byAccount.get("ac4")?.[5] || 0), 2500), "Service revenue credited 2500");
  const entries = await seedRows("accounting:journal-entries");
  const entry = entries.find((e) => e[0] === result.entryId);
  assert.equal(entry?.[2], "2026-12-01");
});

liveTest("accept with no account fails when there is no suggestion, and an unknown bank account fails", async () => {
  await assert.rejects(posting.postFeedTransaction(liveDb, "bf7", { entity: ENTITY }), /Pick an account first/);
  await insertFeedTxn("bftest1", "No such bank", "2026-12-11", "Ghost Bank", -10, "ac26");
  await assert.rejects(posting.postFeedTransaction(liveDb, "bftest1", { entity: ENTITY }), /Unknown bank account/);
  await insertFeedTxn("bftest2", "Business checking", "2026-12-11", "Zero Corp", 0, "ac26");
  await assert.rejects(posting.postFeedTransaction(liveDb, "bftest2", { entity: ENTITY }), /zero-amount/);
  await insertFeedTxn("bftest3", "Business checking", "2026-12-11", "Unknown Acct", -10, "ac999");
  await assert.rejects(posting.postFeedTransaction(liveDb, "bftest3", { entity: ENTITY }), /unknown account/);
  await assert.rejects(posting.postFeedTransaction(liveDb, "nope", { entity: ENTITY }), /unknown transaction/);
});

liveTest("the per-bank-account chart mapping chooses the bank leg", async () => {
  await liveDb
    .prepare("INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, ?, ?, ?) ON CONFLICT(db_key, col_id, row_id) DO UPDATE SET value = excluded.value")
    .run("accounting:bank-accounts", "coaAccount", "ba1", JSON.stringify("ac6"));
  try {
    const result = await posting.postFeedTransaction(liveDb, "bf5", { entity: ENTITY });
    const lines = (await seedRows("accounting:journal-lines")).filter((l) => l[2] === result.entryId);
    const byAccount = new Map(lines.map((l) => [l[3], l]));
    assert.ok(close(Number(byAccount.get("ac26")?.[4] || 0), 142), "Staples debited to Office supplies");
    assert.ok(close(Number(byAccount.get("ac6")?.[5] || 0), 142), "Business savings credited, not Business checking");
    assert.equal(byAccount.has("ac1"), false);
  } finally {
    await liveDb
      .prepare("DELETE FROM custom_values WHERE db_key = ? AND col_id = ? AND row_id = ?")
      .run("accounting:bank-accounts", "coaAccount", "ba1");
  }
});

liveTest("postJournalEntry refuses unbalanced and zero entries", async () => {
  await assert.rejects(
    journalPosting.postJournalEntry(liveDb, {
      date: "2026-12-11",
      memo: "unbalanced",
      entity: ENTITY,
      lines: [
        { accountId: "ac26", debit: 10, credit: 0 },
        { accountId: "ac1", debit: 0, credit: 9 },
      ],
    }),
    /Unbalanced/
  );
  await assert.rejects(
    journalPosting.postJournalEntry(liveDb, {
      date: "2026-12-11",
      memo: "zero",
      entity: ENTITY,
      lines: [
        { accountId: "ac26", debit: 0, credit: 0 },
        { accountId: "ac1", debit: 0, credit: 0 },
      ],
    }),
    /must move money/
  );
});

liveTest("POST /api/bank-feed/accept posts, re-accepts idempotently, and reports bad input", async () => {
  const { POST } = await import("../src/app/api/bank-feed/accept/route.ts");
  const call = (body) =>
    POST(
      new Request("http://localhost/api/bank-feed/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
    );
  const entriesBefore = await entryCount();
  const res = await call({ id: "bf2", entity: ENTITY });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(json.alreadyPosted, false);
  assert.match(json.entryNumber, /^JE-\d+$/);
  assert.equal(json.txn.status, "Accepted");
  assert.equal(json.txn.postedEntry, json.entryId);
  assert.equal(await entryCount(), entriesBefore + 1);
  const again = await call({ id: "bf2", entity: ENTITY });
  assert.equal(again.status, 200);
  assert.equal((await again.json()).alreadyPosted, true);
  assert.equal(await entryCount(), entriesBefore + 1, "the route re-accept posts nothing");
  const unknown = await call({ id: "nope" });
  assert.equal(unknown.status, 404);
  const noAccount = await call({ id: "bf7" });
  assert.equal(noAccount.status, 400);
  assert.match((await noAccount.json()).error, /Pick an account first/);
  const paid = await call({ id: "bf7", accountId: "ac19", entity: ENTITY });
  assert.equal(paid.status, 200);
  assert.equal((await paid.json()).alreadyPosted, false);
});
