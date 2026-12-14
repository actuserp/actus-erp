// Actus MCP write smoke test: exercises the website write tools over MCP
// and their REST equivalents, with real per-connection tokens.
//
// Flow: mint a draft-only token, a publish token, a seo-only token,
// and a social token; with the draft token, create a draft page over
// MCP and confirm it exists as a draft; the same call with no token
// and with a wrong token is refused; publish_page with the draft-only
// token is refused and with the publish token succeeds; a pages write
// with the seo-only token is refused for scope; with the social token,
// draft a social post over MCP, confirm it is a Draft, then schedule
// it and confirm it is Scheduled; the same draft with no token and
// with the seo-only token is refused; then the same checks over the
// REST API, plus an SEO update and a media upload. Every website write
// must appear in the AI change log. Cleans up after itself (revokes
// the tokens, deletes the test rows and the uploaded file).
//
// Auth notes (Dec 10, 2026, item 2): the Dec 9 Supabase Auth migration
// put every /api/* route behind a session, and the token-management,
// change-log, and seed-row-delete endpoints have no other credential:
// they are admin-UI routes that rely on the middleware session gate.
// This script has no session, so it reaches those three the direct way
// instead of over HTTP: it mints/lists/revokes tokens with the same
// createMcpToken/listMcpTokens/revokeMcpToken the token routes use, reads
// the change log with listAiChangeLog, and deletes test rows by calling
// the seed-rows/delete route handler in-process. The REST token lifecycle
// itself (create/list/revoke over HTTP) is covered at handler level by
// tests/mcp-tokens.test.mjs. The website write routes ARE reachable over
// REST with a Bearer <redacted> (the middleware passes Bearer-carrying requests
// on those routes through to the handler, which validates the token),
// so the MCP/REST write and refusal checks below stay over HTTP.
// The direct calls use DATABASE_URL, which scripts/run-tests.mjs points
// at the scratch database; standalone, it is the database the app at
// ACTUS_URL uses (the local default when unset).
//
// Usage: start the app first (start.bat, or PORT=3205 npm run dev), then:
//   ACTUS_URL=http://localhost:3205 node scripts/check-mcp-write.mjs
// Exits 0 when every check passes, 1 otherwise.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";

// TypeScript sources below (src/lib/*, src/app/api/*) need the repo's
// type-stripping and "@/*" alias resolvers; same pair as scripts/run-tests.mjs.
register("../tests/ts-resolve-hooks.mjs", import.meta.url);
register("../tests/ts-alias-hooks.mjs", import.meta.url);

const BASE = process.env.ACTUS_URL ?? "http://localhost:3000";
const MCP_URL = BASE + "/api/mcp";

// How many times to retry the initial MCP connect, and how long to wait
// between attempts. A cold server start can fail the first connect and
// pass on rerun, so a single attempt is flaky.
const CONNECT_ATTEMPTS = 3;
const CONNECT_RETRY_MS = 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RUN = Date.now().toString(36);
const PAGE_SLUG = "/mcp-smoke-" + RUN;
const REST_SLUG = "/mcp-smoke-rest-" + RUN;

let failures = 0;
function check(name, ok, detail = "") {
  console.log((ok ? "PASS " : "FAIL ") + name + (detail ? " — " + detail : ""));
  if (!ok) failures++;
}

function textOf(result) {
  const part = (result.content ?? []).find((c) => c.type === "text");
  if (!part) throw new Error("tool returned no text content");
  return JSON.parse(part.text);
}

function toolErrorText(result, err) {
  if (err) return err.message;
  return JSON.stringify(result?.content ?? []);
}

async function rest(method, pathUrl, token, body) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = "Bearer " + token;
  const res = await fetch(BASE + pathUrl, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = {};
  try {
    json = await res.json();
  } catch {
    json = {};
  }
  return { status: res.status, json };
}

async function mcpClient(token) {
  const options = token
    ? { requestInit: { headers: { Authorization: "Bearer " + token } } }
    : undefined;
  // Connect with retries. Each attempt uses a fresh Client + transport:
  // reusing a Client after a failed connect is unsafe, because
  // Protocol.connect throws "Already connected to a transport" if the
  // previous transport has not finished closing yet. Throws the last
  // error when every attempt fails (same as the old single attempt).
  let lastErr;
  for (let attempt = 1; attempt <= CONNECT_ATTEMPTS; attempt++) {
    const client = new Client({ name: "actus-mcp-write-check", version: "0.1.0" }, { capabilities: {} });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), options));
      return client;
    } catch (err) {
      lastErr = err;
      try {
        await client.close();
      } catch {
        // Already closed; nothing to clean up.
      }
      if (attempt < CONNECT_ATTEMPTS) {
        console.log(`connect attempt ${attempt} failed, retrying in ${CONNECT_RETRY_MS}ms — ${err.message}`);
        await sleep(CONNECT_RETRY_MS);
      }
    }
  }
  throw lastErr;
}

async function callToolRefused(client, name, args) {
  let result = null;
  let threw = null;
  try {
    result = await client.callTool({ name, arguments: args });
  } catch (err) {
    threw = err;
  }
  const refused = !!threw || result?.isError === true;
  return { refused, text: toolErrorText(result, threw) };
}

// ---- Tokens (minted directly; see the header note) ----
const { getDb } = await import("../src/lib/db.ts");
const db = getDb();
const { createMcpToken, listMcpTokens, revokeMcpToken, listAiChangeLog } = await import("../src/lib/website.ts");
const { saveSettings } = await import("../src/lib/ai.ts");
// Batch A P0: MCP is off by default; this scratch check opts in.
await saveSettings(db, "Entity 1", { mcpEnabled: true });
const { POST: deleteSeedRowRoute } = await import("../src/app/api/seed-rows/delete/route.ts");

const draftTok = await createMcpToken(db, {
  name: "check-mcp-write draft " + RUN,
  scopes: ["read", "pages", "posts", "media", "seo"],
  entity: "Entity 1",
  canPublish: false,
});
check("create draft-only token", typeof draftTok.token === "string" && draftTok.token.startsWith("actus_mcp_"));
const draftToken = draftTok.token;
const draftTokenId = draftTok.id;

const pubTok = await createMcpToken(db, {
  name: "check-mcp-write publish " + RUN,
  scopes: ["read", "pages", "posts", "media", "seo"],
  entity: "Entity 1",
  canPublish: true,
});
check("create publish token", typeof pubTok.token === "string" && pubTok.token.startsWith("actus_mcp_"));
const pubToken = pubTok.token;
const pubTokenId = pubTok.id;

const seoTok = await createMcpToken(db, {
  name: "check-mcp-write seo-only " + RUN,
  scopes: ["seo"],
  entity: "Entity 1",
  canPublish: false,
});
check("create seo-only token", typeof seoTok.token === "string" && seoTok.token.startsWith("actus_mcp_"));
const seoToken = seoTok.token;
const seoTokenId = seoTok.id;

const socialTok = await createMcpToken(db, {
  name: "check-mcp-write social " + RUN,
  scopes: ["read", "social"],
  entity: "Entity 1",
  canPublish: false,
});
check("create social token", typeof socialTok.token === "string" && socialTok.token.startsWith("actus_mcp_"));
const socialToken = socialTok.token;
const socialTokenId = socialTok.id;

if (!draftToken || !pubToken || !seoToken || !socialToken) {
  console.log("MCP write check: could not create tokens, aborting.");
  process.exit(1);
}

// Tokens are listed without hashes, and the raw token is never returned.
const listed = await listMcpTokens(db);
check(
  "token list shows the 4 test tokens without a hash",
  listed.filter((t) => (t.name ?? "").startsWith("check-mcp-write")).length === 4 &&
    JSON.stringify(listed).includes("hash") === false,
  listed.length + " tokens"
);

// A connected LinkedIn account, so the social draft validation has an
// account to check against. Inserted directly (same pattern as the
// tokens above): the token is a placeholder that is never used, because
// this script never runs the scheduler tick.
const SOCIAL_CONN_ID = "sc-mcp-smoke-li-" + RUN;
await db
  .prepare(
    "INSERT INTO social_connections (id, network, label, author_type, author_urn, page_id, encrypted_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  )
  .run(
    SOCIAL_CONN_ID,
    "linkedin",
    "MCP smoke LinkedIn",
    "person",
    "urn:li:person:mcp-smoke",
    null,
    "smoke-test-not-a-real-token",
    null,
    new Date().toISOString()
  );
const SOCIAL_DATE = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);

// ---- MCP: draft page with the draft token ----
const draftClient = await mcpClient(draftToken);
let pageId = null;
try {
  const created = textOf(
    await draftClient.callTool({ name: "create_page", arguments: { title: "MCP smoke page", slug: PAGE_SLUG } })
  );
  pageId = created.page?.id;
  check(
    "create_page with a valid draft token creates a DRAFT",
    !!pageId && created.page?.status === "Draft" && created.page?.slug === PAGE_SLUG,
    "id=" + pageId + " status=" + created.page?.status
  );
} catch (err) {
  check("create_page with a valid draft token creates a DRAFT", false, err.message.slice(0, 120));
}

if (pageId) {
  // The page read carries the draft token: the handler leaves GET open,
  // but the middleware session gate needs a Bearer <redacted> to pass a
  // website REST request through without a session (Dec 10, 2026, item 2).
  const viaRest = await rest("GET", "/api/website/pages/" + pageId, draftToken);
  check(
    "draft page exists over REST as a draft",
    viaRest.status === 200 && viaRest.json.page?.status === "Draft",
    "status=" + viaRest.status
  );
}

// ---- MCP: refused calls ----
const noTokenClient = await mcpClient(null);
const noToken = await callToolRefused(noTokenClient, "create_page", { title: "No token", slug: "/mcp-smoke-no-token-" + RUN });
check("create_page with no token is refused", noToken.refused && /token/i.test(noToken.text), noToken.text.slice(0, 120));

const wrongClient = await mcpClient("actus_mcp_this-token-does-not-exist");
const wrong = await callToolRefused(wrongClient, "create_page", { title: "Wrong token", slug: "/mcp-smoke-wrong-" + RUN });
check(
  "create_page with a wrong token is refused",
  wrong.refused && /unknown|invalid/i.test(wrong.text),
  wrong.text.slice(0, 120)
);

const seoClient = await mcpClient(seoToken);
const scope = await callToolRefused(seoClient, "create_page", { title: "Wrong scope", slug: "/mcp-smoke-scope-" + RUN });
check(
  "create_page with a seo-only token is refused for scope",
  scope.refused && /scope/i.test(scope.text),
  scope.text.slice(0, 120)
);

if (pageId) {
  const draftPublish = await callToolRefused(draftClient, "publish_page", { id: pageId });
  check(
    "publish_page with a draft-only token is refused",
    draftPublish.refused && /draft-only|publish/i.test(draftPublish.text),
    draftPublish.text.slice(0, 120)
  );
  const stillDraft = await rest("GET", "/api/website/pages/" + pageId, draftToken);
  check("refused publish left the page a draft", stillDraft.json.page?.status === "Draft", "status=" + stillDraft.json.page?.status);

  const pubClient = await mcpClient(pubToken);
  let published = null;
  try {
    published = textOf(await pubClient.callTool({ name: "publish_page", arguments: { id: pageId } }));
    check(
      "publish_page with a publish token succeeds",
      published.page?.status === "Published",
      "status=" + published.page?.status
    );
  } catch (err) {
    check("publish_page with a publish token succeeds", false, err.message.slice(0, 120));
  }
  await pubClient.close();
}

// ---- MCP: social draft and schedule with the social token ----
const socialClient = await mcpClient(socialToken);
let socialPostId = null;
let socialScheduledId = null;
try {
  const drafted = textOf(
    await socialClient.callTool({
      name: "draft_social_post",
      arguments: { text: "MCP smoke social post " + RUN, platform: "linkedin" },
    })
  );
  socialPostId = drafted.post?.id;
  check(
    "draft_social_post with a social token creates a DRAFT",
    !!socialPostId && drafted.post?.status === "Draft" && drafted.post?.platform === "LinkedIn",
    "id=" + socialPostId + " status=" + drafted.post?.status
  );
} catch (err) {
  check("draft_social_post with a social token creates a DRAFT", false, err.message.slice(0, 120));
}

const noSocialToken = await callToolRefused(noTokenClient, "draft_social_post", {
  text: "No token social post",
  platform: "linkedin",
});
check(
  "draft_social_post with no token is refused",
  noSocialToken.refused && /token/i.test(noSocialToken.text),
  noSocialToken.text.slice(0, 120)
);

const seoSocial = await callToolRefused(seoClient, "draft_social_post", {
  text: "Wrong scope social post",
  platform: "linkedin",
});
check(
  "draft_social_post with a seo-only token is refused for scope",
  seoSocial.refused && /scope/i.test(seoSocial.text),
  seoSocial.text.slice(0, 120)
);

if (socialPostId) {
  try {
    const scheduled = textOf(
      await socialClient.callTool({
        name: "schedule_social_post",
        arguments: { id: socialPostId, scheduledAt: SOCIAL_DATE },
      })
    );
    check(
      "schedule_social_post sets the date on the draft",
      scheduled.post?.status === "Scheduled" && scheduled.post?.scheduled === SOCIAL_DATE,
      "status=" + scheduled.post?.status + " scheduled=" + scheduled.post?.scheduled
    );
  } catch (err) {
    check("schedule_social_post sets the date on the draft", false, err.message.slice(0, 120));
  }
  try {
    const created = textOf(
      await socialClient.callTool({
        name: "schedule_social_post",
        arguments: { text: "MCP smoke scheduled post " + RUN, platform: "linkedin", scheduledAt: SOCIAL_DATE },
      })
    );
    socialScheduledId = created.post?.id;
    check(
      "schedule_social_post creates a new scheduled post",
      !!socialScheduledId && created.post?.status === "Scheduled" && created.post?.scheduled === SOCIAL_DATE,
      "id=" + socialScheduledId + " status=" + created.post?.status
    );
  } catch (err) {
    check("schedule_social_post creates a new scheduled post", false, err.message.slice(0, 120));
  }
  const past = await callToolRefused(socialClient, "schedule_social_post", {
    text: "Past social post",
    platform: "linkedin",
    scheduledAt: "2020-01-01",
  });
  check(
    "schedule_social_post in the past is refused",
    past.refused && /past/i.test(past.text),
    past.text.slice(0, 120)
  );
  const queued = textOf(await socialClient.callTool({ name: "list_social_posts", arguments: { status: "Scheduled" } }));
  check(
    "list_social_posts shows the scheduled posts",
    (queued.posts ?? []).some((p) => p.id === socialPostId) && (queued.posts ?? []).some((p) => p.id === socialScheduledId),
    (queued.posts ?? []).length + " scheduled"
  );
}
await socialClient.close();
await draftClient.close();
await noTokenClient.close();
await wrongClient.close();
await seoClient.close();

// ---- REST equivalents ----
const restNoToken = await rest("POST", "/api/website/pages", null, { title: "REST no token", slug: "/mcp-smoke-rest-no-" + RUN });
check("REST create page with no token is 401", restNoToken.status === 401, "status=" + restNoToken.status);
const restWrong = await rest("POST", "/api/website/pages", "actus_mcp_wrong", { title: "REST wrong", slug: "/mcp-smoke-rest-wrong-" + RUN });
check("REST create page with a wrong token is 401", restWrong.status === 401, "status=" + restWrong.status);

const restCreated = await rest("POST", "/api/website/pages", draftToken, { title: "REST smoke page", slug: REST_SLUG });
const restPageId = restCreated.json.page?.id;
check(
  "REST create page with a draft token creates a DRAFT",
  restCreated.status === 201 && restCreated.json.page?.status === "Draft",
  "status=" + restCreated.status
);

if (restPageId) {
  const restDraftPublish = await rest("POST", "/api/website/pages/" + restPageId + "/publish", draftToken);
  check("REST publish with a draft-only token is 403", restDraftPublish.status === 403, "status=" + restDraftPublish.status);
  const restPublished = await rest("POST", "/api/website/pages/" + restPageId + "/publish", pubToken);
  check(
    "REST publish with a publish token succeeds",
    restPublished.status === 200 && restPublished.json.page?.status === "Published",
    "status=" + restPublished.status
  );

  const seoUpdated = await rest("PUT", "/api/website/seo", draftToken, {
    target: restPageId,
    title: "REST smoke page | Test",
    keyphrase: "smoke test",
  });
  check("REST update SEO with a draft token succeeds", seoUpdated.status === 200 && seoUpdated.json.seo?.keyphrase === "smoke test", "status=" + seoUpdated.status);
  const seoRead = await rest("GET", "/api/website/seo?target=" + restPageId, draftToken);
  check("REST get SEO returns the update", seoRead.json.seo?.title === "REST smoke page | Test", "title=" + seoRead.json.seo?.title);
}

// REST media upload (base64 JSON form) + the file actually serves.
// Skipped when ACTUS_SKIP_MEDIA=1 (set by scripts/run-tests.mjs when
// no Supabase Storage is configured, e.g. in CI): the upload needs
// Storage, and everything else in this script needs only the database.
// The AI change log floor below drops by one in that case, since the
// upload contributes one log entry.
const SKIP_MEDIA = process.env.ACTUS_SKIP_MEDIA === "1";
let mediaId = null;
const mediaName = "mcp-smoke-" + RUN + ".png";
if (SKIP_MEDIA) {
  console.log("SKIPPED: REST media upload (ACTUS_SKIP_MEDIA=1; needs Supabase Storage).");
} else {
  const png1x1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const uploaded = await rest("POST", "/api/website/media", draftToken, {
    filename: mediaName,
    data: png1x1,
    alt: "Smoke test pixel",
  });
  mediaId = uploaded.json.media?.id;
  check(
    "REST media upload with a draft token succeeds",
    uploaded.status === 201 && typeof uploaded.json.media?.url === "string",
    "status=" + uploaded.status
  );
  if (uploaded.json.media?.url) {
    const served = await fetch(BASE + uploaded.json.media.url);
    check("uploaded file serves from /api/uploads", served.status === 200, "status=" + served.status);
  }
}

// ---- AI change log ----
// Read directly (see the header note): the change-log route is an
// admin-UI route with no Bearer <redacted> of its own, so it needs a session
// over HTTP. listAiChangeLog is exactly what its GET handler calls.
const entries = await listAiChangeLog(db);
const mine = entries.filter((e) => (e.target === pageId || e.target === restPageId || e.target === mediaId) && (e.connection ?? "").startsWith("check-mcp-write"));
// Five writes log entries with media, four without it (the upload is
// the one entry missing when ACTUS_SKIP_MEDIA=1).
check("AI change log records the test writes", mine.length >= (SKIP_MEDIA ? 4 : 5), mine.length + " entries for the test rows");
check(
  "AI change log names the connection and tool",
  mine.every((e) => e.connection && e.tool && e.when),
  mine.map((e) => e.tool).join(",")
);

// ---- Cleanup: delete test rows, the uploaded file, revoke the tokens ----
// Row deletes call the seed-rows/delete handler in-process (see the
// header note): the route has no Bearer <redacted> of its own, so it needs
// a session over HTTP. This runs the exact production delete code,
// including the audit entry, minus the middleware.
async function deleteRow(dbKey, rowId) {
  if (!rowId) return;
  const req = new Request("http://localhost/api/seed-rows/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dbKey, rowId }),
  });
  await deleteSeedRowRoute(req);
}
if (pageId) {
  await deleteRow("website:pages", pageId);
  await deleteRow("website:seo", "seo-" + pageId);
}
if (restPageId) {
  await deleteRow("website:pages", restPageId);
  await deleteRow("website:seo", "seo-" + restPageId);
}
if (mediaId) await deleteRow("website:media", mediaId);
if (socialPostId) await deleteRow("marketing:social-media", socialPostId);
if (socialScheduledId) await deleteRow("marketing:social-media", socialScheduledId);
try {
  await db.prepare("DELETE FROM social_connections WHERE id = ?").run(SOCIAL_CONN_ID);
} catch {
  // A leftover smoke connection row is harmless; the token is revoked below.
}
const uploadedPath = path.join(process.cwd(), "data", "uploads", mediaName);
try {
  if (fs.existsSync(uploadedPath)) fs.unlinkSync(uploadedPath);
} catch {
  // A leftover test pixel in data/uploads is harmless.
}
for (const id of [draftTokenId, pubTokenId, seoTokenId, socialTokenId]) {
  if (!id) continue;
  try {
    await revokeMcpToken(db, id);
    check("revoke token " + id.slice(0, 14) + "…", true);
  } catch (err) {
    check("revoke token " + id.slice(0, 14) + "…", false, err.message.slice(0, 120));
  }
}
const afterRevoke = await rest("POST", "/api/website/pages", draftToken, { title: "Revoked", slug: "/mcp-smoke-revoked-" + RUN });
check("a revoked token is refused (401)", afterRevoke.status === 401, "status=" + afterRevoke.status);

console.log(failures === 0 ? "MCP write check: all passed." : "MCP write check: " + failures + " failure(s).");
process.exit(failures === 0 ? 0 : 1);
