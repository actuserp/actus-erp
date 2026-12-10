// Social publishing scheduler tests (Stream C, Dec 8, 2026; repaired
// for the async Postgres adapter, Dec 9, 2026).
//
// The old version assumed the synchronous SQLite API: it called
// getDb() and read rows synchronously, so every database read came
// back as a Promise and JSON.parse saw "undefined". It also asserted
// the retired in-process scheduler (startSocialScheduler) and a
// workspace file copy, and its junction-backed scratch directory
// failed cleanup on Windows with EPERM. All of that is gone.
//
// What this file tests now, against the async Postgres adapter:
//   - the scheduler's pure due logic, character limits, retry rules,
//     and platform parsing (no database);
//   - the old-layout schema migration and the scheduler tick against
//     a database (live scratch Postgres when one is reachable, else
//     an in-memory mock adapter documented below);
//   - the cron model that replaced the in-process timer: no
//     setInterval anywhere, a CRON_SECRET-guarded tick route that
//     answers GET (what Vercel Cron sends) and POST, and a vercel.json
//     cron entry for /api/social/tick;
//   - the tick route itself, live only: a wrong or missing secret
//     runs nothing, the correct secret runs the tick;
//   - the ACTUS_SOCIAL_KEY preflight: GET /api/social/key-status
//     reports { configured, ephemeral } and mints a fresh key, and
//     the LinkedIn/Facebook connect routes refuse a new connection
//     while the key is ephemeral.
//
// Database: live scratch Postgres when one is reachable (same
// selection as tests/test-db.mjs: ACTUS_TEST_DATABASE_URL,
// DATABASE_URL, then localhost:54322 and localhost:5432), with
// migrations applied and only the marketing:social-media database
// seeded minimally. Otherwise the mock adapter below stands in: it
// implements the ActusDb interface for the three tables the
// scheduler touches (seed_dbs, seed_rows, social_connections), so
// the tick and migration tests still exercise the real scheduler
// code. The route tests need a real database (the routes call
// getDb() themselves), so they are skipped in mock mode and the skip
// is reported. No test hits a real network: publishing is faked with
// an injected publish function, and the route test only uses
// over-limit and non-v1 rows, which never reach the network.
//
// Env overrides (for testing the test itself, not for normal runs):
//   ACTUS_TEST_DATABASE_URL - admin Postgres URL for the scratch DB.
//   ACTUS_SOCIAL_TEST_KEEP_DB=1 - keep the scratch database after
//     the run and print its name, instead of dropping it.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

// The social crypto module treats an unset NODE_ENV as development
// (ephemeral key). Pin it so the key-status tests are deterministic
// no matter how the runner was launched.
if (!process.env.NODE_ENV) process.env.NODE_ENV = "test";

const scheduler = await import("../src/lib/social-scheduler.ts");
const schema = await import("../src/lib/social-schema.ts");
const {
  isSocialPostDue,
  validateSocialText,
  isTransientSocialError,
  parseSocialPlatforms,
  checkDueSocialPosts,
  LINKEDIN_MAX_CHARS,
  FACEBOOK_MAX_CHARS,
} = scheduler;
const { ensureSocialSchema, SOCIAL_COLUMNS } = schema;

const TODAY = "2026-12-08";
const DB_KEY = "marketing:social-media";

// --- Database: live scratch Postgres, else the mock adapter -----------

// In-memory mock of the ActusDb interface, for the tables the social
// scheduler and schema migration touch: seed_dbs, seed_rows, and
// social_connections. It matches statements by their normalized
// prefix and applies the parameters positionally, which is enough
// for the fixed set of statements the scheduler issues.
function createMockDb() {
  const seedDbs = new Map();
  const seedRows = new Map();
  const connections = new Map();
  const norm = (sql) => sql.replace(/\s+/g, " ").trim().toUpperCase();
  const rowsFor = (dbKey) => {
    if (!seedRows.has(dbKey)) seedRows.set(dbKey, new Map());
    return seedRows.get(dbKey);
  };
  return {
    prepare(sql) {
      const n = norm(sql);
      return {
        get: async (...params) => {
          if (n.startsWith("SELECT COLS FROM SEED_DBS WHERE KEY = ?")) {
            const row = seedDbs.get(params[0]);
            return row ? { cols: row.cols } : undefined;
          }
          if (n.startsWith("SELECT ID, CELLS FROM SEED_ROWS WHERE DB_KEY = ? AND ID = ?")) {
            const row = rowsFor(params[0]).get(params[1]);
            return row ? { id: row.id, cells: row.cells } : undefined;
          }
          if (n.startsWith("SELECT CELLS FROM SEED_ROWS WHERE DB_KEY = ? AND ID = ?")) {
            const row = rowsFor(params[0]).get(params[1]);
            return row ? { cells: row.cells } : undefined;
          }
          if (n.startsWith("SELECT TABLE_NAME AS NAME FROM INFORMATION_SCHEMA.TABLES")) {
            return { name: "social_connections" };
          }
          if (n.startsWith("SELECT COUNT(*) AS C FROM SOCIAL_CONNECTIONS")) {
            return { c: connections.size };
          }
          return undefined;
        },
        all: async (...params) => {
          if (n.startsWith("SELECT ID, CELLS FROM SEED_ROWS WHERE DB_KEY = ?")) {
            return [...rowsFor(params[0]).values()]
              .sort((a, b) => a.position - b.position)
              .map((r) => ({ id: r.id, cells: r.cells }));
          }
          return [];
        },
        run: async (...params) => {
          if (n.startsWith("UPDATE SEED_DBS SET COLS = ? WHERE KEY = ?")) {
            const row = seedDbs.get(params[1]);
            if (row) row.cols = params[0];
            return { changes: row ? 1 : 0 };
          }
          if (n.startsWith("INSERT INTO SEED_DBS")) {
            seedDbs.set(params[0], { key: params[0], module: params[1], sub_key: params[2], cols: params[3] });
            return { changes: 1 };
          }
          if (n.startsWith("DELETE FROM SEED_ROWS WHERE DB_KEY = ?")) {
            const m = rowsFor(params[0]);
            const count = m.size;
            m.clear();
            return { changes: count };
          }
          if (n.startsWith("INSERT INTO SEED_ROWS")) {
            rowsFor(params[0]).set(params[1], { id: params[1], cells: params[2], position: params[3] });
            return { changes: 1 };
          }
          if (n.startsWith("UPDATE SEED_ROWS SET CELLS = ? WHERE DB_KEY = ? AND ID = ?")) {
            const row = rowsFor(params[1]).get(params[2]);
            if (row) row.cells = params[0];
            return { changes: row ? 1 : 0 };
          }
          if (n.startsWith("UPDATE VIEWS SET")) {
            return { changes: 0 };
          }
          if (n.startsWith("INSERT OR IGNORE INTO SOCIAL_CONNECTIONS")) {
            if (!connections.has(params[0])) {
              connections.set(params[0], { id: params[0], network: params[1] });
            }
            return { changes: 1 };
          }
          if (n.startsWith("DELETE FROM SOCIAL_CONNECTIONS")) {
            const count = connections.size;
            connections.clear();
            return { changes: count };
          }
          return { changes: 0 };
        },
      };
    },
    exec: async () => {},
    query: async () => ({ rows: [], rowCount: 0 }),
  };
}

const { applyMigrations, createScratchDb, findLivePostgres, scratchDbUrl } = await import("./test-db.mjs");

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
const dbName = live ? await createScratchDb(admin, "actus_social_test") : null;

let db;
let closeDb = null;
if (live) {
  const scratchUrl = scratchDbUrl(adminUrl, dbName);
  process.env.DATABASE_URL = scratchUrl;
  await applyMigrations(scratchUrl, (msg) => console.log("social-publishing: " + msg));
  const dbMod = await import("../src/lib/db.ts");
  db = dbMod.getDb();
  closeDb = dbMod.closeDb;
} else {
  console.log(
    "social-publishing: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; database tests run against the in-memory mock adapter " +
      "and the tick-route tests are skipped."
  );
  db = createMockDb();
}

test.after(async () => {
  if (!live) return;
  if (closeDb) await closeDb();
  if (process.env.ACTUS_SOCIAL_TEST_KEEP_DB) {
    console.log(`Scratch database kept: ${dbName} on ${adminUrl}`);
  } else {
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  }
  await admin.end();
});

// Minimal seed: just the Social media database row, with the current
// columns. Each test inserts the rows it needs.
async function seedSocialDb() {
  await db.prepare("INSERT INTO seed_dbs (key, module, sub_key, cols) VALUES (?, ?, ?, ?)").run(
    DB_KEY,
    "marketing",
    "social-media",
    JSON.stringify(SOCIAL_COLUMNS)
  );
}
await seedSocialDb();

// A fake connected LinkedIn account in Stream B's social_connections
// table, so the tick does not skip for "no accounts connected".
async function connectFakeLinkedIn() {
  await db.prepare(
    "INSERT OR IGNORE INTO social_connections (id, network, label, author_type, author_urn, page_id, encrypted_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).run(
    "sc-linkedin-test",
    "linkedin",
    "Test person",
    "person",
    "urn:li:person:test",
    null,
    "test-encrypted-token",
    null,
    "2026-12-08T00:00:00.000Z"
  );
}

async function socialCols() {
  const row = await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(DB_KEY);
  return JSON.parse(row.cols);
}

async function cellsFor(id, values) {
  const cells = [id];
  for (const [label] of await socialCols()) cells.push(values[label] ?? "");
  return JSON.stringify(cells);
}

async function readRow(id) {
  const row = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get(DB_KEY, id);
  assert.ok(row, `expected a seed row with id ${id}`);
  const cells = JSON.parse(row.cells);
  const cols = await socialCols();
  const out = {};
  for (let i = 0; i < cols.length; i++) out[cols[i][0]] = cells[i + 1] ?? "";
  return out;
}

async function insertRow(id, values, position) {
  await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
    DB_KEY,
    id,
    await cellsFor(id, values),
    position
  );
}

async function clearSocialRows() {
  await db.prepare("DELETE FROM seed_rows WHERE db_key = ?").run(DB_KEY);
}

// --- Pure due logic -------------------------------------------------------

test("isSocialPostDue: due today, past, and not due", () => {
  assert.equal(isSocialPostDue({ status: "Scheduled", scheduled: TODAY }, TODAY), true);
  assert.equal(isSocialPostDue({ status: "Scheduled", scheduled: "2026-12-01" }, TODAY), true);
  assert.equal(isSocialPostDue({ status: "Scheduled", scheduled: "2026-12-09" }, TODAY), false);
  assert.equal(isSocialPostDue({ status: "Draft", scheduled: TODAY }, TODAY), false);
  assert.equal(isSocialPostDue({ status: "Published", scheduled: "2026-12-01" }, TODAY), false);
  assert.equal(isSocialPostDue({ status: "Failed", scheduled: TODAY }, TODAY), false);
  assert.equal(isSocialPostDue({ status: "Scheduled", scheduled: "" }, TODAY), false);
  assert.equal(isSocialPostDue({ status: " scheduled ", scheduled: TODAY }, TODAY), false);
});

// --- Character limits -----------------------------------------------------

test("LinkedIn limit is 3,000 characters", () => {
  assert.equal(LINKEDIN_MAX_CHARS, 3000);
  assert.deepEqual(validateSocialText("linkedin", "x".repeat(3000)), { ok: true });
  const over = validateSocialText("linkedin", "x".repeat(3001));
  assert.equal(over.ok, false);
  assert.match(over.error, /3,000/);
});

test("Facebook limit is 63,206 characters", () => {
  assert.equal(FACEBOOK_MAX_CHARS, 63206);
  assert.deepEqual(validateSocialText("facebook", "x".repeat(63206)), { ok: true });
  const over = validateSocialText("facebook", "x".repeat(63207));
  assert.equal(over.ok, false);
  assert.match(over.error, /63,206/);
});

// --- Transient error detection --------------------------------------------

test("isTransientSocialError: retries network, server, and rate limit failures only", () => {
  for (const message of ["fetch failed", "429 Too Many Requests", "503 Service Unavailable", "500 error", "rate limit exceeded", "ECONNRESET", "ETIMEDOUT"]) {
    assert.equal(isTransientSocialError(message), true, message);
  }
  for (const message of ["Invalid token", "400 Bad Request", "401 Unauthorized", "Post rejected by LinkedIn", ""]) {
    assert.equal(isTransientSocialError(message), false, message);
  }
});

// --- Platform parsing -----------------------------------------------------

test("parseSocialPlatforms: Instagram-only rows are not v1 posts", () => {
  assert.deepEqual(parseSocialPlatforms("Instagram", "title", "title"), []);
  assert.deepEqual(parseSocialPlatforms("LinkedIn, Facebook", "a", "b"), ["linkedin", "facebook"]);
  assert.deepEqual(parseSocialPlatforms("Facebook", "a", "b"), ["facebook"]);
  assert.deepEqual(parseSocialPlatforms("", "LinkedIn text", ""), ["linkedin"]);
  assert.deepEqual(parseSocialPlatforms("", "", ""), ["linkedin", "facebook"]);
});

// --- Schema migration (Stream A) ------------------------------------------

test("ensureSocialSchema migrates an old 5-column install without scrambling rows", async () => {
  const oldCols = [["Post"], ["Platform", "chip"], ["Scheduled", "date"], ["Status", "chip"], ["Entity"]];
  await db.prepare("DELETE FROM seed_rows WHERE db_key = ?").run(DB_KEY);
  await db.prepare("UPDATE seed_dbs SET cols = ? WHERE key = ?").run(JSON.stringify(oldCols), DB_KEY);
  await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
    DB_KEY,
    "t-old",
    JSON.stringify(["t-old", "Old title", "LinkedIn", "2026-12-01", "Scheduled", "Entity 1"]),
    0
  );

  await ensureSocialSchema(db);

  const labels = (await socialCols()).map((c) => c[0]);
  assert.deepEqual(labels, SOCIAL_COLUMNS.map((c) => c[0]));
  const migrated = await readRow("t-old");
  assert.equal(migrated.Post, "Old title");
  assert.equal(migrated.Platform, "LinkedIn");
  assert.equal(migrated.Scheduled, "2026-12-01");
  assert.equal(migrated.Status, "Scheduled");
  assert.equal(migrated.Entity, "Entity 1");
  assert.equal(migrated["LinkedIn text"], "");
  assert.equal(migrated["Facebook text"], "");
  assert.equal(migrated["Published link"], "");
  assert.equal(migrated.Error, "");

  // Second run is a no-op.
  await ensureSocialSchema(db);
  assert.deepEqual((await socialCols()).map((c) => c[0]), SOCIAL_COLUMNS.map((c) => c[0]));
  assert.equal((await readRow("t-old")).Post, "Old title");
  await db.prepare("DELETE FROM seed_rows WHERE db_key = ?").run(DB_KEY);
});

// --- Scheduler tick against the database ----------------------------------

const calls = [];
const behaviors = new Map();

async function fakePublish(input) {
  // Read the row mid-publish: the scheduler must have set it to
  // Publishing before calling publish, so a crash can never double post.
  const row = await readRow(input.rowId);
  calls.push({ rowId: input.rowId, statusSeen: row.Status, platforms: input.platforms });
  const behavior = behaviors.get(input.rowId);
  if (typeof behavior === "function") return behavior(input);
  return {
    ok: true,
    links: {
      linkedin: `https://www.linkedin.com/posts/${input.rowId}`,
      facebook: `https://www.facebook.com/posts/${input.rowId}`,
    },
  };
}

test("scheduler tick: publishes due posts, leaves the rest alone", async () => {
  await connectFakeLinkedIn();
  await clearSocialRows();
  await insertRow("t-due", { Post: "Launch post", "LinkedIn text": "Hello LinkedIn", "Facebook text": "Hello Facebook", Platform: "LinkedIn, Facebook", Scheduled: TODAY, Status: "Scheduled", Entity: "Entity 1" }, 0);
  await insertRow("t-future", { Post: "Next week", Platform: "LinkedIn", Scheduled: "2026-12-09", Status: "Scheduled", Entity: "Entity 1" }, 1);
  await insertRow("t-draft", { Post: "Draft post", Platform: "LinkedIn", Scheduled: TODAY, Status: "Draft", Entity: "Entity 1" }, 2);
  await insertRow("t-published", { Post: "Already out", Platform: "Facebook", Scheduled: "2026-12-01", Status: "Published", Entity: "Entity 1" }, 3);
  await insertRow("t-instagram", { Post: "Reel", Platform: "Instagram", Scheduled: TODAY, Status: "Scheduled", Entity: "Entity 1" }, 4);

  let retryAttempts = 0;
  behaviors.set("t-retry", () => {
    retryAttempts += 1;
    if (retryAttempts < 3) return { ok: false, error: "fetch failed" };
    return { ok: true, links: { linkedin: "https://www.linkedin.com/posts/t-retry" } };
  });
  behaviors.set("t-permanent", () => ({ ok: false, error: "Invalid token" }));
  await insertRow("t-retry", { Post: "Flaky post", "LinkedIn text": "Retry me", Platform: "LinkedIn", Scheduled: TODAY, Status: "Scheduled", Entity: "Entity 1" }, 5);
  await insertRow("t-permanent", { Post: "Bad token post", "LinkedIn text": "Nope", Platform: "LinkedIn", Scheduled: TODAY, Status: "Scheduled", Entity: "Entity 1" }, 6);
  await insertRow("t-long", { Post: "Too long", "LinkedIn text": "x".repeat(3001), Platform: "LinkedIn", Scheduled: TODAY, Status: "Scheduled", Entity: "Entity 1" }, 7);

  const summary = await checkDueSocialPosts({ today: TODAY, publishFn: fakePublish, backoffMs: [0, 0], db });

  assert.equal(summary.skippedNoAccounts, false);
  assert.equal(summary.due, 4, "due counts t-due, t-retry, t-permanent, t-long only");
  assert.equal(summary.published, 2);
  assert.equal(summary.failed, 2);

  const due = await readRow("t-due");
  assert.equal(due.Status, "Published");
  assert.match(due["Published link"], /linkedin\.com\/posts\/t-due/);

  const retry = await readRow("t-retry");
  assert.equal(retry.Status, "Published");
  assert.equal(calls.filter((c) => c.rowId === "t-retry").length, 3, "transient failure retries up to 3 attempts");

  const permanent = await readRow("t-permanent");
  assert.equal(permanent.Status, "Failed");
  assert.match(permanent.Error, /Invalid token/);
  assert.equal(calls.filter((c) => c.rowId === "t-permanent").length, 1, "permanent failure does not retry");

  const long = await readRow("t-long");
  assert.equal(long.Status, "Failed");
  assert.match(long.Error, /3,000/);
  assert.equal(calls.filter((c) => c.rowId === "t-long").length, 0, "over-limit post never reaches publish");

  assert.equal((await readRow("t-future")).Status, "Scheduled");
  assert.equal((await readRow("t-draft")).Status, "Draft");
  assert.equal((await readRow("t-published")).Status, "Published");
  assert.equal((await readRow("t-instagram")).Status, "Scheduled");
  assert.equal(calls.filter((c) => c.rowId === "t-instagram").length, 0, "Instagram-only rows are not published");

  const dueCall = calls.find((c) => c.rowId === "t-due");
  assert.ok(dueCall, "expected a publish call for t-due");
  assert.equal(dueCall.statusSeen, "Publishing", "row must be Publishing before publish is called");
});

test("scheduler tick surfaces a connection error as Failed without retrying", async () => {
  behaviors.set("t-noconn", () => ({ ok: false, error: "Connect a LinkedIn account first" }));
  await insertRow("t-noconn", { Post: "No account", "LinkedIn text": "Hello", Platform: "LinkedIn", Scheduled: TODAY, Status: "Scheduled", Entity: "Entity 1" }, 8);
  const summary = await checkDueSocialPosts({ today: TODAY, publishFn: fakePublish, backoffMs: [0, 0], db });
  assert.equal(summary.published, 0);
  assert.equal((await readRow("t-noconn")).Status, "Failed");
  assert.match((await readRow("t-noconn")).Error, /Connect a LinkedIn account first/);
  assert.equal(calls.filter((c) => c.rowId === "t-noconn").length, 1);
});

test("scheduler tick with no accounts connected skips quietly", async () => {
  await db.prepare("DELETE FROM social_connections").run();
  try {
    await insertRow("t-noacct", { Post: "Nobody home", "LinkedIn text": "Hello", Platform: "LinkedIn", Scheduled: TODAY, Status: "Scheduled", Entity: "Entity 1" }, 9);
    const callsBefore = calls.length;
    const summary = await checkDueSocialPosts({ today: TODAY, publishFn: fakePublish, backoffMs: [0, 0], db });
    assert.equal(summary.skippedNoAccounts, true);
    assert.equal(summary.published, 0);
    assert.equal(summary.failed, 0);
    assert.equal(calls.length, callsBefore, "no publish call when no accounts are connected");
    assert.equal((await readRow("t-noacct")).Status, "Scheduled");
  } finally {
    await connectFakeLinkedIn();
  }
});

// --- Encryption round-trip (Stream B) -------------------------------------

test("encryption round-trip (Stream B social-crypto)", async () => {
  const { encryptToken, decryptToken } = await import("../src/lib/social-crypto.ts");
  const secret = "test-token-value-123";
  const encrypted = encryptToken(secret);
  assert.notEqual(encrypted, secret, "encrypted value must differ from the plain value");
  assert.equal(decryptToken(encrypted), secret);
});

// --- Scheduler model: cron, not an in-process timer -----------------------
// The retired in-process scheduler (startSocialScheduler, setInterval
// in the server process) is gone: the tick is driven by Vercel Cron
// calling GET /api/social/tick with the CRON_SECRET header, on the
// schedule in vercel.json. These checks assert that wiring.

test("scheduler is cron-driven: no in-process timer, tick route is CRON_SECRET guarded", () => {
  const schedulerSrc = fs.readFileSync(path.join(root, "src", "lib", "social-scheduler.ts"), "utf8");
  assert.doesNotMatch(schedulerSrc, /startSocialScheduler/, "the retired in-process starter must be gone");
  assert.doesNotMatch(schedulerSrc, /setInterval\s*\(/, "no in-process timer: the tick runs on Vercel Cron");
  assert.doesNotMatch(schedulerSrc, /SOCIAL_SCHEDULER_INTERVAL_MS/, "no scheduler interval constant");

  const tick = fs.readFileSync(path.join(root, "src", "app", "api", "social", "tick", "route.ts"), "utf8");
  assert.match(tick, /export async function GET/, "Vercel Cron triggers GET, so the tick route must answer GET");
  assert.match(tick, /export async function POST/, "POST stays for a manual run");
  assert.match(tick, /x-cron-secret/, "the tick route must check the x-cron-secret header");
  assert.match(tick, /CRON_SECRET/, "the tick route must be guarded by CRON_SECRET");

  const vercel = JSON.parse(fs.readFileSync(path.join(root, "vercel.json"), "utf8"));
  assert.ok(Array.isArray(vercel.crons), "vercel.json must carry a crons list");
  const entry = vercel.crons.find((c) => c.path === "/api/social/tick");
  assert.ok(entry, "vercel.json must carry a cron entry for /api/social/tick");
  assert.equal(typeof entry.schedule, "string", "the cron entry needs a schedule");
});

// --- Tick route: authorization and invocation (live Postgres only) --------
// The routes call getDb() themselves, so they cannot run against the
// mock adapter; these tests are skipped in mock mode. The due rows
// used here never reach the network: the Instagram-only row is not a
// v1 post, and the over-limit rows fail the length check before any
// publish call.

const tickRouteTest = live ? test : test.skip;

tickRouteTest("tick route: wrong or missing secret runs nothing, correct secret runs the tick", async () => {
  const { GET, POST } = await import("../src/app/api/social/tick/route.ts");
  process.env.CRON_SECRET = "test-cron-secret";
  await clearSocialRows();
  await connectFakeLinkedIn();
  await insertRow("t-unauth", { Post: "Not for v1", Platform: "Instagram", Scheduled: TODAY, Status: "Scheduled", Entity: "Entity 1" }, 0);

  const noHeader = await GET(new Request("http://localhost/api/social/tick"));
  assert.equal(noHeader.status, 401);
  const wrong = await GET(
    new Request("http://localhost/api/social/tick", { headers: { "x-cron-secret": "wrong-secret" } })
  );
  assert.equal(wrong.status, 401);
  assert.equal(
    (await readRow("t-unauth")).Status,
    "Scheduled",
    "an unauthorized tick must not touch due posts"
  );

  // The correct secret runs the tick: the over-limit row is attempted
  // and fails without any network call.
  await insertRow("t-long-route", { Post: "Too long", "LinkedIn text": "x".repeat(3001), Platform: "LinkedIn", Scheduled: TODAY, Status: "Scheduled", Entity: "Entity 1" }, 1);
  const ok = await GET(
    new Request("http://localhost/api/social/tick", { headers: { "x-cron-secret": "test-cron-secret" } })
  );
  assert.equal(ok.status, 200);
  const summary = await ok.json();
  assert.equal(summary.ok, true);
  assert.equal(summary.failed, 1);
  assert.equal((await readRow("t-long-route")).Status, "Failed");
  assert.match((await readRow("t-long-route")).Error, /3,000/);

  // POST with the same header works too: the manual run-now path.
  await insertRow("t-long-post", { Post: "Too long again", "LinkedIn text": "x".repeat(3001), Platform: "LinkedIn", Scheduled: TODAY, Status: "Scheduled", Entity: "Entity 1" }, 2);
  const posted = await POST(
    new Request("http://localhost/api/social/tick", {
      method: "POST",
      headers: { "x-cron-secret": "test-cron-secret" },
    })
  );
  assert.equal(posted.status, 200);
  assert.equal((await readRow("t-long-post")).Status, "Failed");
});

tickRouteTest("tick route: Authorization Bearer CRON_SECRET runs the tick (Vercel Cron)", async () => {
  // Vercel Cron sends the secret as Authorization: Bearer <CRON_SECRET>,
  // not as x-cron-secret. Before Dec 10, 2026 the route only accepted
  // x-cron-secret, so the shipped Vercel cron could never run a tick.
  const { GET } = await import("../src/app/api/social/tick/route.ts");
  await clearSocialRows();
  await connectFakeLinkedIn();

  const wrongBearer = await GET(
    new Request("http://localhost/api/social/tick", { headers: { Authorization: "Bearer wrong-secret" } })
  );
  assert.equal(wrongBearer.status, 401);

  await insertRow("t-long-bearer", { Post: "Too long", "LinkedIn text": "x".repeat(3001), Platform: "LinkedIn", Scheduled: TODAY, Status: "Scheduled", Entity: "Entity 1" }, 0);
  const ok = await GET(
    new Request("http://localhost/api/social/tick", { headers: { Authorization: "Bearer test-cron-secret" } })
  );
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).ok, true);
  assert.equal((await readRow("t-long-bearer")).Status, "Failed");
});

// --- Social key preflight (item 14) ---------------------------------------

function saveSocialKeyEnv() {
  return {
    key: process.env.ACTUS_SOCIAL_KEY,
    linkedinId: process.env.LINKEDIN_CLIENT_ID,
    linkedinSecret: process.env.LINKEDIN_CLIENT_SECRET,
    facebookId: process.env.FACEBOOK_APP_ID,
    facebookSecret: process.env.FACEBOOK_APP_SECRET,
  };
}

function restoreSocialKeyEnv(saved) {
  for (const [env, value] of [
    ["ACTUS_SOCIAL_KEY", saved.key],
    ["LINKEDIN_CLIENT_ID", saved.linkedinId],
    ["LINKEDIN_CLIENT_SECRET", saved.linkedinSecret],
    ["FACEBOOK_APP_ID", saved.facebookId],
    ["FACEBOOK_APP_SECRET", saved.facebookSecret],
  ]) {
    if (value === undefined) delete process.env[env];
    else process.env[env] = value;
  }
}

test("key-status endpoint reports ephemeral state and mints a fresh key", async () => {
  const { GET } = await import("../src/app/api/social/key-status/route.ts");
  const saved = saveSocialKeyEnv();
  try {
    delete process.env.ACTUS_SOCIAL_KEY;
    const res = await GET(new Request("http://localhost/api/social/key-status"));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.configured, false);
    assert.equal(body.ephemeral, true);
    assert.equal(typeof body.generatedKey, "string");
    assert.equal(Buffer.from(body.generatedKey, "base64").length, 32, "generated key must be 32 bytes");
    assert.match(body.hint, /ACTUS_SOCIAL_KEY/);
    const second = await (await GET(new Request("http://localhost/api/social/key-status"))).json();
    assert.notEqual(second.generatedKey, body.generatedKey, "each call mints a fresh key");
  } finally {
    restoreSocialKeyEnv(saved);
  }
});

test("key-status endpoint reports configured state with no key to copy", async () => {
  const { GET } = await import("../src/app/api/social/key-status/route.ts");
  const saved = saveSocialKeyEnv();
  try {
    process.env.ACTUS_SOCIAL_KEY = crypto.randomBytes(32).toString("base64");
    const body = await (await GET(new Request("http://localhost/api/social/key-status"))).json();
    assert.equal(body.configured, true);
    assert.equal(body.ephemeral, false);
    assert.equal(body.generatedKey, null);
  } finally {
    restoreSocialKeyEnv(saved);
  }
});

test("social config reports the key status alongside the network flags", async () => {
  const { GET } = await import("../src/app/api/social/config/route.ts");
  const saved = saveSocialKeyEnv();
  try {
    delete process.env.ACTUS_SOCIAL_KEY;
    const ephemeral = await (await GET(new Request("http://localhost/api/social/config"))).json();
    assert.equal(ephemeral.socialKeyConfigured, false);
    assert.equal(ephemeral.socialKeyEphemeral, true);
    process.env.ACTUS_SOCIAL_KEY = crypto.randomBytes(32).toString("base64");
    const configured = await (await GET(new Request("http://localhost/api/social/config"))).json();
    assert.equal(configured.socialKeyConfigured, true);
    assert.equal(configured.socialKeyEphemeral, false);
  } finally {
    restoreSocialKeyEnv(saved);
  }
});

test("LinkedIn connect refuses while the social key is ephemeral", async () => {
  const { GET } = await import("../src/app/api/social/auth/linkedin/route.ts");
  const saved = saveSocialKeyEnv();
  try {
    delete process.env.ACTUS_SOCIAL_KEY;
    process.env.LINKEDIN_CLIENT_ID = "test-client-id";
    process.env.LINKEDIN_CLIENT_SECRET = "test-client-secret";
    const res = await GET(new Request("http://localhost/api/social/auth/linkedin?author=personal"));
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /persistent social key/i);
    assert.match(html, /ACTUS_SOCIAL_KEY/);
    assert.match(html, /\/api\/social\/key-status/);
    assert.doesNotMatch(html, /linkedin\.com\/oauth/i, "must not redirect to LinkedIn while refused");
  } finally {
    restoreSocialKeyEnv(saved);
  }
});

test("LinkedIn connect proceeds to LinkedIn once a persistent key is set", async () => {
  const { GET } = await import("../src/app/api/social/auth/linkedin/route.ts");
  const saved = saveSocialKeyEnv();
  try {
    process.env.ACTUS_SOCIAL_KEY = crypto.randomBytes(32).toString("base64");
    process.env.LINKEDIN_CLIENT_ID = "test-client-id";
    process.env.LINKEDIN_CLIENT_SECRET = "test-client-secret";
    const res = await GET(new Request("http://localhost/api/social/auth/linkedin?author=personal"));
    assert.equal(res.status, 302);
    assert.match(
      res.headers.get("Location") ?? "",
      /^https:\/\/www\.linkedin\.com\/oauth\/v2\/authorization/
    );
  } finally {
    restoreSocialKeyEnv(saved);
  }
});

test("Facebook connect refuses while the social key is ephemeral", async () => {
  const { GET } = await import("../src/app/api/social/auth/facebook/route.ts");
  const saved = saveSocialKeyEnv();
  try {
    delete process.env.ACTUS_SOCIAL_KEY;
    process.env.FACEBOOK_APP_ID = "test-app-id";
    process.env.FACEBOOK_APP_SECRET = "test-app-secret";
    const res = await GET(new Request("http://localhost/api/social/auth/facebook"));
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /persistent social key/i);
    assert.match(html, /ACTUS_SOCIAL_KEY/);
    assert.match(html, /\/api\/social\/key-status/);
    assert.doesNotMatch(html, /facebook\.com\/.*dialog\/oauth/i, "must not redirect to Facebook while refused");
  } finally {
    restoreSocialKeyEnv(saved);
  }
});

test("Facebook connect proceeds to Facebook once a persistent key is set", async () => {
  const { GET } = await import("../src/app/api/social/auth/facebook/route.ts");
  const saved = saveSocialKeyEnv();
  try {
    process.env.ACTUS_SOCIAL_KEY = crypto.randomBytes(32).toString("base64");
    process.env.FACEBOOK_APP_ID = "test-app-id";
    process.env.FACEBOOK_APP_SECRET = "test-app-secret";
    const res = await GET(new Request("http://localhost/api/social/auth/facebook"));
    assert.equal(res.status, 302);
    assert.match(res.headers.get("Location") ?? "", /^https:\/\/www\.facebook\.com\/v21\.0\/dialog\/oauth/);
  } finally {
    restoreSocialKeyEnv(saved);
  }
});

test("LinkedIn callback refuses while the social key is ephemeral, before exchanging the code", async () => {
  const { GET } = await import("../src/app/api/social/auth/linkedin/callback/route.ts");
  const { newState } = await import("../src/app/api/social/_shared.ts");
  const saved = saveSocialKeyEnv();
  try {
    delete process.env.ACTUS_SOCIAL_KEY;
    const { state, cookie } = newState("personal");
    const res = await GET(
      new Request(`http://localhost/api/social/auth/linkedin/callback?code=fake-code&state=${state}`, {
        headers: { cookie },
      })
    );
    const html = await res.text();
    assert.match(html, /persistent social key/i);
    assert.match(html, /\/api\/social\/key-status/);
  } finally {
    restoreSocialKeyEnv(saved);
  }
});

test("Facebook callback refuses while the social key is ephemeral, before exchanging the code", async () => {
  const { GET } = await import("../src/app/api/social/auth/facebook/callback/route.ts");
  const { newState } = await import("../src/app/api/social/_shared.ts");
  const saved = saveSocialKeyEnv();
  try {
    delete process.env.ACTUS_SOCIAL_KEY;
    const { state, cookie } = newState("facebook");
    const res = await GET(
      new Request(`http://localhost/api/social/auth/facebook/callback?code=fake-code&state=${state}`, {
        headers: { cookie },
      })
    );
    const html = await res.text();
    assert.match(html, /persistent social key/i);
    assert.match(html, /\/api\/social\/key-status/);
  } finally {
    restoreSocialKeyEnv(saved);
  }
});

// --- Setup guide -----------------------------------------------------------

test("setup guide covers both reviews, the exact redirect URIs, the Jan 1, 2027 timing, and the cron model", () => {
  const guidePath = path.join(root, "docs", "social-publishing-setup.md");
  const guide = fs.readFileSync(guidePath, "utf8");
  assert.match(guide, /January 1, 2027/, "reviews apply when the challenge starts, not now");
  assert.match(guide, /Do not apply now/i, "guide must say not to apply now");
  assert.match(guide, /Community Management API/, "LinkedIn company page review");
  assert.match(guide, /pages_manage_posts/, "Facebook permission");
  assert.match(guide, /http:\/\/localhost:3000\/api\/social\/auth\/linkedin\/callback/);
  assert.match(guide, /http:\/\/localhost:3000\/api\/social\/auth\/facebook\/callback/);
  assert.match(guide, /LINKEDIN_CLIENT_ID/, "LinkedIn env vars");
  assert.match(guide, /LINKEDIN_CLIENT_SECRET/);
  assert.match(guide, /FACEBOOK_APP_ID/, "Facebook env vars");
  assert.match(guide, /FACEBOOK_APP_SECRET/);
  assert.match(guide, /keep Actus open/i, "local-first limitation");
  assert.match(guide, /reseed/i, "reseed wipes tokens");
  // Cron model (item 13): the guide must describe the shipped mechanism,
  // not the retired per-minute check.
  assert.match(guide, /\/api\/social\/tick/, "guide must name the tick route");
  assert.match(guide, /x-cron-secret/, "guide must name the cron header");
  assert.match(guide, /CRON_SECRET/, "guide must name the cron secret");
  assert.match(guide, /vercel\.json/, "guide must point at the shipped cron config");
  assert.match(guide, /no in-process timer/i, "guide must say there is no in-process timer");
  assert.match(guide, /run now/i, "guide must name the manual run-now action");
  assert.doesNotMatch(guide, /Every minute, Actus looks/, "stale per-minute check must be gone");
  // Key preflight (item 14).
  assert.match(guide, /ACTUS_SOCIAL_KEY/, "guide must cover the persistent key preflight");
  assert.match(guide, /\/api\/social\/key-status/, "guide must name the key-status endpoint");

  // NOTE: an earlier version of this test also read the workspace delivery
  // copy (actus-social-publishing-setup-2026-12-08.md, outside the repo)
  // and required it to match the guide. That file is not in the repo, so
  // the check failed on every clean checkout and in CI. The repo guide
  // above is the source of truth; the workspace copy is a dated snapshot.

  // Style rules: no em dashes, no en dashes, no standalone " - "
  // separators, and no "it is not X, it is Y" contrast construction.
  assert.doesNotMatch(guide, /—/, "guide must not use em dashes");
  assert.doesNotMatch(guide, /–/, "guide must not use en dashes");
  assert.doesNotMatch(guide, /it'?s not .*?, it'?s /i, "guide must not use the contrast construction");
  for (const line of guide.split("\n")) {
    const body = line.replace(/^\s*-\s/, "");
    assert.doesNotMatch(body, / - /, `standalone " - " separator in line: ${line}`);
  }

});
