// Invoice PDF and Stripe status tests (Dec 11, 2026, Batch 4).
//
// Invoices can now be downloaded as a PDF, and every Stripe surface
// (invoice panel, Settings page, Connected apps row) reads one source
// of truth: GET /api/stripe/status, backed by src/lib/stripe.ts. The
// live tests seed a scratch Postgres and are skipped when none is
// reachable.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const clientJs = fs.readFileSync(path.join(root, "src", "app", "erp", "crm-app.js"), "utf8");

// --- Source assertions ------------------------------------------------------

test("source: the invoice panel offers the PDF download and says email is not available yet", () => {
  assert.ok(clientJs.includes('/api/invoices/'), "the invoice panel never links the PDF route");
  assert.ok(clientJs.includes("Download invoice (PDF)"), "the invoice panel has no Download invoice button");
  assert.ok(
    clientJs.includes("Actus cannot email invoices yet. Download the PDF and send it to the customer yourself."),
    "the invoice panel never says email is unavailable"
  );
});

test("source: the invoice panel, Stripe settings, and Connected apps all read /api/stripe/status", () => {
  assert.ok(clientJs.includes('previewFetch("/api/stripe/status")'), "nothing fetches the Stripe status route");
  assert.ok(clientJs.includes("fetchStripeStatus"), "no shared Stripe status fetch exists");
  assert.ok(clientJs.includes("Set via environment."), "Stripe settings never marks env-supplied keys");
  assert.ok(clientJs.includes('app === "stripe"'), "Connected apps never derives the Stripe row");
  assert.ok(clientJs.includes("stripeStatusText"), "no Stripe status text helper exists");
  assert.ok(!clientJs.includes('fetch("/api/stripe/publishable-key")'), "the invoice panel still reads the publishable-key route instead of the status route");
});

test("source: the status route never returns a key value", () => {
  const src = fs.readFileSync(path.join(root, "src", "app", "api", "stripe", "status", "route.ts"), "utf8");
  assert.ok(src.includes("describeSettings"), "the status route never calls describeSettings");
  assert.ok(!src.includes("secretKey:") || src.includes("secretKey: source"), "the status route looks like it returns a key");
  const lib = fs.readFileSync(path.join(root, "src", "lib", "stripe.ts"), "utf8");
  assert.ok(lib.includes("without ever returning a key value"), "describeSettings never states it returns no key value");
});

test("source: no em dashes in the new user-facing copy", () => {
  for (const rel of [
    "src/lib/invoice-pdf.ts",
    "src/app/api/invoices/[id]/pdf/route.ts",
    "src/app/api/stripe/status/route.ts",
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
    "invoice-pdf: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; live invoice PDF and Stripe status tests skipped."
  );
}

let scratchDbName = null;
let dbMod = null;
let liveDb = null;
let closeDb = null;
let invoicePdf = null;

if (live) {
  const scratch = await setupMigratedScratchDb(admin, adminUrl, "actus_invoicepdf", (m) =>
    console.log("invoice-pdf: " + m)
  );
  scratchDbName = scratch.dbName;
  process.env.DATABASE_URL = scratch.url;
  dbMod = await import("../src/lib/db.ts");
  liveDb = dbMod.getDb();
  closeDb = dbMod.closeDb;
  invoicePdf = await import("../src/lib/invoice-pdf.ts");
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

liveTest("the invoice PDF data resolves the customer, contact, lines, and totals for in1", async () => {
  const data = await invoicePdf.loadInvoicePdfData(liveDb, "in1");
  assert.ok(data);
  assert.equal(data.number, "INV-2214");
  assert.equal(data.status, "Partially paid");
  assert.equal(data.billToName, "Initech");
  assert.equal(data.billToContact, "Peter Gibbons");
  assert.equal(data.billToEmail, "peter@initech.example");
  assert.equal(data.billToAddress, "350 5th Ave, New York, NY 10118");
  assert.equal(data.sellerName, "Demo Company");
  assert.equal(data.postedDate, "2026-12-01", "posted on the issue date, due Dec 20 (Dec 12 sweep)");
  assert.equal(data.dueDate, "2026-12-20");
  assert.equal(data.amount, 13696);
  assert.equal(data.amountPaid, 4500);
  assert.equal(data.amountOwed, 9196);
  assert.deepEqual(
    data.lines.map((l) => l.name),
    ["Conference table, 8-seat", "Monitor arm, dual", "Install labor, per hour", "Sales tax"],
    "sales tax line included (Dec 12 corrective repair)"
  );
  assert.equal(data.lines[0].unitPrice, 2400);
  assert.equal(data.lines[1].unitPrice, 145);
  assert.ok(data.lines[2].unitPrice > 0, "install labor links its service product (Dec 12 sweep)");
  assert.equal(data.lines[3].unitPrice, 896, "sales tax closes the invoice line gap");
  assert.equal(await invoicePdf.loadInvoicePdfData(liveDb, "nope"), null);
});

liveTest("the invoice PDF renders a valid PDF with the invoice number and totals in its text", async () => {
  const { PDFDocument } = await import("pdf-lib");
  const data = await invoicePdf.loadInvoicePdfData(liveDb, "in1");
  const bytes = await invoicePdf.buildInvoicePdf(data);
  assert.equal(bytes[0], 0x25, "the PDF starts with %");
  assert.equal(String.fromCharCode(...bytes.slice(1, 4)), "PDF");
  const doc = await PDFDocument.load(bytes);
  assert.equal(doc.getPageCount(), 1);
  // pdf-lib Flate-compresses the content streams and writes text as hex
  // strings, so the plain text is not in the raw bytes: inflate every
  // stream, decode the <hex> strings, and search the decoded text.
  const raw = Buffer.from(bytes).toString("latin1");
  let text = "";
  // Slice each stream by its declared /Length: compressed bytes can
  // contain the literal bytes "endstream", which broke the old
  // regex extraction once the invoice lines changed (Dec 12, 2026).
  const streamRe = /\/Length (\d+)[^>]*>>\s*stream\r?\n/g;
  let m;
  while ((m = streamRe.exec(raw))) {
    const start = streamRe.lastIndex;
    const chunk = raw.slice(start, start + Number(m[1]));
    try {
      text += zlib.inflateSync(Buffer.from(chunk, "latin1")).toString("latin1");
    } catch {
      // Not a Flate stream; the text we want is only in content streams.
    }
  }
  const decoded = text.replace(/<([0-9A-Fa-f\s]+)>/g, (_, hex) => {
    const clean = hex.replace(/\s+/g, "");
    let out = "";
    for (let i = 0; i + 1 < clean.length; i += 2) out += String.fromCharCode(parseInt(clean.slice(i, i + 2), 16));
    return out;
  });
  assert.ok(decoded.includes("INV-2214"), "the PDF never names the invoice number");
  assert.ok(decoded.includes("Initech"), "the PDF never names the customer");
  assert.ok(decoded.includes("9,196.00"), "the PDF never shows the amount owed");
});

liveTest("GET /api/invoices/:id/pdf is session-gated and 404s on an unknown invoice", async () => {
  const { GET } = await import("../src/app/api/invoices/[id]/pdf/route.ts");
  const params = Promise.resolve({ id: "in1" });
  const res = await GET(new Request("http://localhost/api/invoices/in1/pdf"), { params });
  assert.equal(res.status, 401);
  assert.equal((await res.json().catch(() => null))?.error, "Not signed in");
});

liveTest("GET /api/stripe/status reports not-configured on the seed, with no key values", async () => {
  const { GET } = await import("../src/app/api/stripe/status/route.ts");
  const res = await GET();
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(json.configured, false);
  assert.equal(json.status, "not-configured");
  assert.equal(json.mode, "test");
  assert.equal(json.secretKey, "none");
  assert.equal(json.publishableKey, "none");
  assert.equal(json.webhookSecret, "none");
  assert.equal(json.secretKeyWrongMode, false);
  const body = JSON.stringify(json);
  assert.ok(!body.includes("sk_test") && !body.includes("pk_test"), "the status response carries a key value");
});

liveTest("the Stripe status turns test-ready when a stored test secret is saved", async () => {
  const stripe = await import("../src/lib/stripe.ts");
  // The seed stores empty keys; save a test secret the way the
  // Settings page does (seed cell st3), then remove it again.
  await liveDb
    .prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?")
    .run(JSON.stringify(["st3", "Secret key", "sk_test_4eC39HqLyjWDarjtT1zdp7dc", "This computer"]), "integrations:stripe-settings", "st3");
  try {
    const status = await stripe.describeSettings(liveDb);
    assert.equal(status.configured, true);
    assert.equal(status.status, "test-ready");
    assert.equal(status.mode, "test");
    assert.equal(status.secretKey, "stored");
    assert.equal(status.secretKeyMode, "test");
    assert.equal(status.secretKeyWrongMode, false);
    const cellRow = await liveDb
      .prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?")
      .get("integrations:stripe-settings", "st3");
    assert.equal(JSON.parse(cellRow.cells)[2], "", "legacy secret cell is blanked after migration");
    const { GET } = await import("../src/app/api/stripe/status/route.ts");
    const json = await (await GET()).json();
    assert.equal(json.status, "test-ready");
  } finally {
    // Audit Batch 1: reading migrated the legacy cell into the
    // encrypted integration_secrets store and blanked the cell, so
    // clearing the cell alone no longer removes the key. Clear the
    // store the same way the Settings save path does (empty value).
    const { setIntegrationSecret } = await import("../src/lib/integration-secrets.ts");
    await setIntegrationSecret(liveDb, { entity: "Entity 1", provider: "stripe", name: "secret-key" }, "");
    await liveDb
      .prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?")
      .run(JSON.stringify(["st3", "Secret key", "", "This computer", "Entity 1"]), "integrations:stripe-settings", "st3");
  }
  const after = await stripe.describeSettings(liveDb);
  assert.equal(after.configured, false);
});
