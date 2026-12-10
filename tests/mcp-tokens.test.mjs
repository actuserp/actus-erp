// MCP token REST lifecycle tests (Dec 10, 2026, item 2).
//
// The /api/website/tokens management endpoint (create/list/revoke) is an
// admin-UI route: it has no Bearer <redacted> of its own, so over HTTP it
// relies on the middleware session gate, and the smoke script
// (scripts/check-mcp-write.mjs) reaches it the direct way instead. These
// tests cover the endpoint itself at handler level: the route handlers
// are called directly with Request objects (the same handlers Next.js
// calls), against a scratch Postgres when one is reachable, else
// skipped. That proves the create/list/revoke behavior the smoke script
// bypasses, including that a token works once minted, never leaks its
// hash or raw value in the list, and stops working the moment it is
// revoked.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
if (!live) {
  console.log(
    "mcp-tokens: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; live MCP token tests skipped."
  );
}

let dbName = null;
let dbMod = null;
let liveDb = null;
let closeDb = null;
let createRoute = null;
let listRoute = null;
let revokeRoute = null;
let validateMcpToken = null;

if (live) {
  const scratch = await setupMigratedScratchDb(admin, adminUrl, "actus_mcp_tokens_test", (m) =>
    console.log("mcp-tokens: " + m)
  );
  dbName = scratch.dbName;
  const scratchUrl = scratch.url;
  process.env.DATABASE_URL = scratchUrl;
  dbMod = await import("../src/lib/db.ts");
  liveDb = dbMod.getDb();
  closeDb = dbMod.closeDb;
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(liveDb);
  const tokensRoute = await import("../src/app/api/website/tokens/route.ts");
  createRoute = tokensRoute.POST;
  listRoute = tokensRoute.GET;
  revokeRoute = (await import("../src/app/api/website/tokens/[id]/route.ts")).DELETE;
  validateMcpToken = (await import("../src/lib/website.ts")).validateMcpToken;
}

test.after(async () => {
  if (!live) return;
  if (closeDb) await closeDb();
  if (dbName) await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  await admin.end();
});

const liveTest = live ? test : test.skip;

function postToken(body) {
  return new Request("http://localhost/api/website/tokens", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

liveTest("POST /api/website/tokens mints a token, returned once", async () => {
  const res = await createRoute(postToken({ name: "mcp-tokens test", scopes: ["pages", "seo"], canPublish: false }));
  assert.equal(res.status, 201, "expected 201, got " + res.status);
  const body = await res.json();
  assert.equal(typeof body.token?.token, "string");
  assert.ok(body.token.token.startsWith("actus_mcp_"), "raw token has the actus_mcp_ prefix");
  assert.equal(typeof body.token?.id, "string");
  assert.equal(body.token.name, "mcp-tokens test");
  assert.deepEqual(body.token.scopes, ["pages", "seo"]);
  assert.equal(body.token.canPublish, false);
  // The minted token validates: the raw value matches the stored hash.
  const auth = await validateMcpToken(liveDb, body.token.token);
  assert.ok(auth, "minted token validates");
  assert.equal(auth.name, "mcp-tokens test");
  // A wrong token does not validate.
  assert.equal(await validateMcpToken(liveDb, "actus_mcp_this-token-does-not-exist"), null);
});

liveTest("POST /api/website/tokens rejects a missing name and empty scopes", async () => {
  const noName = await createRoute(postToken({ scopes: ["pages"], canPublish: false }));
  assert.equal(noName.status, 400, "missing name should be 400, got " + noName.status);
  const noScopes = await createRoute(postToken({ name: "mcp-tokens no scopes", scopes: [], canPublish: false }));
  assert.equal(noScopes.status, 400, "empty scopes should be 400, got " + noScopes.status);
});

liveTest("GET /api/website/tokens lists tokens without a hash or raw value", async () => {
  const created = await createRoute(
    postToken({ name: "mcp-tokens list test", scopes: ["pages"], canPublish: true })
  );
  const raw = (await created.json()).token.token;
  const res = await listRoute();
  assert.equal(res.status, 200);
  const body = await res.json();
  const mine = (body.tokens ?? []).filter((t) => t.name === "mcp-tokens list test");
  assert.equal(mine.length, 1, "the created token is listed");
  assert.equal(mine[0].canPublish, true);
  assert.ok(!("hash" in mine[0]), "list rows carry no hash");
  assert.ok(!("token" in mine[0]), "list rows carry no raw token");
  assert.ok(!JSON.stringify(body).includes(raw), "the raw token never appears in the list");
});

liveTest("DELETE /api/website/tokens/:id revokes the token, which stops working", async () => {
  const created = await createRoute(
    postToken({ name: "mcp-tokens revoke test", scopes: ["pages"], canPublish: false })
  );
  const token = (await created.json()).token;
  assert.ok(await validateMcpToken(liveDb, token.token), "token validates before revoke");
  const res = await revokeRoute(new Request("http://localhost/api/website/tokens/" + token.id), {
    params: Promise.resolve({ id: token.id }),
  });
  assert.equal(res.status, 200, "revoke should be 200, got " + res.status);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(await validateMcpToken(liveDb, token.token), null, "revoked token no longer validates");
  const listed = await listRoute();
  const mine = ((await listed.json()).tokens ?? []).filter((t) => t.name === "mcp-tokens revoke test");
  assert.equal(mine.length, 0, "revoked token leaves the list");
});

liveTest("DELETE /api/website/tokens/:id of an unknown id is 404", async () => {
  const res = await revokeRoute(new Request("http://localhost/api/website/tokens/we-tok-nope"), {
    params: Promise.resolve({ id: "we-tok-nope" }),
  });
  assert.equal(res.status, 404, "unknown id should be 404, got " + res.status);
});
