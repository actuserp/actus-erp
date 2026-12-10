// MCP social scheduling tests (v1 feature 3, Dec 10, 2026).
//
// Pure validation tests (platform and date parsing, title default)
// run with no database. The database-backed tests run against a live
// scratch Postgres when one is reachable (same selection as
// tests/test-db.mjs), else they skip with a named note, like
// tests/mcp-tokens.test.mjs. The token-gating tests drive the real
// /api/mcp route handler over a local HTTP forwarder with a real MCP
// SDK client, so they prove the route refuses unauthenticated and
// wrong-scope calls exactly as a connected AI would see them.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Readable } from "node:stream";
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

// Dynamic import AFTER register(): the .ts sources use extensionless
// relative imports, which only resolve once the hooks are registered.
const { defaultSocialTitle, parseScheduledDate, parseSocialPlatformArg } = await import(
  "../src/lib/mcp-social.ts"
);

// ---- Pure validation (no database) ----

test("parseSocialPlatformArg accepts linkedin, facebook, both, and combinations", () => {
  assert.deepEqual(parseSocialPlatformArg("linkedin"), {
    ok: true,
    platforms: ["linkedin"],
    label: "LinkedIn",
  });
  assert.deepEqual(parseSocialPlatformArg("FACEBOOK"), {
    ok: true,
    platforms: ["facebook"],
    label: "Facebook",
  });
  assert.deepEqual(parseSocialPlatformArg("both"), {
    ok: true,
    platforms: ["linkedin", "facebook"],
    label: "LinkedIn + Facebook",
  });
  assert.deepEqual(parseSocialPlatformArg("LinkedIn + Facebook"), {
    ok: true,
    platforms: ["linkedin", "facebook"],
    label: "LinkedIn + Facebook",
  });
});

test("parseSocialPlatformArg refuses unknown platforms and an empty value", () => {
  const instagram = parseSocialPlatformArg("instagram");
  assert.equal(instagram.ok, false);
  assert.match(instagram.error, /instagram/i);
  assert.match(instagram.error, /linkedin, facebook, or both/);
  const empty = parseSocialPlatformArg("");
  assert.equal(empty.ok, false);
  assert.match(empty.error, /Pick a platform/);
});

test("parseScheduledDate accepts today and later dates, refuses past and bad dates", () => {
  const today = "2026-12-10";
  assert.deepEqual(parseScheduledDate("2026-12-10", today), { ok: true, date: "2026-12-10" });
  assert.deepEqual(parseScheduledDate("2026-12-11", today), { ok: true, date: "2026-12-11" });
  // A date and time reads in local time and stores the date.
  assert.deepEqual(parseScheduledDate("2026-12-20T15:00:00", today), { ok: true, date: "2026-12-20" });
  const past = parseScheduledDate("2026-12-09", today);
  assert.equal(past.ok, false);
  assert.match(past.error, /in the past/);
  const fake = parseScheduledDate("2026-02-30", today);
  assert.equal(fake.ok, false);
  assert.match(fake.error, /not a real calendar date/);
  const garbage = parseScheduledDate("next tuesday", today);
  assert.equal(garbage.ok, false);
  assert.match(garbage.error, /Could not understand the date/);
  const missing = parseScheduledDate("", today);
  assert.equal(missing.ok, false);
  assert.match(missing.error, /scheduledAt is required/);
});

test("defaultSocialTitle uses the start of the text on one line, cut to 80 characters", () => {
  assert.equal(defaultSocialTitle("Hello world"), "Hello world");
  assert.equal(defaultSocialTitle("First line\nsecond line"), "First line second line");
  const long = "word ".repeat(30);
  assert.equal(defaultSocialTitle(long).length, 80);
  assert.ok(defaultSocialTitle(long).startsWith("word word"));
});

// ---- Live database tests ----

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
if (!live) {
  console.log(
    "mcp-social-posts: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; live MCP social tests skipped."
  );
}

let dbName = null;
let dbMod = null;
let liveDb = null;
let closeDb = null;
let mcpSocial = null;
let website = null;
let mcpRoute = null;

if (live) {
  const scratch = await setupMigratedScratchDb(admin, adminUrl, "actus_mcp_social_test", (m) =>
    console.log("mcp-social-posts: " + m)
  );
  dbName = scratch.dbName;
  const scratchUrl = scratch.url;
  process.env.DATABASE_URL = scratchUrl;
  dbMod = await import("../src/lib/db.ts");
  liveDb = dbMod.getDb();
  closeDb = dbMod.closeDb;
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(liveDb);
  mcpSocial = await import("../src/lib/mcp-social.ts");
  website = await import("../src/lib/website.ts");
  mcpRoute = await import("../src/app/api/mcp/route.ts");
}

test.after(async () => {
  if (!live) return;
  if (closeDb) await closeDb();
  if (dbName) await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  await admin.end();
});

const liveTest = live ? test : test.skip;

function futureDate(daysAhead) {
  return new Date(Date.now() + daysAhead * 86400000).toISOString().slice(0, 10);
}
function pastDate(daysAgo) {
  return new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10);
}

async function insertConnection(id, network, { authorUrn = null, pageId = null } = {}) {
  await liveDb
    .prepare(
      "INSERT INTO social_connections (id, network, label, author_type, author_urn, page_id, encrypted_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .run(
      id,
      network,
      "mcp-social test " + network,
      network === "facebook" ? "page" : "person",
      authorUrn,
      pageId,
      "test-not-a-real-token",
      null,
      new Date().toISOString()
    );
}

// The seeded Social media database has 11 rows and no connections:
// 8 from seed-data/seed.json (sm1-sm8) plus 3 agency-vertical demo
// rows (sm-ag1-sm-ag3) that seedDatabase loads with the Demo entity.
liveTest("list_social_posts returns the seeded rows; list_social_connections is empty first", async () => {
  const listed = await mcpSocial.listSocialPosts(liveDb);
  assert.equal(listed.total, 11, "seeded social rows, got " + listed.total);
  assert.equal(listed.posts.length, 11);
  assert.ok(listed.posts.every((p) => typeof p.id === "string" && typeof p.title === "string"));
  const connections = await mcpSocial.listSocialConnections(liveDb);
  assert.deepEqual(connections, []);
});

liveTest("draft_social_post refuses a post for a network with no account connected", async () => {
  await assert.rejects(
    mcpSocial.draftSocialPost(liveDb, { text: "Hello LinkedIn", platform: "linkedin" }),
    /No LinkedIn account is connected/
  );
  await assert.rejects(
    mcpSocial.draftSocialPost(liveDb, { text: "Hello Facebook", platform: "facebook" }),
    /No Facebook Page is connected/
  );
});

liveTest("draft and schedule create rows the scheduler can publish", async () => {
  await insertConnection("sc-test-li", "linkedin", { authorUrn: "urn:li:person:test" });
  await insertConnection("sc-test-fb-user", "facebook", {});
  await insertConnection("sc-test-fb-page", "facebook", { pageId: "123456789" });

  const connections = await mcpSocial.listSocialConnections(liveDb);
  assert.equal(connections.length, 3);
  assert.ok(connections.some((c) => c.network === "linkedin" && c.authorUrn === "urn:li:person:test"));
  assert.ok(connections.some((c) => c.network === "facebook" && c.pageId === "123456789"));
  assert.ok(!JSON.stringify(connections).includes("test-not-a-real-token"), "no token value leaks into the list");

  const draft = await mcpSocial.draftSocialPost(liveDb, {
    text: "MCP test draft for LinkedIn",
    platform: "linkedin",
  });
  assert.equal(draft.status, "Draft");
  assert.equal(draft.scheduled, "");
  assert.equal(draft.platform, "LinkedIn");
  assert.equal(draft.title, "MCP test draft for LinkedIn");
  assert.equal(draft.linkedinText, "MCP test draft for LinkedIn");
  assert.equal(draft.entity, "Entity 1");
  assert.ok(draft.id.startsWith("sm-"));

  // The record_meta created-by stamps the caller, not a default name.
  const meta = (await liveDb
    .prepare("SELECT created_by FROM record_meta WHERE db_key = ? AND row_id = ?")
    .get("marketing:social-media", draft.id));
  assert.equal(meta.created_by, "MCP");

  const both = await mcpSocial.draftSocialPost(
    liveDb,
    {
      text: "Shared text",
      platform: "both",
      title: "Both networks",
      linkedinText: "LinkedIn version",
      facebookText: "Facebook version",
    },
    { createdBy: "Test Token" }
  );
  assert.equal(both.platform, "LinkedIn + Facebook");
  assert.equal(both.linkedinText, "LinkedIn version");
  assert.equal(both.facebookText, "Facebook version");
  const bothMeta = (await liveDb
    .prepare("SELECT created_by FROM record_meta WHERE db_key = ? AND row_id = ?")
    .get("marketing:social-media", both.id));
  assert.equal(bothMeta.created_by, "Test Token");

  const when = futureDate(30);
  const scheduled = await mcpSocial.scheduleSocialPost(liveDb, {
    text: "MCP test scheduled post",
    platform: "facebook",
    scheduledAt: when,
  });
  assert.equal(scheduled.status, "Scheduled");
  assert.equal(scheduled.scheduled, when);
  assert.equal(scheduled.platform, "Facebook");

  const rescheduled = await mcpSocial.scheduleSocialPost(liveDb, {
    id: draft.id,
    scheduledAt: futureDate(31),
  });
  assert.equal(rescheduled.id, draft.id);
  assert.equal(rescheduled.status, "Scheduled");
  assert.equal(rescheduled.scheduled, futureDate(31));
  assert.equal(rescheduled.linkedinText, "MCP test draft for LinkedIn", "scheduling a draft keeps its text");

  const queued = await mcpSocial.listSocialPosts(liveDb, { status: "Scheduled" });
  assert.ok(queued.posts.some((p) => p.id === scheduled.id), "scheduled post is listed as Scheduled");
  assert.ok(queued.posts.some((p) => p.id === draft.id), "rescheduled draft is listed as Scheduled");
  assert.ok(queued.posts.every((p) => p.status === "Scheduled"));
});

liveTest("draft and schedule reject bad input with clear errors", async () => {
  await assert.rejects(
    mcpSocial.draftSocialPost(liveDb, { text: "   ", platform: "linkedin" }),
    /text is required/
  );
  await assert.rejects(
    mcpSocial.draftSocialPost(liveDb, { text: "Hello", platform: "instagram" }),
    /Unknown platform/
  );
  await assert.rejects(
    mcpSocial.draftSocialPost(liveDb, { text: "x".repeat(3001), platform: "linkedin" }),
    /over the 3,000 character limit/
  );
  await assert.rejects(
    mcpSocial.scheduleSocialPost(liveDb, { text: "Too late", platform: "linkedin", scheduledAt: pastDate(1) }),
    /in the past/
  );
  await assert.rejects(
    mcpSocial.scheduleSocialPost(liveDb, { text: "No date", platform: "linkedin", scheduledAt: "someday" }),
    /Could not understand the date/
  );
  await assert.rejects(
    mcpSocial.scheduleSocialPost(liveDb, { scheduledAt: futureDate(5) }),
    /text is required when scheduling a new post/
  );
  await assert.rejects(
    mcpSocial.scheduleSocialPost(liveDb, { id: "sm-does-not-exist", scheduledAt: futureDate(5) }),
    /No social post sm-does-not-exist/
  );
  await assert.rejects(mcpSocial.listSocialPosts(liveDb, { status: "Soon" }), /Unknown status/);

  // A Published post cannot be scheduled again.
  const draft = await mcpSocial.draftSocialPost(liveDb, { text: "Will be published", platform: "linkedin" });
  await liveDb
    .prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?")
    .run(
      JSON.stringify([
        draft.id,
        draft.title,
        draft.linkedinText,
        draft.facebookText,
        "",
        "LinkedIn",
        "",
        "Published",
        "https://example.com/post",
        "",
        "Entity 1",
      ]),
      "marketing:social-media",
      draft.id
    );
  await assert.rejects(
    mcpSocial.scheduleSocialPost(liveDb, { id: draft.id, scheduledAt: futureDate(5) }),
    /cannot be scheduled/
  );
});

// ---- Token gating over the real MCP route ----

// Forwards HTTP requests to the route's POST handler in-process, so a
// real MCP SDK client can talk to the route without a running server.
function startForwarder(postHandler) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        const headers = new Headers();
        for (const [key, value] of Object.entries(req.headers)) {
          if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(", ") : value);
        }
        const request = new Request("http://127.0.0.1" + req.url, {
          method: req.method,
          headers,
          body: body.length ? body : undefined,
        });
        const response = await postHandler(request);
        res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
        if (response.body) Readable.fromWeb(response.body).pipe(res);
        else res.end();
      } catch (err) {
        res.writeHead(500);
        res.end(String(err?.message ?? err));
      }
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

function textOf(result) {
  const part = (result.content ?? []).find((c) => c.type === "text");
  if (!part) throw new Error("tool returned no text content");
  return JSON.parse(part.text);
}

async function mcpClient(base, token) {
  const client = new Client({ name: "mcp-social-test", version: "0.1.0" }, { capabilities: {} });
  const options = token ? { requestInit: { headers: { Authorization: "Bearer " + token } } } : undefined;
  await client.connect(new StreamableHTTPClientTransport(new URL(base + "/api/mcp"), options));
  return client;
}

async function callTool(client, name, args) {
  let result = null;
  let threw = null;
  try {
    result = await client.callTool({ name, arguments: args });
  } catch (err) {
    threw = err;
  }
  return {
    result,
    threw,
    isError: !!threw || result?.isError === true,
    text: threw ? threw.message : JSON.stringify(result?.content ?? []),
  };
}

liveTest("MCP route: social write tools require a token with the social scope", async () => {
  const { server, port } = await startForwarder(mcpRoute.POST);
  const base = "http://127.0.0.1:" + port;
  const clients = [];
  try {
    const socialTok = await website.createMcpToken(liveDb, {
      name: "mcp-social test",
      scopes: ["social"],
      canPublish: false,
    });
    const pagesTok = await website.createMcpToken(liveDb, {
      name: "mcp-social pages-only test",
      scopes: ["pages"],
      canPublish: false,
    });

    const reader = await mcpClient(base, null);
    clients.push(reader);
    const listed = textOf(await reader.callTool({ name: "list_social_posts", arguments: {} }));
    assert.ok(listed.total >= 8, "list_social_posts works without a token, total=" + listed.total);
    const conns = textOf(await reader.callTool({ name: "list_social_connections", arguments: {} }));
    assert.ok(Array.isArray(conns.connections), "list_social_connections works without a token");
    const { tools } = await reader.listTools();
    const names = tools.map((t) => t.name);
    for (const name of ["list_social_connections", "list_social_posts", "draft_social_post", "schedule_social_post"]) {
      assert.ok(names.includes(name), "MCP tools list includes " + name);
    }
    const byName = new Map(tools.map((t) => [t.name, t]));
    assert.equal(byName.get("draft_social_post")?.annotations?.readOnlyHint, false);
    assert.equal(byName.get("schedule_social_post")?.annotations?.readOnlyHint, false);
    assert.equal(byName.get("list_social_posts")?.annotations?.readOnlyHint, true);

    const before = textOf(await reader.callTool({ name: "list_social_posts", arguments: {} })).total;

    const noToken = await callTool(reader, "draft_social_post", { text: "No token post", platform: "linkedin" });
    assert.equal(noToken.isError, true, "draft without a token must be refused");
    assert.match(noToken.text, /token/i);

    const wrong = await mcpClient(base, "actus_mcp_this-token-does-not-exist");
    clients.push(wrong);
    const wrongCall = await callTool(wrong, "draft_social_post", { text: "Wrong token post", platform: "linkedin" });
    assert.equal(wrongCall.isError, true, "draft with an unknown token must be refused");
    assert.match(wrongCall.text, /Unknown MCP token/);

    const pagesOnly = await mcpClient(base, pagesTok.token);
    clients.push(pagesOnly);
    const scopeCall = await callTool(pagesOnly, "draft_social_post", { text: "Wrong scope post", platform: "linkedin" });
    assert.equal(scopeCall.isError, true, "draft with a pages-only token must be refused for scope");
    assert.match(scopeCall.text, /social/);

    const social = await mcpClient(base, socialTok.token);
    clients.push(social);
    const created = textOf(
      await social.callTool({
        name: "draft_social_post",
        arguments: { text: "MCP route draft over the wire", platform: "linkedin" },
      })
    );
    assert.equal(created.post?.status, "Draft", "draft with a social token creates a Draft");
    assert.ok(created.post?.id);

    const badDate = await callTool(social, "schedule_social_post", {
      text: "Past post",
      platform: "linkedin",
      scheduledAt: pastDate(1),
    });
    assert.equal(badDate.isError, true, "scheduling in the past is refused over MCP");
    assert.match(badDate.text, /in the past/);

    const when = futureDate(10);
    const scheduled = textOf(
      await social.callTool({
        name: "schedule_social_post",
        arguments: { id: created.post.id, scheduledAt: when },
      })
    );
    assert.equal(scheduled.post?.status, "Scheduled");
    assert.equal(scheduled.post?.scheduled, when);

    const after = textOf(await reader.callTool({ name: "list_social_posts", arguments: {} })).total;
    assert.equal(after, before + 1, "only the one token-authorized draft was created");
  } finally {
    for (const c of clients) {
      try {
        await c.close();
      } catch {
        // Already closed; nothing to clean up.
      }
    }
    await new Promise((resolve) => server.close(resolve));
  }
});
