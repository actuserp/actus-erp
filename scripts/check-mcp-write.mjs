// Actus MCP write smoke test: exercises the website write tools over MCP
// and their REST equivalents, with real per-connection tokens.
//
// Flow: create a draft-only token, a publish token, and a seo-only token
// over REST; with the draft token, create a draft page over MCP and confirm
// it exists as a draft; the same call with no token and with a wrong token
// is refused; publish_page with the draft-only token is refused and with
// the publish token succeeds; a pages write with the seo-only token is
// refused for scope; then the same checks over the REST API, plus an SEO
// update and a media upload. Every write must appear in the AI change
// log. Cleans up after itself (revokes the tokens, deletes the test rows
// and the uploaded file).
//
// Usage: start the app first (start.bat, or PORT=3205 npm run dev), then:
//   ACTUS_URL=http://localhost:3205 node scripts/check-mcp-write.mjs
// Exits 0 when every check passes, 1 otherwise.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import fs from "node:fs";
import path from "node:path";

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

// ---- Tokens (created over the local-only management endpoint) ----
const draftTok = await rest("POST", "/api/website/tokens", null, {
  name: "check-mcp-write draft " + RUN,
  scopes: ["pages", "posts", "media", "seo"],
  canPublish: false,
});
check("create draft-only token over REST", draftTok.status === 201 && typeof draftTok.json.token?.token === "string", "status=" + draftTok.status);
const draftToken = draftTok.json.token?.token;
const draftTokenId = draftTok.json.token?.id;

const pubTok = await rest("POST", "/api/website/tokens", null, {
  name: "check-mcp-write publish " + RUN,
  scopes: ["pages", "posts", "media", "seo"],
  canPublish: true,
});
check("create publish token over REST", pubTok.status === 201 && typeof pubTok.json.token?.token === "string", "status=" + pubTok.status);
const pubToken = pubTok.json.token?.token;
const pubTokenId = pubTok.json.token?.id;

const seoTok = await rest("POST", "/api/website/tokens", null, {
  name: "check-mcp-write seo-only " + RUN,
  scopes: ["seo"],
  canPublish: false,
});
check("create seo-only token over REST", seoTok.status === 201 && typeof seoTok.json.token?.token === "string", "status=" + seoTok.status);
const seoToken = seoTok.json.token?.token;
const seoTokenId = seoTok.json.token?.id;

if (!draftToken || !pubToken || !seoToken) {
  console.log("MCP write check: could not create tokens, aborting.");
  process.exit(1);
}

// Tokens are listed without hashes, and the raw token is never returned.
const listed = await rest("GET", "/api/website/tokens");
check(
  "token list shows the 3 test tokens without a hash",
  listed.status === 200 &&
    (listed.json.tokens ?? []).filter((t) => (t.name ?? "").startsWith("check-mcp-write")).length === 3 &&
    JSON.stringify(listed.json).includes("hash") === false,
  "status=" + listed.status
);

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
  const viaRest = await rest("GET", "/api/website/pages/" + pageId);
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
  const stillDraft = await rest("GET", "/api/website/pages/" + pageId);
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
  const seoRead = await rest("GET", "/api/website/seo?target=" + restPageId);
  check("REST get SEO returns the update", seoRead.json.seo?.title === "REST smoke page | Test", "title=" + seoRead.json.seo?.title);
}

// REST media upload (base64 JSON form) + the file actually serves.
const png1x1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const mediaName = "mcp-smoke-" + RUN + ".png";
const uploaded = await rest("POST", "/api/website/media", draftToken, {
  filename: mediaName,
  data: png1x1,
  alt: "Smoke test pixel",
});
const mediaId = uploaded.json.media?.id;
check(
  "REST media upload with a draft token succeeds",
  uploaded.status === 201 && typeof uploaded.json.media?.url === "string",
  "status=" + uploaded.status
);
if (uploaded.json.media?.url) {
  const served = await fetch(BASE + uploaded.json.media.url);
  check("uploaded file serves from /api/uploads", served.status === 200, "status=" + served.status);
}

// ---- AI change log ----
const log = await rest("GET", "/api/website/ai-change-log");
const entries = log.json.log ?? [];
const mine = entries.filter((e) => (e.target === pageId || e.target === restPageId || e.target === mediaId) && (e.connection ?? "").startsWith("check-mcp-write"));
check("AI change log records the test writes", mine.length >= 5, mine.length + " entries for the test rows");
check(
  "AI change log names the connection and tool",
  mine.every((e) => e.connection && e.tool && e.when),
  mine.map((e) => e.tool).join(",")
);

// ---- Cleanup: delete test rows, the uploaded file, revoke the tokens ----
async function deleteRow(dbKey, rowId) {
  if (!rowId) return;
  await rest("POST", "/api/seed-rows/delete", null, { dbKey, rowId });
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
const uploadedPath = path.join(process.cwd(), "data", "uploads", mediaName);
try {
  if (fs.existsSync(uploadedPath)) fs.unlinkSync(uploadedPath);
} catch {
  // A leftover test pixel in data/uploads is harmless.
}
for (const id of [draftTokenId, pubTokenId, seoTokenId]) {
  if (!id) continue;
  const revoked = await rest("DELETE", "/api/website/tokens/" + id);
  check("revoke token " + id.slice(0, 14) + "…", revoked.status === 200, "status=" + revoked.status);
}
const afterRevoke = await rest("POST", "/api/website/pages", draftToken, { title: "Revoked", slug: "/mcp-smoke-revoked-" + RUN });
check("a revoked token is refused (401)", afterRevoke.status === 401, "status=" + afterRevoke.status);

console.log(failures === 0 ? "MCP write check: all passed." : "MCP write check: " + failures + " failure(s).");
process.exit(failures === 0 ? 0 : 1);
