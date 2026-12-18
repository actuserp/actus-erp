// Actus end-to-end smoke run over HTTP (Dec 10, 2026, pre-public
// four, item 1). Runs against a live server (the scratch server
// scripts/run-tests.mjs starts, or any running install):
//   ACTUS_URL=http://localhost:3101 node scripts/check-smoke.mjs
// Exits 0 when every check passes, 1 otherwise.
//
// What it proves, without a browser and without signing in:
//   - the admin pages (/health, /audit, /backup, /usage, /ai, /constraints,
//     /settings/visibility) render;
//   - the admin APIs answer 401 without a session (the middleware
//     gate and the route-level admin check both fire);
//   - the login route is reachable and rejects an unknown email;
//   - the CSV export and the import preview/history endpoints are
//     gated (401) without a session;
//   - the social publish route is gated (401) without a session;
//   - the tick routes answer from the route, not the middleware: a
//     secret-less tick gets the route's 401 "unauthorized", which
//     proves the middleware exemption lets the scheduler's request
//     reach the route (only the secret runs it).
// A successful sign-in and the signed-in flows (backup download,
// restore, audit listing, import) need a real Supabase session, so
// they are covered by tests/smoke.test.mjs at the handler level and
// by live checks on the installer's machine, not here.
const BASE = process.env.ACTUS_URL ?? "http://localhost:3000";

let failures = 0;
function check(name, ok, detail = "") {
  console.log((ok ? "PASS " : "FAIL ") + name + (detail ? " — " + detail : ""));
  if (!ok) failures++;
}

async function get(path) {
  const res = await fetch(BASE + path, { signal: AbortSignal.timeout(10000) });
  return { status: res.status, text: await res.text() };
}

async function postJson(path, body) {
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  return { status: res.status, text: await res.text() };
}

function jsonOf(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// --- Admin pages render (they gate on the client via the API) ------------
// Every standalone page shows the left sidebar (Batch 3): the shell is
// server-rendered, so the sidebar links are in the HTML.
for (const page of ["/health", "/audit", "/backup", "/usage", "/ai", "/constraints", "/drive", "/settings/visibility", "/onboarding"]) {
  const { status, text } = await get(page);
  check(`page ${page} renders`, status === 200 && text.includes("<html"), `HTTP ${status}`);
  check(
    `page ${page} shows the sidebar`,
    status === 200 && text.includes('id="sidebar"') && text.includes('id="entitySwitcher"') && text.includes('id="moduleNav"') && text.includes('id="subSidebar"') && text.includes('id="sideBottom"'),
    `HTTP ${status}`
  );
}

// --- Admin APIs answer 401 without a session ------------------------------
for (const api of ["/api/health", "/api/backup", "/api/audit", "/api/ai/skills", "/api/ai/keys", "/api/ai/settings", "/api/ai/tasks", "/api/constraints", "/api/visibility", "/api/visibility?items=drive,ai,usage,backup,audit,health,constraints", "/api/drive", "/api/ai/widget-config", "/api/csv/history", "/api/csv?dbKey=projects:tasks", "/api/website/tokens"]) {
  const { status, text } = await get(api);
  const body = jsonOf(text);
  check(`GET ${api} is gated (401)`, status === 401 && body?.error === "Not signed in", `HTTP ${status}`);
}

const chat = await postJson("/api/ai/chat", { message: "Hello" });
check("POST /api/ai/chat is gated (401)", chat.status === 401, `HTTP ${chat.status}`);

const preview = await postJson("/api/csv/preview", { dbKey: "projects:tasks", csv: "Task\nX", mapping: { Task: "c0" } });
check("POST /api/csv/preview is gated (401)", preview.status === 401, `HTTP ${preview.status}`);

const restore = await postJson("/api/backup/restore", { backup: {}, preview: true });
check("POST /api/backup/restore is gated (401)", restore.status === 401, `HTTP ${restore.status}`);

const rollback = await postJson("/api/csv/rollback", { historyId: "imp-none" });
check("POST /api/csv/rollback is gated (401)", rollback.status === 401, `HTTP ${rollback.status}`);

const publish = await postJson("/api/social/publish/does-not-exist", {});
check("POST /api/social/publish/:rowId is gated (401)", publish.status === 401, `HTTP ${publish.status}`);

// --- Cron routes answer from the route, not the middleware ------------------
// A tick with no secret must be refused by the route's own CRON_SECRET
// check (error "unauthorized"), not by the middleware session gate
// (error "Not signed in"). That proves the middleware exemption works:
// the scheduler's request reaches the route, and only the secret runs it.
const socialTick = await get("/api/social/tick");
const socialTickBody = jsonOf(socialTick.text);
check(
  "GET /api/social/tick without a secret is refused by the route (401 unauthorized)",
  socialTick.status === 401 && socialTickBody?.error === "unauthorized",
  `HTTP ${socialTick.status}`
);
const autoTick = await postJson("/api/automations/tick", {});
const autoTickBody = jsonOf(autoTick.text);
check(
  "POST /api/automations/tick without a secret is refused by the route (401 unauthorized)",
  autoTick.status === 401 && autoTickBody?.error === "unauthorized",
  `HTTP ${autoTick.status}`
);

// --- Login route is reachable and rejects an unknown email ----------------
const login = await postJson("/api/auth/login", { email: "nobody@example.com", password: "wrong-password" });
const loginBody = jsonOf(login.text);
check(
  "POST /api/auth/login rejects an unknown email (401)",
  login.status === 401 && loginBody?.error === "Invalid email or password",
  `HTTP ${login.status}`
);

if (failures > 0) {
  console.error(`\ncheck-smoke: ${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\ncheck-smoke: all passed.");
