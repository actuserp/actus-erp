// Commercial proposals with online signing (feature f19, Dec 10, 2026).
//
// Three layers:
//   1. No-database tests (always run): the proposal helpers over
//      fixture data, the snapshot hash rules, and the signed-out 401s
//      for the two new API routes. Source assertions pin the quote
//      record panel link, the migration, and the signing page seam.
//   2. Live Postgres tests (skipped with a clear note when no
//      Postgres is reachable): loading a seeded quote as a proposal
//      with its lines, the Draft to Sent status move, and the envelope
//      round-trip that links a quote to its signing envelope.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const proposals = await import("../src/lib/proposals.ts");
const {
  canSendForSignature,
  formatMoney,
  loadProposal,
  loadQuote,
  loadQuoteLines,
  parseQuoteMarker,
  proposalAcceptanceHash,
  proposalSnapshot,
  proposalSnapshotMatches,
  quoteMarker,
  setQuoteStatus,
} = proposals;

// --- Pure helpers ------------------------------------------------------------

function fixtureProposal() {
  return {
    quote: {
      id: "q9",
      title: "Q-1053 Landscaping retainer, quarterly",
      companyRef: "@co:co21",
      companyName: "Fictional Landscaping Co",
      dealRef: "@dl:d9",
      contact: "Jordan Ellis",
      subtotal: 3600,
      tax: 0,
      total: 3600,
      status: "Draft",
      validUntil: "2026-12-31",
      terms: "Quarterly billing, net 30 days.",
      location: "Remote",
      department: "Sales",
      project: "",
      entity: "Entity 1",
    },
    lines: [{ id: "ql22", name: "Quarterly landscaping", product: "" }],
  };
}

test("canSendForSignature: only a Draft quote can be sent", () => {
  const p = fixtureProposal();
  assert.equal(canSendForSignature(p.quote), true);
  assert.equal(canSendForSignature({ ...p.quote, status: "Sent" }), false);
  assert.equal(canSendForSignature({ ...p.quote, status: "Accepted" }), false);
  assert.equal(canSendForSignature({ ...p.quote, status: "Declined" }), false);
});

test("formatMoney shows dollars with two decimals", () => {
  assert.equal(formatMoney(13696), "$13,696.00");
  assert.equal(formatMoney(0), "$0.00");
  assert.equal(formatMoney(87.5), "$87.50");
});

test("quoteMarker round-trips through parseQuoteMarker", () => {
  assert.equal(quoteMarker("q7"), "@sb:sales:quotes-and-proposals:q7");
  assert.equal(parseQuoteMarker("@sb:sales:quotes-and-proposals:q7"), "q7");
  assert.equal(parseQuoteMarker("@sb:sales:sales-orders:so1"), null);
  assert.equal(parseQuoteMarker(""), null);
});

test("proposalSnapshot is stable, and any accepted term changes the hash", () => {
  const p = fixtureProposal();
  const first = proposalAcceptanceHash(p);
  assert.equal(first, proposalAcceptanceHash(fixtureProposal()), "same proposal, same hash");
  assert.equal(first.length, 64, "SHA-256 hex");
  assert.equal(proposalSnapshotMatches(p, first), true);
  assert.equal(proposalSnapshotMatches(p, "0".repeat(64)), false);
  assert.equal(proposalSnapshotMatches(p, null), false);
  const changedTotal = fixtureProposal();
  changedTotal.quote.total = 3700;
  assert.notEqual(proposalAcceptanceHash(changedTotal), first, "a changed total changes the hash");
  const changedLine = fixtureProposal();
  changedLine.lines = [{ id: "ql22", name: "Monthly landscaping", product: "" }];
  assert.notEqual(proposalAcceptanceHash(changedLine), first, "a changed line changes the hash");
  const changedTerms = fixtureProposal();
  changedTerms.quote.terms = "Net 15 days.";
  assert.notEqual(proposalAcceptanceHash(changedTerms), first, "changed terms change the hash");
  const snap = proposalSnapshot(p);
  assert.equal(snap.quoteId, "q9");
  assert.deepEqual(snap.lines, ["Quarterly landscaping"]);
  assert.equal(snap.total, 3600);
});

// --- Route gating: signed-out callers get 401 --------------------------------

async function jsonBody(res) {
  return res.json().catch(() => null);
}

test("GET /api/proposals/:id is session-gated: signed-out callers get 401", async () => {
  const { GET } = await import("../src/app/api/proposals/[id]/route.ts");
  const res = await GET(new Request("http://localhost/api/proposals/q9"), { params: Promise.resolve({ id: "q9" }) });
  assert.equal(res.status, 401);
  assert.equal((await jsonBody(res))?.error, "Not signed in");
});

test("POST /api/proposals/send is session-gated: signed-out callers get 401", async () => {
  const { POST } = await import("../src/app/api/proposals/send/route.ts");
  const res = await POST(
    new Request("http://localhost/api/proposals/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ quoteId: "q9", signerName: "Jordan Ellis", signerEmail: "jordan@example.com" }),
    })
  );
  assert.equal(res.status, 401);
  assert.equal((await jsonBody(res))?.error, "Not signed in");
});

// --- Source assertions: wiring and seam --------------------------------------

test("source: the quote record panel links to the proposal document", () => {
  const src = fs.readFileSync(path.join(root, "src", "app", "erp", "crm-app.js"), "utf8");
  assert.ok(src.includes("/proposals/"), "the quote Chain section has no proposal link");
  assert.ok(src.includes("Open the proposal document"), "the proposal link has no label");
});

test("source: migration 0008 adds quote_id to the envelopes table", () => {
  const sql = fs.readFileSync(path.join(root, "supabase", "migrations", "0008_proposal_signing.sql"), "utf8");
  assert.ok(sql.includes("ADD COLUMN IF NOT EXISTS quote_id"), "migration does not add quote_id");
  assert.ok(sql.includes("esign_envelopes"), "migration does not touch esign_envelopes");
});

test("source: the backup export carries the proposal link column", () => {
  const src = fs.readFileSync(path.join(root, "src", "lib", "backup.ts"), "utf8");
  assert.ok(src.includes('name: "quote_id"'), "BACKUP_TABLES has no quote_id column for esign_envelopes");
});

test("source: the signing page renders a proposal document when there is no PDF", () => {
  const src = fs.readFileSync(path.join(root, "src", "app", "sign", "[token]", "page.tsx"), "utf8");
  assert.ok(src.includes("j.proposal"), "the signing page never reads the proposal from the view route");
  assert.ok(src.includes("Accept and sign this proposal"), "the signing page has no proposal accept button");
  assert.ok(src.includes("Your acceptance is recorded."), "the proposal done state still offers a PDF download");
});

test("source: the proposal page sends from Draft and shows the signing link", () => {
  const src = fs.readFileSync(path.join(root, "src", "app", "proposals", "[id]", "page.tsx"), "utf8");
  assert.ok(src.includes('fetch("/api/proposals/send"'), "the proposal page never calls the send route");
  assert.ok(src.includes("Send for signature"), "the proposal page has no send button");
  assert.ok(src.includes("Copy link"), "the proposal page has no copy link button");
  assert.ok(src.includes("Accepted."), "the proposal page never shows the accepted state");
});

test("source: no em dashes in the new user-facing copy", () => {
  for (const rel of [
    "src/app/proposals/[id]/page.tsx",
    "src/app/sign/[token]/page.tsx",
    "src/lib/proposals.ts",
    "src/app/api/proposals/send/route.ts",
    "src/app/api/esign/sign/route.ts",
    "src/app/api/esign/view/route.ts",
    "supabase/migrations/0008_proposal_signing.sql",
  ]) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    assert.ok(!src.includes("—"), `${rel} contains an em dash`);
    assert.ok(!src.includes("–"), `${rel} contains an en dash`);
  }
});

// --- Live Postgres tests -------------------------------------------------------

import { applyMigrations, createScratchDb, findLivePostgres, scratchDbUrl } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
if (!live) {
  console.log(
    "proposals: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; live proposal tests skipped."
  );
}

const dbName = live ? await createScratchDb(admin, "actus_proposals_test") : null;
let liveDb = null;
let closeDb = null;

if (live) {
  const scratchUrl = scratchDbUrl(adminUrl, dbName);
  process.env.DATABASE_URL = scratchUrl;
  await applyMigrations(scratchUrl, (msg) => console.log("proposals: " + msg));
  const dbMod = await import("../src/lib/db.ts");
  liveDb = dbMod.getDb();
  closeDb = dbMod.closeDb;
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(liveDb);
  await closeDb();
  liveDb = dbMod.getDb();
}

test.after(async () => {
  if (!live) return;
  if (closeDb) await closeDb();
  await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  await admin.end();
});

const liveTest = live ? test : test.skip;

liveTest("live proposal loads a seeded Draft quote with its lines and totals", async () => {
  const proposal = await loadProposal(liveDb, "q9");
  assert.ok(proposal, "q9 loads");
  assert.equal(proposal.quote.title, "Q-1053 Landscaping retainer, quarterly");
  assert.equal(proposal.quote.status, "Draft");
  assert.equal(proposal.quote.subtotal, 3600);
  assert.equal(proposal.quote.tax, 0);
  assert.equal(proposal.quote.total, 3600);
  assert.equal(proposal.quote.validUntil, "2026-12-31");
  assert.deepEqual(
    proposal.lines.map((l) => l.name),
    ["Quarterly landscaping"]
  );
  assert.equal(await loadProposal(liveDb, "no-such-quote"), null);
  const q1 = await loadQuote(liveDb, "q1");
  assert.equal(q1.status, "Accepted");
  assert.equal(q1.total, 13696);
  assert.deepEqual(
    (await loadQuoteLines(liveDb, "q1")).map((l) => l.name),
    ["Conference table, 8-seat", "Monitor arm, dual", "Install labor, per hour"]
  );
});

liveTest("live status move: Draft to Sent and back, through the Status cell", async () => {
  const before = await loadQuote(liveDb, "q9");
  assert.equal(before.status, "Draft");
  assert.equal(await setQuoteStatus(liveDb, "q9", "Sent", "Test Runner"), true);
  assert.equal((await loadQuote(liveDb, "q9")).status, "Sent");
  assert.equal(await setQuoteStatus(liveDb, "q9", "Draft", "Test Runner"), true);
  assert.equal((await loadQuote(liveDb, "q9")).status, "Draft");
  assert.equal(await setQuoteStatus(liveDb, "no-such-quote", "Sent", "Test Runner"), false);
});

liveTest("live envelope round-trip: a quote links to its signing envelope", async () => {
  const store = await import("../src/lib/esign-store.ts");
  const proposal = await loadProposal(liveDb, "q9");
  const hash = proposalAcceptanceHash(proposal);
  const created = await store.createEnvelope(
    {
      title: "Proposal: " + proposal.quote.title,
      entity: "Entity 1",
      companyId: null,
      dealId: null,
      fileName: null,
      status: "Sent",
      plainToken: "test-token-" + "q9",
      signerName: "Jordan Ellis",
      signerEmail: "jordan@example.com",
      contentHash: hash,
      seedRowId: null,
      fields: [],
      quoteId: "q9",
    },
    liveDb
  );
  const envelope = created.envelope;
  assert.equal(created.token, "test-token-" + "q9");
  assert.equal(envelope.status, "Sent");
  assert.equal(envelope.quoteId, "q9");
  assert.equal(envelope.fileName, null);
  assert.equal(envelope.contentHash, hash);
  const found = await store.getEnvelopeByQuoteId("q9", liveDb);
  assert.equal(found?.id, envelope.id);
  assert.equal(found?.hasToken, true, "only the token hash is stored");
  assert.equal((await store.getEnvelopeByToken("test-token-q9", liveDb))?.id, envelope.id);
  // The stored hash still matches the proposal, and a tampered
  // proposal no longer matches: signing would be refused.
  assert.equal(proposalSnapshotMatches(proposal, found.contentHash), true);
  const tampered = await loadProposal(liveDb, "q9");
  tampered.quote.total = 9999;
  assert.equal(proposalSnapshotMatches(tampered, found.contentHash), false);
  // Signing the envelope flips the quote to Accepted.
  await store.setEnvelopeStatus(envelope.id, "Signed", { signedAt: new Date().toISOString() }, liveDb);
  await setQuoteStatus(liveDb, "q9", "Accepted", "Jordan Ellis");
  assert.equal((await loadQuote(liveDb, "q9")).status, "Accepted");
  await setQuoteStatus(liveDb, "q9", "Draft", "Test Runner");
});
