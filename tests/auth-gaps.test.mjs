// Auth-gap fixes (Dec 10, 2026).
//
// The audit batch found two user-facing routes with no handler-level
// session check (the social publish route and the CSV export/import
// routes), plus two cron routes the Dec 9 auth migration had blocked
// from their own scheduler. This file proves the fixes:
//
//   1. No-database tests (always run): a signed-out call to each
//      newly gated handler gets 401 "Not signed in", because the gate
//      fires before any database access. Source assertions pin the
//      gate and the tick exemptions in place.
//   2. Live Postgres tests (skipped with a clear note when no Postgres
//      is reachable): the automations tick accepts the CRON_SECRET as
//      an Authorization Bearer token (what Vercel Cron actually sends)
//      as well as x-cron-secret, and refuses a wrong or missing secret.
//      The social tick's Bearer form is covered in
//      tests/social-publishing.test.mjs, next to its x-cron-secret
//      tests.
//
// What the 401s prove, and what they do not: the middleware session
// gate already 401'd anonymous callers over HTTP (that is where the
// smoke test's CSV 401 came from). The handler gates close the hole
// the middleware cannot see: a Supabase user with no profile row, or
// a deactivated (non-Active) user, passes the middleware check but
// fails getSessionUser here. They are also defense in depth if the
// middleware is ever misconfigured.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

function routeSrc(rel) {
  return fs.readFileSync(path.join(root, "src", "app", "api", rel, "route.ts"), "utf8");
}

async function jsonBody(res) {
  return res.json().catch(() => null);
}

// --- Signed-out callers get 401 -------------------------------------------
// The gates sit before any getDb() call, so these run with no database.

test("POST /api/social/publish/:rowId is session-gated: signed-out callers get 401", async () => {
  const { POST } = await import("../src/app/api/social/publish/[rowId]/route.ts");
  const res = await POST(new Request("http://localhost/api/social/publish/row-1", { method: "POST" }), {
    params: Promise.resolve({ rowId: "row-1" }),
  });
  assert.equal(res.status, 401);
  assert.equal((await jsonBody(res))?.error, "Not signed in");
});

test("GET /api/csv is session-gated: signed-out callers get 401", async () => {
  const { GET } = await import("../src/app/api/csv/route.ts");
  const res = await GET(new Request("http://localhost/api/csv?dbKey=projects:tasks"));
  assert.equal(res.status, 401);
  assert.equal((await jsonBody(res))?.error, "Not signed in");
});

test("POST /api/csv is session-gated: signed-out callers get 401", async () => {
  const { POST } = await import("../src/app/api/csv/route.ts");
  const res = await POST(
    new Request("http://localhost/api/csv", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dbKey: "projects:tasks", csv: "Task\nX", mapping: { Task: "c0" } }),
    })
  );
  assert.equal(res.status, 401);
  assert.equal((await jsonBody(res))?.error, "Not signed in");
});

test("POST /api/csv/preview is session-gated: signed-out callers get 401", async () => {
  const { POST } = await import("../src/app/api/csv/preview/route.ts");
  const res = await POST(
    new Request("http://localhost/api/csv/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dbKey: "projects:tasks", csv: "Task\nX", mapping: { Task: "c0" } }),
    })
  );
  assert.equal(res.status, 401);
  assert.equal((await jsonBody(res))?.error, "Not signed in");
});

test("GET /api/csv/history is session-gated: signed-out callers get 401", async () => {
  const { GET } = await import("../src/app/api/csv/history/route.ts");
  const res = await GET(new Request("http://localhost/api/csv/history"));
  assert.equal(res.status, 401);
  assert.equal((await jsonBody(res))?.error, "Not signed in");
});

// --- Source assertions: the gates stay in the code -------------------------

test("gated routes enforce the session in code", () => {
  for (const rel of ["social/publish/[rowId]", "csv", "csv/preview", "csv/history"]) {
    const src = routeSrc(rel);
    assert.match(src, /getSessionUser/, rel + " must call getSessionUser");
    assert.match(src, /Not signed in/, rel + " must answer 401 when there is no session");
  }
  // The publish and CSV audit actors are the gated session now, never
  // a fallback name for an anonymous caller.
  assert.doesNotMatch(routeSrc("social/publish/[rowId]"), /Ron Burgundy/);
  assert.doesNotMatch(routeSrc("csv"), /Ron Burgundy/);
});

test("tick routes accept the Authorization Bearer secret Vercel Cron sends", () => {
  for (const rel of ["social/tick", "automations/tick"]) {
    const src = routeSrc(rel);
    assert.match(src, /CRON_SECRET/, rel + " must be guarded by CRON_SECRET");
    assert.match(src, /x-cron-secret/, rel + " must keep the x-cron-secret form for manual runs");
    assert.match(src, /authorization/i, rel + " must read the Authorization header");
    assert.match(src, /bearer/i, rel + " must accept the Bearer form Vercel Cron sends");
  }
});

test("middleware exempts the tick routes: the secret is their credential", () => {
  const src = fs.readFileSync(path.join(root, "src", "middleware.ts"), "utf8");
  assert.match(src, /\/api\/social\/tick/, "middleware must exempt the social tick");
  assert.match(src, /\/api\/automations\/tick/, "middleware must exempt the automations tick");
});

// --- Live Postgres setup (automations tick only) -----------------------------

import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
if (!live) {
  console.log(
    "auth-gaps: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; live auth-gaps tests skipped."
  );
}

let dbName = null;
let closeDb = null;

if (live) {
  const scratch = await setupMigratedScratchDb(admin, adminUrl, "actus_auth_gaps", (m) =>
    console.log("auth-gaps: " + m)
  );
  dbName = scratch.dbName;
  process.env.DATABASE_URL = scratch.url;
  const dbMod = await import("../src/lib/db.ts");
  const liveDb = dbMod.getDb();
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

liveTest("automations tick: wrong or missing secret runs nothing, either secret form runs it", async () => {
  const { GET, POST } = await import("../src/app/api/automations/tick/route.ts");
  const saved = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "test-cron-secret";
  try {
    const noHeader = await POST(new Request("http://localhost/api/automations/tick", { method: "POST" }));
    assert.equal(noHeader.status, 401);
    const wrong = await POST(
      new Request("http://localhost/api/automations/tick", {
        method: "POST",
        headers: { "x-cron-secret": "wrong-secret" },
      })
    );
    assert.equal(wrong.status, 401);
    const wrongBearer = await POST(
      new Request("http://localhost/api/automations/tick", {
        method: "POST",
        headers: { Authorization: "Bearer wrong-secret" },
      })
    );
    assert.equal(wrongBearer.status, 401);
    // The x-cron-secret form still works (manual runs, external schedulers).
    const viaHeader = await POST(
      new Request("http://localhost/api/automations/tick", {
        method: "POST",
        headers: { "x-cron-secret": "test-cron-secret" },
      })
    );
    assert.equal(viaHeader.status, 200);
    assert.equal((await viaHeader.json()).ok, true);
    // The Authorization Bearer form works too (what Vercel Cron sends).
    const viaBearer = await POST(
      new Request("http://localhost/api/automations/tick", {
        method: "POST",
        headers: { Authorization: "Bearer test-cron-secret" },
      })
    );
    assert.equal(viaBearer.status, 200);
    assert.equal((await viaBearer.json()).ok, true);
    // GET is what Vercel Cron sends: same guard, same run.
    const getNoHeader = await GET(new Request("http://localhost/api/automations/tick"));
    assert.equal(getNoHeader.status, 401);
    const getViaBearer = await GET(
      new Request("http://localhost/api/automations/tick", {
        headers: { Authorization: "Bearer test-cron-secret" },
      })
    );
    assert.equal(getViaBearer.status, 200);
    assert.equal((await getViaBearer.json()).ok, true);
  } finally {
    if (saved === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = saved;
  }
});
