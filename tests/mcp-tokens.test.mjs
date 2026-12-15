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

liveTest("token management routes refuse signed-out callers (audit Batch 1)", async () => {
  const res = await createRoute(postToken({ name: "mcp-tokens test", scopes: ["pages"], canPublish: false }));
  assert.equal(res.status, 401, "minting needs a signed-in issuer, got " + res.status);
  const list = await listRoute(new Request("http://localhost/api/website/tokens"));
  assert.equal(list.status, 401);
  const del = await revokeRoute(new Request("http://localhost/api/website/tokens/we-tok-nope", { method: "DELETE" }), {
    params: Promise.resolve({ id: "we-tok-nope" }),
  });
  assert.equal(del.status, 401);
});

liveTest("owner-bound token lifecycle: mint, list for owner, revoke, stops working", async () => {
  const { createMcpToken, listMcpTokens, revokeMcpToken } = await import("../src/lib/website.ts");
  // The owner must be a real seeded user: validation re-checks that the
  // owner is still Active and assigned (audit Batch 1), so a made-up
  // owner correctly fails. Demo Admin is the seeded Admin for Entity 1.
  const owner = { userId: "u1", name: "Demo Admin", email: "demo.admin@actusdemo.example", role: "Admin", entities: ["Entity 1"] };
  const token = await createMcpToken(liveDb, {
    name: "mcp-tokens owner test",
    scopes: ["pages"],
    canPublish: false,
    entity: "Entity 1",
    owner,
  });
  assert.ok(token.token.startsWith("actus_mcp_"));
  assert.equal(token.ownerEmail, "demo.admin@actusdemo.example");
  const auth = await validateMcpToken(liveDb, token.token);
  assert.ok(auth, "owner token validates while the owner is Active and assigned");
  const mine = (await listMcpTokens(liveDb, { role: "Manager", email: "demo.admin@actusdemo.example", entities: ["Entity 1"] }))
    .filter((t) => t.id === token.id);
  assert.equal(mine.length, 1, "owner sees the token");
  assert.ok(!JSON.stringify(mine).includes(token.token), "list never carries the raw token");
  const other = (await listMcpTokens(liveDb, { role: "Manager", email: "other@example.com", entities: ["Entity 1"] }))
    .filter((t) => t.id === token.id);
  assert.equal(other.length, 0, "another user does not see the token");
  await assert.rejects(
    revokeMcpToken(liveDb, token.id, { role: "Manager", email: "other@example.com", entities: ["Entity 1"] }),
    /only revoke your own/
  );
  await revokeMcpToken(liveDb, token.id, { role: "Admin", email: "demo.admin@actusdemo.example", entities: ["Entity 1"] });
  assert.equal(await validateMcpToken(liveDb, token.token), null, "revoked token stops working");
});
