// Actus MCP smoke test: talks to the MCP server like a real MCP client
// (initialize, list tools, call each read tool) and confirms the website
// and social write tools exist but refuse unauthenticated calls.
//
// Usage: start the app first (start.bat, or npm run dev), then:
//   node scripts/check-mcp.mjs
// Exits 0 when every check passes, 1 otherwise. No writes are made: it
// also confirms run_saved_search does NOT stamp the search's Last run,
// and that an unauthenticated create_page creates nothing.
//
// The saved-search check runs the first seeded report from
// seed-data/saved-searches.json through MCP. Its Last-run stamp check
// reads last_run straight from the database (ACTUS_SCRATCH_DATABASE_URL,
// passed by `npm test`): GET /api/saved-searches is session-gated since
// the Dec 9, 2026 auth migration, so an unauthenticated fetch 401s and
// cannot supply the before/after values. Without that variable the stamp
// check skips with a named note; the tool-run check still runs.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import fs from "node:fs";
import path from "node:path";
import { Client as PgClient } from "pg";

const BASE = process.env.ACTUS_URL ?? "http://localhost:3000";
const MCP_URL = BASE + "/api/mcp";

// How many times to retry the initial MCP connect, and how long to wait
// between attempts. A cold server start can fail the first connect and
// pass on rerun, so a single attempt is flaky.
const CONNECT_ATTEMPTS = 3;
const CONNECT_RETRY_MS = 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 5 business-data read tools + 6 website read tools + 2 social read
// tools + 7 website write tools + 2 social write tools.
const EXPECTED_READ_TOOLS = [
  "list_databases",
  "get_record",
  "list_records",
  "search_records",
  "run_saved_search",
  "list_pages",
  "get_page",
  "list_posts",
  "list_templates",
  "list_media",
  "get_seo",
  "list_social_connections",
  "list_social_posts",
];
const EXPECTED_WRITE_TOOLS = [
  "create_page",
  "update_page",
  "publish_page",
  "create_post",
  "update_post",
  "upload_media",
  "update_seo",
  "draft_social_post",
  "schedule_social_post",
];
const EXPECTED_TOOLS = [...EXPECTED_READ_TOOLS, ...EXPECTED_WRITE_TOOLS];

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

// Connect with retries. Each attempt uses a fresh Client + transport:
// reusing a Client after a failed connect is unsafe, because
// Protocol.connect throws "Already connected to a transport" if the
// previous transport has not finished closing yet. Throws the last
// error when every attempt fails.
async function connectClient() {
  let lastErr;
  for (let attempt = 1; attempt <= CONNECT_ATTEMPTS; attempt++) {
    const candidate = new Client({ name: "actus-mcp-check", version: "0.1.0" }, { capabilities: {} });
    try {
      await candidate.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), {
        requestInit: { headers: { Authorization: "Bearer " + (process.env.ACTUS_MCP_READ_TOKEN || "") } },
      }));
      return candidate;
    } catch (err) {
      lastErr = err;
      try {
        await candidate.close();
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

let client;
try {
  client = await connectClient();
  check("initialize + connect", true);
} catch (err) {
  console.log("FAIL initialize + connect — " + err.message);
  console.log("Is the app running on " + BASE + "? Start it first (start.bat, or npm run dev).");
  process.exit(1);
}

const { tools } = await client.listTools();
const names = tools.map((t) => t.name).sort();
check(
  "tools/list has the 13 read + 9 write tools",
  JSON.stringify(names) === JSON.stringify([...EXPECTED_TOOLS].sort()),
  "got: " + names.join(", ")
);
check(
  "website write tools are listed",
  EXPECTED_WRITE_TOOLS.every((n) => names.includes(n)),
  "missing: " + EXPECTED_WRITE_TOOLS.filter((n) => !names.includes(n)).join(", ")
);
const byName = new Map(tools.map((t) => [t.name, t]));
check(
  "read tools are marked read-only",
  EXPECTED_READ_TOOLS.every((n) => byName.get(n)?.annotations?.readOnlyHint === true),
  "not read-only: " + EXPECTED_READ_TOOLS.filter((n) => byName.get(n)?.annotations?.readOnlyHint !== true).join(", ")
);
check(
  "write tools are marked NOT read-only",
  EXPECTED_WRITE_TOOLS.every((n) => byName.get(n)?.annotations?.readOnlyHint === false),
  "wrongly read-only: " + EXPECTED_WRITE_TOOLS.filter((n) => byName.get(n)?.annotations?.readOnlyHint !== false).join(", ")
);

const dbs = textOf(await client.callTool({ name: "list_databases", arguments: {} }));
const dbKeys = (dbs.databases ?? []).map((d) => d.key);
check("list_databases returns databases incl. crm:deals", dbKeys.includes("crm:deals"), dbKeys.length + " databases");
check(
  "list_databases row counts are numbers",
  (dbs.databases ?? []).every((d) => typeof d.rowCount === "number" && d.rowCount >= 0),
  ""
);

const deals = textOf(await client.callTool({ name: "list_records", arguments: { dbKey: "crm:deals", limit: 3 } }));
check("list_records crm:deals returns rows", (deals.rows ?? []).length > 0 && deals.total > 0, "total=" + deals.total);
const firstDeal = deals.rows[0];
const one = textOf(await client.callTool({ name: "get_record", arguments: { dbKey: "crm:deals", id: firstDeal.id } }));
check(
  "get_record matches list_records",
  one.id === firstDeal.id && JSON.stringify(one.values) === JSON.stringify(firstDeal.values),
  "id=" + firstDeal.id
);

const found = textOf(await client.callTool({ name: "search_records", arguments: { query: "Nakatomi" } }));
check(
  "search_records finds Nakatomi",
  (found.matches ?? []).some((m) => JSON.stringify(m.values).includes("Nakatomi")),
  (found.matches ?? []).length + " matches"
);

// run_saved_search through MCP: run the first seeded report (the seed
// guarantees the id) and prove the run does not stamp its Last run.
// The stamp is read from the database, not the session-gated API list
// (see the header note).
const savedSeed = JSON.parse(fs.readFileSync(path.join(process.cwd(), "seed-data", "saved-searches.json"), "utf8"));
const firstReport = (savedSeed.reports ?? [])[0];
if (!firstReport) {
  check("run_saved_search (no seeded report in seed-data/saved-searches.json)", false, "nothing to run");
} else {
  async function readLastRun() {
    const url = process.env.ACTUS_SCRATCH_DATABASE_URL;
    if (!url) return undefined; // unknown: the stamp check skips with a note below
    const pg = new PgClient({ connectionString: url });
    await pg.connect();
    try {
      const { rows } = await pg.query("SELECT last_run FROM saved_searches WHERE id = $1", [firstReport.id]);
      return rows[0]?.last_run ?? null;
    } finally {
      await pg.end();
    }
  }
  const lastRunBefore = await readLastRun();
  let run = null;
  let runError = null;
  try {
    run = textOf(await client.callTool({ name: "run_saved_search", arguments: { id: firstReport.id } }));
  } catch (err) {
    runError = err;
  }
  check(
    "run_saved_search returns rows for " + firstReport.id,
    !!run && (run.rows ?? []).length >= 0 && typeof run.total === "number",
    run ? "total=" + run.total : String(runError?.message ?? runError).slice(0, 120)
  );
  const lastRunAfter = await readLastRun();
  if (lastRunBefore === undefined || lastRunAfter === undefined) {
    console.log(
      "SKIPPED: run_saved_search Last-run stamp check (ACTUS_SCRATCH_DATABASE_URL not set; " +
        "pass the scratch database URL to verify the read-only stamp)."
    );
  } else {
    check(
      "run_saved_search did NOT stamp Last run (read-only)",
      lastRunAfter === lastRunBefore,
      "before=" + lastRunBefore + " after=" + lastRunAfter
    );
  }
}

// Website read tools work without a token.
const pages = textOf(await client.callTool({ name: "list_pages", arguments: {} }));
check("list_pages works with a read token", (pages.pages ?? []).length >= 2, (pages.pages ?? []).length + " pages");
const home = (pages.pages ?? []).find((p) => p.slug === "home");
check("list_pages includes the seeded Home page as published", !!home && home.status === "Published", home ? home.id : "no home page");
if (home) {
  const got = textOf(await client.callTool({ name: "get_page", arguments: { id: home.id } }));
  check("get_page returns the Home page with a Puck body", got.page?.id === home.id && Array.isArray(got.page?.body?.content), "id=" + home.id);
  const seo = textOf(await client.callTool({ name: "get_seo", arguments: { target: home.id } }));
  check("get_seo returns the seeded Home SEO row", seo.seo?.exists === true && typeof seo.seo?.title === "string", "exists=" + seo.seo?.exists);
}
const templates = textOf(await client.callTool({ name: "list_templates", arguments: {} }));
check("list_templates returns templates", (templates.templates ?? []).length >= 1, (templates.templates ?? []).length + " templates");

// Social read tools work without a token.
const socialPosts = textOf(await client.callTool({ name: "list_social_posts", arguments: {} }));
check("list_social_posts works with a read token", (socialPosts.posts ?? []).length >= 8, (socialPosts.posts ?? []).length + " posts");
const socialConns = textOf(await client.callTool({ name: "list_social_connections", arguments: {} }));
check("list_social_connections works with a read token", Array.isArray(socialConns.connections), (socialConns.connections ?? []).length + " connections");

let writeResult = null;
let writeThrew = null;
try {
  writeResult = await client.callTool({ name: "create_record", arguments: { dbKey: "crm:deals", record: { id: "x" } } });
} catch (err) {
  writeThrew = err;
}
const refused = !!writeThrew || writeResult?.isError === true;
check(
  "write attempt (create_record) is refused",
  refused,
  writeThrew ? writeThrew.message.slice(0, 120) : JSON.stringify(writeResult?.content ?? []).slice(0, 120)
);
const dealsAfter = textOf(await client.callTool({ name: "list_records", arguments: { dbKey: "crm:deals", limit: 1 } }));
check("refused write created nothing (deals total unchanged)", dealsAfter.total === deals.total, "total=" + dealsAfter.total);

// A website write with NO token is refused, and creates nothing.
const pagesBefore = (pages.pages ?? []).length;
let noTokenResult = null;
let noTokenThrew = null;
try {
  noTokenResult = await client.callTool({
    name: "create_page",
    arguments: { title: "Should not exist", slug: "/should-not-exist" },
  });
} catch (err) {
  noTokenThrew = err;
}
const noTokenRefused = !!noTokenThrew || noTokenResult?.isError === true;
const noTokenText = noTokenThrew
  ? noTokenThrew.message
  : JSON.stringify(noTokenResult?.content ?? []);
check(
  "create_page with no token is refused",
  noTokenRefused && /token/i.test(noTokenText),
  noTokenText.slice(0, 120)
);
const pagesAfter = textOf(await client.callTool({ name: "list_pages", arguments: {} }));
check(
  "refused create_page created nothing",
  (pagesAfter.pages ?? []).length === pagesBefore,
  "before=" + pagesBefore + " after=" + (pagesAfter.pages ?? []).length
);

// A social draft with NO token is refused, and creates nothing.
const socialBefore = (socialPosts.posts ?? []).length;
let noSocialTokenResult = null;
let noSocialTokenThrew = null;
try {
  noSocialTokenResult = await client.callTool({
    name: "draft_social_post",
    arguments: { text: "Should not exist", platform: "linkedin" },
  });
} catch (err) {
  noSocialTokenThrew = err;
}
const noSocialTokenRefused = !!noSocialTokenThrew || noSocialTokenResult?.isError === true;
const noSocialTokenText = noSocialTokenThrew
  ? noSocialTokenThrew.message
  : JSON.stringify(noSocialTokenResult?.content ?? []);
check(
  "draft_social_post with no token is refused",
  noSocialTokenRefused && /token/i.test(noSocialTokenText),
  noSocialTokenText.slice(0, 120)
);
const socialAfter = textOf(await client.callTool({ name: "list_social_posts", arguments: {} }));
check(
  "refused draft_social_post created nothing",
  (socialAfter.posts ?? []).length === socialBefore,
  "before=" + socialBefore + " after=" + (socialAfter.posts ?? []).length
);

await client.close();
console.log(failures === 0 ? "MCP check: all passed." : "MCP check: " + failures + " failure(s).");
process.exit(failures === 0 ? 0 : 1);
