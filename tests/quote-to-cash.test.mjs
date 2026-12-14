// Quote-to-cash chain tests (Dec 11, 2026, Batch 4).
//
// The Dec 10 live audit read 0 quotes against 22 quote lines worth
// $78,036, 0 suppliers, 0 products, and $0 job costing and client
// profitability despite $75,606 in invoices. On the seeded fresh
// install the chain links end to end: this check proves it, and pins
// the entity-filter explanation (the audit ran with the BPIC entity
// active, and the whole seeded master belongs to Entity 1). The live
// tests seed a scratch Postgres and are skipped when none is
// reachable.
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

// --- Source assertions ------------------------------------------------------

test("source: the master data has add and edit UI: CRM companies and contacts, seed suppliers and products", () => {
  // CRM (companies, contacts, deals): the + New button calls addRecord,
  // which defaults the record to the active entity; the record panel
  // edits it. Seed tables (suppliers, products): the quiet + New row
  // at the bottom of the table (Batch E) calls
  // addSeedRecord, and the row Edit button opens the record panel.
  assert.ok(clientJs.includes("newBtn") && clientJs.includes("+ New "), "the CRM pages have no + New button");
  assert.ok(clientJs.includes('nb.addEventListener("click", addRecord)'), "the CRM + New button never calls addRecord");
  assert.ok(clientJs.includes("newSeedBtn") && clientJs.includes("notion-new-btn"), "the seed tables have no quiet + New row at the bottom");
  assert.ok(clientJs.includes('nsb.addEventListener("click", function () { addSeedRecord(dbKey); })'), "the bottom + New row never calls addSeedRecord");
});

test("source: the chain check covers quotes, lines, orders, invoices, bills, and payments", () => {
  const src = fs.readFileSync(path.join(root, "src", "lib", "quote-to-cash.ts"), "utf8");
  for (const kind of [
    "quote-company",
    "quote-contact",
    "quote-line-quote",
    "quote-line-product",
    "order-quote",
    "invoice-company",
    "invoice-order",
    "invoice-job",
    "invoice-entry",
    "invoice-line-invoice",
    "invoice-line-product",
    "bill-vendor",
    "payment-invoice",
  ]) {
    assert.ok(src.includes(`"${kind}"`), `the chain check never reports ${kind}`);
  }
  assert.ok(src.includes("entity-filter"), "the chain check never records the entity-filter explanation");
});

test("source: no em dashes in the new user-facing copy", () => {
  const src = fs.readFileSync(path.join(root, "src", "lib", "quote-to-cash.ts"), "utf8");
  assert.ok(!src.includes("—"), "quote-to-cash.ts contains an em dash");
  assert.ok(!src.includes("–"), "quote-to-cash.ts contains an en dash");
});

// --- Live Postgres tests -------------------------------------------------------

import { createScratchDb, findLivePostgres, scratchDbUrl, setupMigratedScratchDb } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
if (!live) {
  console.log(
    "quote-to-cash: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; live quote-to-cash tests skipped."
  );
}

let scratchDbName = null;
let dbMod = null;
let liveDb = null;
let closeDb = null;
let chain = null;

if (live) {
  const scratch = await setupMigratedScratchDb(admin, adminUrl, "actus_q2c", (m) =>
    console.log("quote-to-cash: " + m)
  );
  scratchDbName = scratch.dbName;
  process.env.DATABASE_URL = scratch.url;
  dbMod = await import("../src/lib/db.ts");
  liveDb = dbMod.getDb();
  closeDb = dbMod.closeDb;
  chain = await import("../src/lib/quote-to-cash.ts");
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

liveTest("the seeded master is a real customer, vendor, and product master", async () => {
  // Counts are the public seed plus the two Demo verticals, which
  // seedDatabase appends: agency adds 4 companies, 6 contacts, 3 quotes,
  // 3 jobs; restaurants adds 5 companies, 5 contacts, 4 suppliers,
  // 6 products, 2 quotes, 2 jobs. The verticals add 8 quote lines
  // for their 5 quotes (Dec 13, 2026 sweep) and no invoices, invoice
  // lines, or vendor bills.
  const result = await chain.checkQuoteToCashChain(liveDb);
  assert.equal(result.counts.companies, 35, "seeded companies");
  assert.equal(result.counts.contacts, 87, "seeded contacts");
  assert.equal(result.counts.suppliers, 12, "seeded suppliers");
  assert.equal(result.counts.products, 19, "seeded products including 5 service products (Dec 12 sweep)");
  assert.equal(result.counts.quotes, 14, "seeded quotes");
  assert.equal(result.counts.quoteLines, 30, "seeded quote lines, vertical lines included");
  assert.equal(result.counts.invoices, 6, "seeded invoices");
  assert.equal(result.counts.invoiceLines, 22, "seeded invoice lines, sales tax lines included");
  assert.equal(result.counts.vendorBills, 6, "seeded vendor bills");
  assert.equal(result.counts.jobs, 11, "seeded jobs");
});

liveTest("the quote-to-cash chain links end to end on the seeded install", async () => {
  const result = await chain.checkQuoteToCashChain(liveDb);
  assert.deepEqual(result.breaks, [], "the chain must have no breaks: " + JSON.stringify(result.breaks));
  assert.equal(result.ok, true);
});

liveTest("the quote lines are worth the quotes they belong to, not orphans", async () => {
  const seed = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "seed.json"), "utf8"));
  const subtotal = seed["sales:quotes-and-proposals"].rows.reduce((s, r) => s + Number(r[5] || 0), 0);
  assert.equal(subtotal, 78036, "the nine quotes subtotal $78,036, the figure the audit read as orphan lines");
  const result = await chain.checkQuoteToCashChain(liveDb);
  assert.ok(!result.breaks.some((b) => b.kind === "quote-line-quote"), "no quote line is orphaned");
});

liveTest("breaking one link is reported, with the record and the missing target", async () => {
  // Point one quote line at a quote that does not exist, check, restore.
  const before = await liveDb
    .prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?")
    .get("sales:quote-lines", "ql1");
  const cells = JSON.parse(before.cells);
  cells[2] = "@sb:sales:quotes-and-proposals:q999";
  await liveDb
    .prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?")
    .run(JSON.stringify(cells), "sales:quote-lines", "ql1");
  try {
    const result = await chain.checkQuoteToCashChain(liveDb);
    assert.equal(result.ok, false);
    assert.ok(
      result.breaks.some((b) => b.kind === "quote-line-quote" && b.id === "ql1" && b.detail.includes("q999")),
      "the broken quote line must be reported: " + JSON.stringify(result.breaks)
    );
  } finally {
    await liveDb
      .prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?")
      .run(before.cells, "sales:quote-lines", "ql1");
  }
  const after = await chain.checkQuoteToCashChain(liveDb);
  assert.equal(after.ok, true, "restoring the link repairs the chain");
});
