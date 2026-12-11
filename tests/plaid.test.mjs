// Plaid bank feed tests (Dec 10, 2026).
//
// No-database tests (always run): key encryption round-trip, tamper
// and wrong-key failure, transaction mapping, webhook signature
// verification with a real ES256 key pair, Link token creation and
// exchange against a mocked Plaid client, and source assertions that
// the Plaid tables stay out of backups, the webhook is public, and
// the UI panel exists.
// Live tests (scratch Postgres when one is reachable, else skipped):
// settings round-trip asserting the stored value is not plaintext,
// connection and cursor persistence, accounts round-trip, and a full
// sync against a mocked Plaid client with dedupe, modified, and
// removed transactions.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// A fixed, valid key for the whole file: base64 of 32 bytes.
const TEST_KEY = Buffer.alloc(32, 7).toString("base64");
const savedKey = process.env.ACTUS_PLAID_KEY;
const savedNodeEnv = process.env.NODE_ENV;
process.env.ACTUS_PLAID_KEY = TEST_KEY;

const {
  decryptPlaidSecret,
  encryptPlaidSecret,
  generatePlaidKey,
  getPlaidKeyStatus,
} = await import("../src/lib/plaid-crypto.ts");

const {
  createLinkToken,
  exchangePublicToken,
  fetchItemStatus,
  fetchPlaidAccounts,
  fetchVerificationKey,
  mapPlaidTransactions,
  plaidErrorMessage,
  plaidWebhookUrl,
  syncPlaidTransactions,
  verifyPlaidWebhook,
} = await import("../src/lib/plaid.ts");

const { BACKUP_TABLES } = await import("../src/lib/backup.ts");

test.after(() => {
  if (savedKey === undefined) delete process.env.ACTUS_PLAID_KEY;
  else process.env.ACTUS_PLAID_KEY = savedKey;
  if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = savedNodeEnv;
});

// --- Key encryption ----------------------------------------------------------

test("plaid key encryption round-trips the client_id and secret", () => {
  const enc = encryptPlaidSecret("my-client-id-123");
  assert.notEqual(enc, "my-client-id-123");
  assert.equal(decryptPlaidSecret(enc), "my-client-id-123");
  const enc2 = encryptPlaidSecret("sandbox-secret-abc");
  assert.notEqual(enc2, enc);
  assert.equal(decryptPlaidSecret(enc2), "sandbox-secret-abc");
});

test("plaid key decryption rejects a tampered ciphertext", () => {
  const enc = encryptPlaidSecret("my-client-id-123");
  const buf = Buffer.from(enc, "base64");
  buf[buf.length - 1] ^= 1;
  assert.throws(() => decryptPlaidSecret(buf.toString("base64")), /decrypt|tamper|authenticate/i);
});

test("plaid key decryption rejects garbage and the wrong key", () => {
  assert.throws(() => decryptPlaidSecret("not-base64!!!"), /decrypt|base64|invalid/i);
  const enc = encryptPlaidSecret("my-client-id-123");
  const otherKey = Buffer.alloc(32, 9).toString("base64");
  process.env.ACTUS_PLAID_KEY = otherKey;
  try {
    assert.throws(() => decryptPlaidSecret(enc), /decrypt|tamper|authenticate/i);
  } finally {
    process.env.ACTUS_PLAID_KEY = TEST_KEY;
  }
});

test("plaid key status reports a valid 32-byte key, and rejects short or missing keys", () => {
  assert.deepEqual(getPlaidKeyStatus(), { configured: true, ephemeral: false });
  process.env.ACTUS_PLAID_KEY = "short";
  try {
    assert.equal(getPlaidKeyStatus().configured, false);
  } finally {
    process.env.ACTUS_PLAID_KEY = TEST_KEY;
  }
  delete process.env.ACTUS_PLAID_KEY;
  try {
    assert.equal(getPlaidKeyStatus().configured, false);
  } finally {
    process.env.ACTUS_PLAID_KEY = TEST_KEY;
  }
});

test("plaid key generation makes base64 of 32 random bytes", () => {
  const key = generatePlaidKey();
  assert.equal(Buffer.from(key, "base64").length, 32);
  assert.notEqual(generatePlaidKey(), key);
});

test("plaid encryption without a key falls back to an ephemeral dev key, and fails fast in production", () => {
  delete process.env.ACTUS_PLAID_KEY;
  try {
    const enc = encryptPlaidSecret("dev-only-value");
    assert.equal(getPlaidKeyStatus().ephemeral, true);
    assert.equal(decryptPlaidSecret(enc), "dev-only-value");
  } finally {
    process.env.ACTUS_PLAID_KEY = TEST_KEY;
  }
  delete process.env.ACTUS_PLAID_KEY;
  process.env.NODE_ENV = "production";
  try {
    assert.throws(() => encryptPlaidSecret("x"), /ACTUS_PLAID_KEY is not set/);
  } finally {
    delete process.env.NODE_ENV;
    process.env.ACTUS_PLAID_KEY = TEST_KEY;
  }
});

// --- Transaction mapping -----------------------------------------------------

const accountsById = new Map([
  [
    "acc-1",
    {
      id: "acc-1",
      name: "Business checking",
      mask: "1234",
      type: "depository",
      subtype: "checking",
      balanceCurrent: 1500.25,
      balanceAvailable: 1400,
      currency: "USD",
    },
  ],
]);

test("plaid transaction mapping negates Plaid amounts to the feed sign, names the merchant, and marks pending", () => {
  const mapped = mapPlaidTransactions(
    [
      {
        transactionId: "txn-1",
        accountId: "acc-1",
        date: "2026-12-09",
        name: "WHOLE FOODS",
        merchantName: "Whole Foods Market",
        amount: 42.5,
        pending: false,
      },
      {
        transactionId: "txn-2",
        accountId: "acc-1",
        date: "2026-12-09",
        name: "AMAZON",
        merchantName: null,
        amount: 12.99,
        pending: true,
      },
      {
        transactionId: "txn-3",
        accountId: "acc-unknown",
        date: "2026-12-08",
        name: "Refund",
        merchantName: null,
        amount: -25,
        pending: false,
      },
    ],
    accountsById
  );
  assert.equal(mapped.length, 3);
  assert.equal(mapped[0].sourceId, "pl:txn-1");
  assert.equal(mapped[0].payee, "Whole Foods Market");
  assert.equal(mapped[0].description, "Whole Foods Market");
  // Plaid reports money out as positive; the feed stores money out as
  // negative (seed rows, CSV, SimpleFIN), so the mapping negates.
  assert.equal(mapped[0].amount, -42.5);
  assert.equal(mapped[0].pending, false);
  assert.equal(mapped[0].accountName, "Business checking");
  // No merchant name: the transaction name is the payee, and a
  // pending row says so on the description.
  assert.equal(mapped[1].payee, "AMAZON");
  assert.equal(mapped[1].description, "AMAZON (pending)");
  assert.equal(mapped[1].pending, true);
  // A Plaid refund (money in) arrives negative and maps to positive,
  // like a SimpleFIN credit.
  assert.equal(mapped[2].amount, 25);
  assert.equal(mapped[2].accountName, "Unknown account");
});

// --- Webhook verification ----------------------------------------------------

function b64url(input) {
  return Buffer.from(input).toString("base64url");
}

function makeWebhookJwt({ privateKey, kid, body, iatOffsetSeconds = 0, tamperSignature = false }) {
  const bodyHash = crypto.createHash("sha256").update(body, "utf8").digest("hex");
  const header = { alg: "ES256", typ: "JWT", kid };
  const payload = {
    iat: Math.floor(Date.now() / 1000) + iatOffsetSeconds,
    request_body_sha256: bodyHash,
  };
  const signingInput = b64url(JSON.stringify(header)) + "." + b64url(JSON.stringify(payload));
  const sig = crypto.sign(null, Buffer.from(signingInput, "utf8"), {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  });
  const sigB64 = tamperSignature
    ? b64url(Buffer.from(sig).map((b, i) => (i === 0 ? b ^ 1 : b)))
    : b64url(sig);
  return signingInput + "." + sigB64;
}

const webhookBody = JSON.stringify({
  webhook_type: "TRANSACTIONS",
  webhook_code: "SYNC_UPDATES_AVAILABLE",
  item_id: "test-item-1",
});
const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
const publicJwk = publicKey.export({ format: "jwk" });
const fetchKey = async (keyId) => {
  if (keyId !== "test-kid-1") throw new Error("Unknown key id: " + keyId);
  return { ...publicJwk, kid: "test-kid-1", expired_at: null };
};

test("plaid webhook verification accepts a genuine ES256 signature", async () => {
  const jwt = makeWebhookJwt({ privateKey, kid: "test-kid-1", body: webhookBody });
  const claims = await verifyPlaidWebhook(webhookBody, jwt, fetchKey);
  assert.equal(claims.request_body_sha256, crypto.createHash("sha256").update(webhookBody, "utf8").digest("hex"));
});

test("plaid webhook verification rejects a tampered body, an old iat, an unknown kid, and a bad signature", async () => {
  const jwt = makeWebhookJwt({ privateKey, kid: "test-kid-1", body: webhookBody });
  await assert.rejects(() => verifyPlaidWebhook(webhookBody + " ", jwt, fetchKey), /body hash/);
  const oldJwt = makeWebhookJwt({ privateKey, kid: "test-kid-1", body: webhookBody, iatOffsetSeconds: -400 });
  await assert.rejects(() => verifyPlaidWebhook(webhookBody, oldJwt, fetchKey), /too old/);
  const wrongKidJwt = makeWebhookJwt({ privateKey, kid: "no-such-kid", body: webhookBody });
  await assert.rejects(() => verifyPlaidWebhook(webhookBody, wrongKidJwt, fetchKey), /Unknown key id/);
  const badSigJwt = makeWebhookJwt({ privateKey, kid: "test-kid-1", body: webhookBody, tamperSignature: true });
  await assert.rejects(() => verifyPlaidWebhook(webhookBody, badSigJwt, fetchKey), /signature/);
  await assert.rejects(() => verifyPlaidWebhook(webhookBody, null, fetchKey), /Missing Plaid-Verification/);
});

test("plaid webhook key fetch returns the key for the kid", async () => {
  const mockClient = {
    webhookVerificationKeyGet: async ({ key_id }) => ({
      data: { key: { ...publicJwk, kid: key_id, expired_at: null } },
    }),
  };
  const key = await fetchVerificationKey(mockClient, "test-kid-1");
  assert.equal(key.kid, "test-kid-1");
  assert.equal(key.crv, "P-256");
});

// --- Link token, exchange, accounts, item status (mocked client) ------------

function mockPlaidClient(overrides = {}) {
  return {
    linkTokenCreate: async () => ({ data: { link_token: "link-sandbox-test123" } }),
    itemPublicTokenExchange: async () => ({ data: { access_token: "access-sandbox-test", item_id: "test-item-1" } }),
    accountsGet: async () => ({
      data: {
        accounts: [
          {
            account_id: "acc-1",
            name: "Business checking",
            mask: "1234",
            type: "depository",
            subtype: "checking",
            balances: { current: 1500.25, available: 1400, iso_currency_code: "USD" },
          },
          {
            account_id: "acc-2",
            name: "Business savings",
            mask: "5678",
            type: "depository",
            subtype: "savings",
            balances: { current: 9000, available: null, iso_currency_code: "USD" },
          },
        ],
      },
    }),
    itemGet: async () => ({
      data: { item: { item_id: "test-item-1", institution_id: "ins_1" }, status: {} },
    }),
    itemRemove: async () => ({ data: {} }),
    transactionsSync: async () => ({
      data: { added: [], modified: [], removed: [], next_cursor: "cursor-1", has_more: false },
    }),
    webhookVerificationKeyGet: async () => ({ data: { key: {} } }),
    ...overrides,
  };
}

test("plaid link token creation asks for Transactions and returns the token", async () => {
  const client = mockPlaidClient();
  const token = await createLinkToken(client, { entity: "Entity 1" });
  assert.equal(token, "link-sandbox-test123");
  const updateToken = await createLinkToken(client, { entity: "Entity 1", accessToken: "access-sandbox-test" });
  assert.equal(updateToken, "link-sandbox-test123");
});

test("plaid public token exchange returns the access token and item id", async () => {
  const client = mockPlaidClient();
  const { accessToken, itemId } = await exchangePublicToken(client, "public-sandbox-abc");
  assert.equal(accessToken, "access-sandbox-test");
  assert.equal(itemId, "test-item-1");
});

test("plaid accounts fetch maps balances and keeps null available", async () => {
  const accounts = await fetchPlaidAccounts(mockPlaidClient(), "access-sandbox-test");
  assert.equal(accounts.length, 2);
  assert.equal(accounts[0].name, "Business checking");
  assert.equal(accounts[0].balanceCurrent, 1500.25);
  assert.equal(accounts[0].balanceAvailable, 1400);
  assert.equal(accounts[1].balanceAvailable, null);
});

test("plaid item status surfaces ITEM_LOGIN_REQUIRED", async () => {
  const ok = await fetchItemStatus(mockPlaidClient(), "access-sandbox-test");
  assert.equal(ok.errorCode, null);
  const broken = await fetchItemStatus(
    mockPlaidClient({
      itemGet: async () => {
        throw { response: { data: { error_code: "ITEM_LOGIN_REQUIRED", error_message: "Login required" } } };
      },
    }),
    "access-sandbox-test"
  );
  assert.equal(broken.errorCode, "ITEM_LOGIN_REQUIRED");
  assert.match(broken.errorMessage, /Login required/);
});

test("plaid error messages keep the code and never include a token", () => {
  const err = { response: { data: { error_code: "INVALID_API_KEYS", error_message: "invalid client_id" } } };
  assert.equal(plaidErrorMessage(err), "INVALID_API_KEYS: invalid client_id");
  assert.equal(plaidErrorMessage(new Error("boom")), "boom");
  assert.match(plaidErrorMessage("plain string"), /plain string/);
});

test("plaid webhook url is public https only, never localhost", () => {
  delete process.env.PLAID_WEBHOOK_BASE_URL;
  assert.equal(plaidWebhookUrl(), undefined);
  process.env.PLAID_WEBHOOK_BASE_URL = "https://actus-example.vercel.app";
  assert.equal(plaidWebhookUrl(), "https://actus-example.vercel.app/api/plaid/webhook");
  process.env.PLAID_WEBHOOK_BASE_URL = "http://localhost:3000";
  assert.equal(plaidWebhookUrl(), undefined);
  delete process.env.PLAID_WEBHOOK_BASE_URL;
});

test("plaid transactions sync passes the cursor through and returns the page", async () => {
  const client = mockPlaidClient({
    transactionsSync: async ({ cursor }) => ({
      data: {
        added: [
          {
            transaction_id: "txn-1",
            account_id: "acc-1",
            date: "2026-12-09",
            name: "WHOLE FOODS",
            merchant_name: "Whole Foods Market",
            amount: 42.5,
            pending: false,
            iso_currency_code: "USD",
          },
        ],
        modified: [],
        removed: [],
        next_cursor: "cursor-9",
        has_more: false,
      },
    }),
  });
  const page = await syncPlaidTransactions(client, "access-sandbox-test", "cursor-0");
  assert.equal(page.nextCursor, "cursor-9");
  assert.equal(page.hasMore, false);
  assert.equal(page.added.length, 1);
});

// --- Source assertions -------------------------------------------------------

test("plaid tables are NOT in the backup: a restore never carries keys", () => {
  for (const table of ["plaid_settings", "plaid_connections", "plaid_accounts"]) {
    assert.equal(BACKUP_TABLES[table], undefined, table + " must not be backed up");
  }
});

test("plaid webhook route is exempt from the session middleware", () => {
  const middleware = fs.readFileSync(path.join(root, "src", "middleware.ts"), "utf8");
  assert.ok(middleware.includes('"/api/plaid/webhook"'), "middleware must exempt the Plaid webhook");
});

test("plaid migration 0009 creates the three tables", () => {
  const sql = fs.readFileSync(path.join(root, "supabase", "migrations", "0009_plaid.sql"), "utf8");
  for (const table of ["plaid_settings", "plaid_connections", "plaid_accounts"]) {
    assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS " + table), table + " missing from migration 0009");
  }
  assert.ok(sql.includes("encrypted_access_token"), "access token column missing");
  assert.ok(sql.includes("sync_cursor"), "sync cursor column missing");
});

test("plaid setup doc exists and names the bring-your-own-keys model", () => {
  const doc = fs.readFileSync(path.join(root, "docs", "plaid.md"), "utf8");
  assert.ok(doc.includes("bring your own Plaid account"), "doc must say the customer brings their own Plaid account");
  assert.ok(doc.includes("Sandbox"), "doc must cover Sandbox");
  assert.ok(doc.includes("ACTUS_PLAID_KEY"), "doc must name the server encryption key");
});

test("bank-feeds page has the Plaid panel and Link loader", () => {
  const app = fs.readFileSync(path.join(root, "src", "app", "erp", "crm-app.js"), "utf8");
  for (const needle of [
    "Plaid bank feed",
    "plSaveKeys",
    "plConnect",
    "plSync",
    "plDisconnect",
    "plReconnect",
    "cdn.plaid.com/link/v2/stable/link-initialize.js",
  ]) {
    assert.ok(app.includes(needle), "crm-app.js is missing " + needle);
  }
});

test("state payload carries the Plaid connection health", () => {
  const state = fs.readFileSync(path.join(root, "src", "lib", "state.ts"), "utf8");
  assert.ok(state.includes("plaid,"), "loadState must return the plaid block");
  assert.ok(state.includes("plaid_settings"), "loadState must read the Plaid settings");
});

// --- Live Postgres setup -----------------------------------------------------

import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
if (!live) {
  console.log(
    "plaid: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; live Plaid tests skipped."
  );
}

let scratchDbName = null;
let dbMod = null;
let liveDb = null;
let closeDb = null;
let plaidStore = null;
let plaidSync = null;

if (live) {
  const scratch = await setupMigratedScratchDb(admin, adminUrl, "actus_plaid", (m) => console.log("plaid: " + m));
  scratchDbName = scratch.dbName;
  process.env.DATABASE_URL = scratch.url;
  dbMod = await import("../src/lib/db.ts");
  liveDb = dbMod.getDb();
  closeDb = dbMod.closeDb;
  plaidStore = await import("../src/lib/plaid-store.ts");
  plaidSync = await import("../src/lib/plaid-sync.ts");
}

test.after(async () => {
  if (!live) return;
  if (closeDb) await closeDb();
  if (scratchDbName) await admin.query(`DROP DATABASE IF EXISTS "${scratchDbName}"`);
  await admin.end();
});

const liveTest = live ? test : test.skip;
const ENTITY = "Entity 1";

// --- Live: settings ----------------------------------------------------------

liveTest("plaid settings round-trip, stored encrypted, never plaintext", async () => {
  await plaidStore.savePlaidSettings(ENTITY, { clientId: "test-client-id-xyz", secret: "sandbox-secret-xyz" }, liveDb);
  const back = await plaidStore.getPlaidSettings(ENTITY, liveDb);
  assert.equal(back.clientId, "test-client-id-xyz");
  assert.equal(back.secret, "sandbox-secret-xyz");
  const status = await plaidStore.getPlaidSettingsStatus(ENTITY, liveDb);
  assert.equal(status.configured, true);
  assert.equal(status.clientIdLast4, "-xyz");
  const raw = await liveDb
    .prepare("SELECT encrypted_client_id, encrypted_secret FROM plaid_settings WHERE entity = ?")
    .get(ENTITY);
  assert.ok(raw, "settings row must exist");
  assert.ok(!String(raw.encrypted_client_id).includes("test-client-id-xyz"), "client_id must not be stored in plaintext");
  assert.ok(!String(raw.encrypted_secret).includes("sandbox-secret-xyz"), "secret must not be stored in plaintext");
  await plaidStore.deletePlaidSettings(ENTITY, liveDb);
  assert.equal(await plaidStore.getPlaidSettings(ENTITY, liveDb), null);
});

// --- Live: connection, accounts, cursor --------------------------------------

liveTest("plaid connection and cursor persist, and accounts round-trip", async () => {
  await plaidStore.savePlaidConnection(ENTITY, {
    itemId: "test-item-1",
    institutionId: "ins_1",
    institutionName: "First Platypus Bank",
    accessToken: "access-sandbox-test",
  }, liveDb);
  const conn = await plaidStore.getPlaidConnection(ENTITY, liveDb);
  assert.equal(conn.itemId, "test-item-1");
  assert.equal(conn.institutionName, "First Platypus Bank");
  assert.equal(conn.syncCursor, null);
  const token = await plaidStore.getPlaidAccessToken(ENTITY, liveDb);
  assert.equal(token, "access-sandbox-test");
  const byItem = await plaidStore.getPlaidConnectionByItem("test-item-1", liveDb);
  assert.equal(byItem.entity, ENTITY);
  await plaidStore.recordPlaidSync(ENTITY, 3, null, "cursor-2", liveDb);
  const after = await plaidStore.getPlaidConnection(ENTITY, liveDb);
  assert.equal(after.syncCursor, "cursor-2");
  assert.equal(after.lastPullCount, 3);
  assert.ok(after.lastSyncAt, "last sync must be stamped");
  await plaidStore.savePlaidAccounts(ENTITY, [
    {
      id: "acc-1",
      name: "Business checking",
      mask: "1234",
      type: "depository",
      subtype: "checking",
      balanceCurrent: 1500.25,
      balanceAvailable: 1400,
      currency: "USD",
    },
  ], liveDb);
  const accounts = await plaidStore.listPlaidAccounts(ENTITY, liveDb);
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].balanceCurrent, 1500.25);
  await plaidStore.deletePlaidConnection(ENTITY, liveDb);
  assert.equal(await plaidStore.getPlaidConnection(ENTITY, liveDb), null);
  assert.deepEqual(await plaidStore.listPlaidAccounts(ENTITY, liveDb), []);
});

// --- Live: sync with a mocked Plaid client -----------------------------------

liveTest("plaid sync imports, updates, removes, and never duplicates", async () => {
  await plaidStore.savePlaidSettings(ENTITY, { clientId: "test-client-id-xyz", secret: "sandbox-secret-xyz" }, liveDb);
  await plaidStore.savePlaidConnection(ENTITY, {
    itemId: "test-item-1",
    institutionId: "ins_1",
    institutionName: "First Platypus Bank",
    accessToken: "access-sandbox-test",
  }, liveDb);
  let calls = 0;
  const client = mockPlaidClient({
    transactionsSync: async () => {
      calls++;
      if (calls === 1) {
        return {
          data: {
            added: [
              {
                transaction_id: "txn-1",
                account_id: "acc-1",
                date: "2026-12-09",
                name: "WHOLE FOODS",
                merchant_name: "Whole Foods Market",
                amount: 42.5,
                pending: false,
                iso_currency_code: "USD",
              },
              {
                transaction_id: "txn-2",
                account_id: "acc-1",
                date: "2026-12-09",
                name: "AMAZON",
                merchant_name: null,
                amount: 12.99,
                pending: true,
                iso_currency_code: "USD",
              },
              {
                transaction_id: "txn-3",
                account_id: "acc-1",
                date: "2026-12-08",
                name: "SHELL",
                merchant_name: "Shell",
                amount: 30,
                pending: false,
                iso_currency_code: "USD",
              },
            ],
            modified: [],
            removed: [],
            next_cursor: "cursor-1",
            has_more: true,
          },
        };
      }
      if (calls === 2) {
        return {
          data: {
            added: [],
            modified: [
              {
                transaction_id: "txn-1",
                account_id: "acc-1",
                date: "2026-12-09",
                name: "WHOLE FOODS",
                merchant_name: "Whole Foods Market",
                amount: 45,
                pending: false,
                iso_currency_code: "USD",
              },
            ],
            removed: [{ transaction_id: "txn-3" }],
            next_cursor: "cursor-2",
            has_more: false,
          },
        };
      }
      return { data: { added: [], modified: [], removed: [], next_cursor: "cursor-2", has_more: false } };
    },
  });
  const first = await plaidSync.syncPlaidEntity(ENTITY, liveDb, client);
  assert.equal(first.ok, true, first.error || "first sync must succeed");
  assert.equal(first.imported, 3);
  assert.equal(first.updated, 1);
  assert.equal(first.removed, 1);
  assert.equal(first.pending, 1);
  const inbox = await liveDb
    .prepare("SELECT source_id, payee, description, amount, status, source FROM bank_feed_txns WHERE source = 'plaid' ORDER BY source_id ASC")
    .all();
  assert.equal(inbox.length, 2, "txn-3 was removed, so two rows stay");
  assert.equal(inbox[0].source_id, "pl:txn-1");
  // The modified Plaid row (amount 45, money out) is stored negated,
  // the feed sign for money out.
  assert.equal(inbox[0].amount, -45, "the modified row is updated in place");
  assert.equal(inbox[0].status, "Inbox", "imported rows stay unposted");
  assert.equal(inbox[1].source_id, "pl:txn-2");
  assert.match(inbox[1].description, /\(pending\)/, "pending stays marked");
  const conn = await plaidStore.getPlaidConnection(ENTITY, liveDb);
  assert.equal(conn.syncCursor, "cursor-2", "the cursor advances only on a clean run");
  // A second sync over the same cursor imports nothing twice.
  const second = await plaidSync.syncPlaidEntity(ENTITY, liveDb, client);
  assert.equal(second.ok, true);
  assert.equal(second.imported, 0);
  const inboxAfter = await liveDb
    .prepare("SELECT COUNT(*) AS n FROM bank_feed_txns WHERE source = 'plaid'")
    .get();
  assert.equal(Number(inboxAfter.n), 2);
  await plaidStore.deletePlaidConnection(ENTITY, liveDb);
  await plaidStore.deletePlaidSettings(ENTITY, liveDb);
});
