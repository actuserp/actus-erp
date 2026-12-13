// E-signature draft and send (Dec 13, 2026).
//
// Three layers:
//   1. No-database tests: sender routes refuse signed-out callers,
//      decline needs a token, an older backup without the new
//      envelope columns still validates, and source assertions pin
//      the migration, the hashed-token rule, and the screens.
//   2. Live Postgres tests (skipped with a clear note when no
//      Postgres is reachable): draft to send with a hashed token,
//      reminder rotation stopping the earlier link, decline with a
//      reason, expiry and resend, signed reuse refused, business
//      scoping, audit details without token values, legacy plain
//      token upgrade, and migration 0018 applied twice.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

function read(rel) {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

// --- Route gating -------------------------------------------------------------

async function jsonBody(res) {
  return res.json().catch(() => null);
}

function post(url, body) {
  return new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("sender routes are session-gated: signed-out callers get 401", async () => {
  const draft = await import("../src/app/api/esign/draft/route.ts");
  const send = await import("../src/app/api/esign/send/route.ts");
  const remind = await import("../src/app/api/esign/remind/route.ts");
  const reminders = await import("../src/app/api/esign/reminders/route.ts");
  const envelope = await import("../src/app/api/esign/envelope/route.ts");
  const audit = await import("../src/app/api/esign/audit/route.ts");
  const create = await import("../src/app/api/esign/create/route.ts");
  const cases = [
    await draft.POST(post("http://localhost/api/esign/draft", { source: "quote", quoteId: "q9" })),
    await send.POST(post("http://localhost/api/esign/send", { envelopeId: "ev1" })),
    await remind.POST(post("http://localhost/api/esign/remind", { envelopeId: "ev1" })),
    await reminders.GET(new Request("http://localhost/api/esign/reminders?entity=Entity%201")),
    await envelope.GET(new Request("http://localhost/api/esign/envelope?id=ev1")),
    await audit.GET(new Request("http://localhost/api/esign/audit?id=ev1")),
    await create.POST(post("http://localhost/api/esign/create", { title: "Doc", fileName: "doc.pdf" })),
  ];
  for (const res of cases) {
    assert.equal(res.status, 401);
    assert.equal((await jsonBody(res))?.error, "Not signed in");
  }
});

test("decline route needs a token and a reason", async () => {
  const decline = await import("../src/app/api/esign/decline/route.ts");
  const noToken = await decline.POST(post("http://localhost/api/esign/decline", { signerName: "Jordan Ellis", reason: "No" }));
  assert.equal(noToken.status, 400);
  const noReason = await decline.POST(
    post("http://localhost/api/esign/decline", { token: "abc", signerName: "Jordan Ellis", reason: "" })
  );
  assert.equal(noReason.status, 400);
  assert.match((await jsonBody(noReason))?.error || "", /reason/);
});

// --- Backup compatibility -------------------------------------------------------

test("an older backup without the new envelope columns still validates", async () => {
  const { BACKUP_TABLES, validateBackup } = await import("../src/lib/backup.ts");
  const tables = {};
  for (const name of Object.keys(BACKUP_TABLES)) tables[name] = [];
  tables.esign_envelopes = [
    {
      id: "ev1",
      seed_row_id: null,
      title: "Master services agreement",
      company_id: null,
      deal_id: null,
      quote_id: null,
      file_name: "agreement.pdf",
      status: "Sent",
      token: "legacy-plain-token",
      signer_name: "Jordan Ellis",
      signer_email: "jordan@example.com",
      created_at: "2026-12-01T00:00:00.000Z",
      sent_at: "2026-12-01",
      viewed_at: null,
      signed_at: null,
      signer_ip: null,
      content_hash: "abc",
      signed_file_name: null,
    },
  ];
  const checked = validateBackup({
    version: 1,
    kind: "actus-backup",
    exportedAt: "2026-12-13T00:00:00.000Z",
    tables,
  });
  assert.equal(checked.ok, true, JSON.stringify(checked.errors || []));
  const row = checked.data.tables.esign_envelopes[0];
  assert.equal(row.entity, "Entity 1");
  assert.equal(row.reminder_count, 0);
  assert.equal(row.token_hash, null);
  assert.equal(row.expires_at, null);
});

// --- Source assertions ------------------------------------------------------------

test("source: migration 0018 hashes tokens and adds draft send columns", () => {
  const sql = read("supabase/migrations/0018_esign.sql");
  for (const needle of [
    "ADD COLUMN IF NOT EXISTS entity",
    "ADD COLUMN IF NOT EXISTS token_hash",
    "ADD COLUMN IF NOT EXISTS expires_at",
    "ADD COLUMN IF NOT EXISTS declined_at",
    "ADD COLUMN IF NOT EXISTS decline_reason",
    "ADD COLUMN IF NOT EXISTS last_reminded_at",
    "ADD COLUMN IF NOT EXISTS reminder_count",
    "ALTER COLUMN token DROP NOT NULL",
    "sha256(token::bytea)",
    "SET token = NULL",
  ]) {
    assert.ok(sql.includes(needle), "migration 0018 is missing: " + needle);
  }
});

test("source: owner views never return a signing link", () => {
  for (const rel of ["src/app/api/esign/envelope/route.ts", "src/app/api/proposals/[id]/route.ts"]) {
    const src = read(rel);
    assert.ok(!src.includes("signingUrl"), rel + " returns a signing link");
    assert.ok(!src.includes("envelope.token"), rel + " reads a plain token");
  }
});

test("source: screens cover draft, send, reminders, and decline", () => {
  const crm = read("src/app/erp/crm-app.js");
  for (const needle of [
    "Save draft",
    "Send signing link",
    "Create reminder link",
    "Last reminded",
    "esignLoadReminders",
    "Start a new draft",
  ]) {
    assert.ok(crm.includes(needle), "crm-app.js is missing: " + needle);
  }
  const sign = read("src/app/sign/[token]/page.tsx");
  assert.ok(sign.includes("Decline this document"), "signing page has no decline form");
  assert.ok(sign.includes("/api/esign/decline"), "signing page never calls the decline route");
  const proposal = read("src/app/proposals/[id]/page.tsx");
  assert.ok(proposal.includes("Save signing draft"), "proposal page has no draft action");
  assert.ok(proposal.includes("Create reminder link"), "proposal page has no reminder action");
});

test("source: docs name the Supabase Storage home for signed PDFs", () => {
  const docs = read("docs/esign.md");
  assert.ok(docs.includes("actus-uploads"), "docs never name the storage bucket");
  assert.ok(docs.includes("signed-<envelope-id>.pdf"), "docs never name the signed object");
  assert.ok(docs.includes("ephemeral"), "docs never warn about local disk on Vercel");
  assert.ok(docs.includes("SUPABASE_SERVICE_ROLE_KEY"), "docs never name the setup key");
});

test("source: no em dashes or contrast copy in the new signing files", () => {
  for (const rel of [
    "src/lib/esign.ts",
    "src/lib/esign-store.ts",
    "src/lib/esign-draft.ts",
    "src/lib/esign-access.ts",
    "src/app/api/esign/draft/route.ts",
    "src/app/api/esign/send/route.ts",
    "src/app/api/esign/remind/route.ts",
    "src/app/api/esign/reminders/route.ts",
    "src/app/api/esign/decline/route.ts",
    "src/app/api/esign/create/route.ts",
    "src/app/api/esign/envelope/route.ts",
    "src/app/api/esign/audit/route.ts",
    "src/app/api/esign/view/route.ts",
    "src/app/api/proposals/send/route.ts",
    "docs/esign.md",
    "supabase/migrations/0018_esign.sql",
  ]) {
    const src = read(rel);
    assert.ok(!src.includes("—"), rel + " contains an em dash");
    assert.ok(!src.includes("–"), rel + " contains an en dash");
  }
});

// --- Live Postgres tests ------------------------------------------------------------

import { applyMigrations, createScratchDb, findLivePostgres, scratchDbUrl } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
if (!live) {
  console.log(
    "esign-draft-send: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; live draft and send tests skipped."
  );
}

const dbName = live ? await createScratchDb(admin, "actus_esign_test") : null;
let liveDb = null;
let closeDb = null;
let scratchUrl = null;

if (live) {
  scratchUrl = scratchDbUrl(adminUrl, dbName);
  process.env.DATABASE_URL = scratchUrl;
  await applyMigrations(scratchUrl, (msg) => console.log("esign-draft-send: " + msg));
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

async function rawEnvelope(id) {
  return liveDb.prepare("SELECT * FROM esign_envelopes WHERE id = ?").get(id);
}

liveTest("live draft to send: only the token hash is stored", async () => {
  const store = await import("../src/lib/esign-store.ts");
  const { hashToken, defaultFields } = await import("../src/lib/esign.ts");
  const created = await store.createEnvelope(
    {
      title: "Fictional services agreement",
      entity: "Entity 1",
      companyId: null,
      dealId: null,
      fileName: "agreement.pdf",
      signerName: "Jordan Ellis",
      signerEmail: "jordan@example.com",
      contentHash: "a".repeat(64),
      seedRowId: null,
      fields: defaultFields(),
      status: "Draft",
      createdBy: "Demo Admin",
    },
    liveDb
  );
  assert.equal(created.envelope.status, "Draft");
  assert.equal(created.envelope.hasToken, false, "a draft holds no link");
  assert.equal(created.token, null);

  const sent = await store.sendEnvelope(created.envelope.id, { actor: "Demo Admin", expiryDays: 14 }, liveDb);
  assert.equal(sent.envelope.status, "Sent");
  assert.ok(sent.token.length === 64);
  assert.equal(sent.signingUrl, "/sign/" + sent.token);
  assert.ok(sent.expiresAt > new Date().toISOString(), "expiry sits in the future");
  const raw = await rawEnvelope(created.envelope.id);
  assert.equal(raw.token, null, "plain token is never stored");
  assert.equal(raw.token_hash, hashToken(sent.token));
  assert.notEqual(raw.token_hash, sent.token);
  assert.equal((await store.getEnvelopeByToken(sent.token, liveDb))?.id, created.envelope.id);
  assert.equal(await store.getEnvelopeByToken("wrong-token", liveDb), null);

  // Sending again while live is refused. Reminders cover that case.
  await assert.rejects(
    () => store.sendEnvelope(created.envelope.id, { actor: "Demo Admin" }, liveDb),
    /already sent/
  );
});

liveTest("live reminder rotates the link and records the date", async () => {
  const store = await import("../src/lib/esign-store.ts");
  const created = await store.createEnvelope(
    {
      title: "Fictional reminder agreement",
      entity: "Entity 1",
      companyId: null,
      dealId: null,
      fileName: "reminder.pdf",
      signerName: "Jordan Ellis",
      signerEmail: "jordan@example.com",
      contentHash: "b".repeat(64),
      seedRowId: null,
      fields: [],
      status: "Sent",
      createdBy: "Demo Admin",
    },
    liveDb
  );
  const firstToken = created.token;
  const reminded = await store.remindEnvelope(created.envelope.id, { actor: "Demo Admin" }, liveDb);
  assert.notEqual(reminded.token, firstToken);
  assert.equal(await store.getEnvelopeByToken(firstToken, liveDb), null, "earlier link stops working");
  assert.equal((await store.getEnvelopeByToken(reminded.token, liveDb))?.id, created.envelope.id);
  assert.ok(reminded.envelope.lastRemindedAt, "last reminded date is recorded");
  assert.equal(reminded.envelope.reminderCount, 1);
  const reminders = await store.listReminders("Entity 1", liveDb);
  const row = reminders.find((r) => r.envelope.id === created.envelope.id);
  assert.ok(row, "envelope appears on the reminders list");
  assert.equal(row.envelope.lastRemindedAt, reminded.envelope.lastRemindedAt);
});

liveTest("live decline records the reason and kills the link", async () => {
  const store = await import("../src/lib/esign-store.ts");
  const created = await store.createEnvelope(
    {
      title: "Fictional decline agreement",
      entity: "Entity 1",
      companyId: null,
      dealId: null,
      fileName: "decline.pdf",
      signerName: "Jordan Ellis",
      signerEmail: "jordan@example.com",
      contentHash: "c".repeat(64),
      seedRowId: null,
      fields: [],
      status: "Sent",
      createdBy: "Demo Admin",
    },
    liveDb
  );
  const declined = await store.declineEnvelope(
    created.envelope.id,
    { signerName: "Jordan Ellis", reason: "Terms need work.", ip: "203.0.113.10" },
    liveDb
  );
  assert.equal(declined.status, "Declined");
  assert.equal(declined.declineReason, "Terms need work.");
  assert.ok(declined.declinedAt);
  assert.equal(await store.getEnvelopeByToken(created.token, liveDb), null, "declined link is dead");
  await assert.rejects(
    () => store.remindEnvelope(created.envelope.id, { actor: "Demo Admin" }, liveDb),
    /declined/
  );
  const audit = await store.listAudit(created.envelope.id, liveDb);
  assert.deepEqual(
    audit.map((a) => a.event),
    ["sent", "declined"]
  );
  for (const entry of audit) {
    assert.ok(!entry.detail.includes(created.token), "audit detail carries a token value");
  }
});

liveTest("live expiry blocks the link and a fresh send revives it", async () => {
  const store = await import("../src/lib/esign-store.ts");
  const created = await store.createEnvelope(
    {
      title: "Fictional expiry agreement",
      entity: "Entity 1",
      companyId: null,
      dealId: null,
      fileName: "expiry.pdf",
      signerName: "Jordan Ellis",
      signerEmail: "jordan@example.com",
      contentHash: "d".repeat(64),
      seedRowId: null,
      fields: [],
      status: "Draft",
      createdBy: "Demo Admin",
    },
    liveDb
  );
  const sentAt = new Date("2026-01-01T12:00:00.000Z");
  const sent = await store.sendEnvelope(
    created.envelope.id,
    { actor: "Demo Admin", expiryDays: 1, now: sentAt },
    liveDb
  );
  const later = new Date("2026-01-03T12:00:00.000Z");
  const expired = await store.expireEnvelopeIfNeeded(sent.envelope, liveDb, later);
  assert.equal(expired.status, "Expired");
  await assert.rejects(
    () =>
      store.declineEnvelope(
        created.envelope.id,
        { signerName: "Jordan Ellis", reason: "Too late.", ip: null, now: later },
        liveDb
      ),
    /expired/
  );
  const resent = await store.remindEnvelope(
    created.envelope.id,
    { actor: "Demo Admin", expiryDays: 14, now: later },
    liveDb
  );
  assert.equal(resent.envelope.status, "Sent");
  assert.notEqual(resent.token, sent.token);
  assert.equal(await store.getEnvelopeByToken(sent.token, liveDb), null);
  const audit = await store.listAudit(created.envelope.id, liveDb);
  assert.ok(audit.some((a) => a.event === "expired"), "expiry is audited");
});

liveTest("live signed envelope refuses reuse", async () => {
  const store = await import("../src/lib/esign-store.ts");
  const created = await store.createEnvelope(
    {
      title: "Fictional signed agreement",
      entity: "Entity 1",
      companyId: null,
      dealId: null,
      fileName: "signed.pdf",
      signerName: "Jordan Ellis",
      signerEmail: "jordan@example.com",
      contentHash: "e".repeat(64),
      seedRowId: null,
      fields: [],
      status: "Sent",
      createdBy: "Demo Admin",
    },
    liveDb
  );
  await store.setEnvelopeStatus(
    created.envelope.id,
    "Signed",
    { signedAt: new Date().toISOString(), signedFileName: "signed-" + created.envelope.id + ".pdf" },
    liveDb
  );
  await assert.rejects(
    () => store.sendEnvelope(created.envelope.id, { actor: "Demo Admin" }, liveDb),
    /already signed/
  );
  await assert.rejects(
    () => store.remindEnvelope(created.envelope.id, { actor: "Demo Admin" }, liveDb),
    /already signed/
  );
  await assert.rejects(
    () =>
      store.declineEnvelope(
        created.envelope.id,
        { signerName: "Jordan Ellis", reason: "Changed my mind.", ip: null },
        liveDb
      ),
    /already signed/
  );
});

liveTest("live business scoping keeps envelopes apart", async () => {
  const store = await import("../src/lib/esign-store.ts");
  const created = await store.createEnvelope(
    {
      title: "Fictional other business agreement",
      entity: "Entity 2",
      companyId: null,
      dealId: null,
      fileName: "other.pdf",
      signerName: "Jordan Ellis",
      signerEmail: "jordan@example.com",
      contentHash: "f".repeat(64),
      seedRowId: null,
      fields: [],
      status: "Sent",
      createdBy: "Demo Admin",
    },
    liveDb
  );
  assert.equal(await store.getEnvelopeForBusiness(created.envelope.id, "Entity 1", liveDb), null);
  assert.equal(
    (await store.getEnvelopeForBusiness(created.envelope.id, "Entity 2", liveDb))?.id,
    created.envelope.id
  );
  const mine = await store.listEnvelopes("Entity 1", liveDb);
  assert.ok(!mine.some((e) => e.id === created.envelope.id), "other business envelope leaked");
  const reminders = await store.listReminders("Entity 1", liveDb);
  assert.ok(!reminders.some((r) => r.envelope.id === created.envelope.id));
  const otherReminders = await store.listReminders("Entity 2", liveDb);
  assert.ok(otherReminders.some((r) => r.envelope.id === created.envelope.id));
});

liveTest("live draft from a quote updates recipient on resave", async () => {
  const { createQuoteDraft } = await import("../src/lib/esign-draft.ts");
  const first = await createQuoteDraft(liveDb, {
    entity: "Entity 1",
    actor: "Demo Admin",
    quoteId: "q9",
    signerName: "Jordan Ellis",
    signerEmail: "jordan@example.com",
  });
  assert.equal(first.envelope.status, "Draft");
  assert.equal(first.envelope.quoteId, "q9");
  assert.equal(first.envelope.fileName, null);
  const second = await createQuoteDraft(liveDb, {
    entity: "Entity 1",
    actor: "Demo Admin",
    quoteId: "q9",
    signerName: "Jordan Ellis",
    signerEmail: "jordan.ellis@example.com",
  });
  assert.equal(second.alreadyDraft, true);
  assert.equal(second.envelope.id, first.envelope.id);
  assert.equal(second.envelope.signerEmail, "jordan.ellis@example.com");
  await assert.rejects(
    () =>
      createQuoteDraft(liveDb, {
        entity: "Entity 2",
        actor: "Demo Admin",
        quoteId: "q9",
        signerName: "Jordan Ellis",
        signerEmail: "jordan@example.com",
      }),
    /another business/
  );
});

liveTest("live legacy plain token upgrades to a hash on first use", async () => {
  const store = await import("../src/lib/esign-store.ts");
  const { hashToken } = await import("../src/lib/esign.ts");
  await liveDb
    .prepare(
      "INSERT INTO esign_envelopes (id, seed_row_id, title, entity, company_id, deal_id, quote_id, file_name, status, token, signer_name, signer_email, created_at, sent_at, content_hash) " +
        "VALUES ('evlegacy1', NULL, 'Fictional legacy agreement', 'Entity 1', NULL, NULL, NULL, 'legacy.pdf', 'Sent', 'legacy-plain-token-value', 'Jordan Ellis', 'jordan@example.com', '2026-12-01T00:00:00.000Z', '2026-12-01', 'abc')"
    )
    .run();
  const found = await store.getEnvelopeByToken("legacy-plain-token-value", liveDb);
  assert.equal(found?.id, "evlegacy1");
  const raw = await rawEnvelope("evlegacy1");
  assert.equal(raw.token, null, "plain token cleared after upgrade");
  assert.equal(raw.token_hash, hashToken("legacy-plain-token-value"));
});

liveTest("live migration 0018 applies twice without change", async () => {
  const { Client } = await import("pg");
  const sql = read("supabase/migrations/0018_esign.sql");
  const client = new Client({ connectionString: scratchUrl });
  await client.connect();
  try {
    await client.query(sql);
    await client.query(sql);
    const { rows } = await client.query(
      "SELECT COUNT(*) AS c FROM esign_envelopes WHERE token IS NOT NULL"
    );
    assert.equal(Number(rows[0].c), 0, "no plain tokens remain after the migration");
  } finally {
    await client.end();
  }
});

test("source: middleware lets a signing-link recipient decline without a session", () => {
  const middleware = read("src/middleware.ts");
  assert.ok(
    middleware.includes('path === "/api/esign/decline"'),
    "decline route is behind the session gate, so external recipients cannot decline"
  );
});
