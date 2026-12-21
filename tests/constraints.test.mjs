// Constraint finder tests (Dec 10, 2026).
//
// Three layers:
//   1. No-database tests (always run): the rules engine over fixture
//      rows, the visibility rules over a fake ActusDb, and the
//      signed-out 401s for the two new API routes. Source assertions
//      pin the dashboard-section wiring and the /api/ai/chat seam in
//      place.
//   2. Live Postgres tests (skipped with a clear note when no
//      Postgres is reachable): the engine over the real seeded data
//      (the verdict must come from real rows, not fixtures), and the
//      visibility table round-trip on a migrated database.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const { analyzeConstraintInput, EMPTY_INPUT } = await import("../src/lib/constraints.ts");
const visibility = await import("../src/lib/visibility.ts");
const { GOVERNED_ITEMS, isItemVisible, listItemVisibility, setItemVisibility, listRoles, listVisibilityUsers } = visibility;

const AS_OF = "2026-12-10";

// --- Rules engine: pure, over fixture rows -----------------------------------

function supplyInput() {
  return {
    ...EMPTY_INPUT,
    deals: [
      { stage: "Proposal", value: 10000, next: "2026-12-12" },
      { stage: "Qualified", value: 5000, next: "2026-12-11" },
      { stage: "Contacted", value: 8000, next: "2026-12-09" },
      { stage: "New lead", value: 4000, next: "2026-12-15" },
    ],
    quotes: [
      { status: "Accepted", total: 10000 },
      { status: "Accepted", total: 5000 },
      { status: "Accepted", total: 8000 },
    ],
    orders: [
      { status: "In production", due: "2026-12-12", total: 10000 },
      { status: "Awaiting parts", due: "2026-12-20", total: 5000 },
      { status: "Delivered", due: "2026-12-05", total: 8000 },
    ],
    invoices: [
      { status: "Sent", due: "2026-12-03", owed: 5000 },
      { status: "Paid", due: "2026-12-08", owed: 0 },
    ],
    tickets: [
      { status: "Open", priority: "High", due: "2026-12-07" },
      { status: "Resolved", priority: "Low", due: "2026-12-06" },
    ],
    tasks: [{ status: "In progress", due: "2026-12-08" }],
    // F1: high confidence needs every material input reported
    // current. Capacity and jobs read fine and empty (confirmed
    // empty), the rest updated on the as-of date.
    sourceStatus: [
      { source: "deals", status: "ok", count: 4, lastUpdated: AS_OF, detail: "ok" },
      { source: "quotes", status: "ok", count: 3, lastUpdated: AS_OF, detail: "ok" },
      { source: "orders", status: "ok", count: 3, lastUpdated: AS_OF, detail: "ok" },
      { source: "invoices", status: "ok", count: 2, lastUpdated: AS_OF, detail: "ok" },
      { source: "tickets", status: "ok", count: 2, lastUpdated: AS_OF, detail: "ok" },
      { source: "tasks", status: "ok", count: 1, lastUpdated: AS_OF, detail: "ok" },
      { source: "capacity", status: "ok", count: 0, lastUpdated: "", detail: "empty" },
      { source: "jobs", status: "ok", count: 0, lastUpdated: "", detail: "empty" },
    ],
  };
}

function demandInput() {
  return {
    ...EMPTY_INPUT,
    deals: [{ stage: "New lead", value: 3000, next: "2026-12-12" }],
    quotes: [
      { status: "Accepted", total: 3000 },
      { status: "Declined", total: 4000 },
      { status: "Declined", total: 5000 },
      { status: "Declined", total: 6000 },
    ],
    orders: [{ status: "Delivered", due: "2026-12-05", total: 3000 }],
    invoices: [{ status: "Paid", due: "2026-12-08", owed: 0 }],
    tickets: [{ status: "Resolved", priority: "Low", due: "2026-12-06" }],
    tasks: [{ status: "Done", due: "2026-12-05" }],
  };
}

test("supply verdict: a backlog the business cannot serve names supply", () => {
  const a = analyzeConstraintInput(supplyInput(), AS_OF);
  assert.equal(a.verdict, "supply");
  assert.equal(a.confidence, "high");
  assert.ok(a.signals.some((s) => s.id === "awaiting-parts"));
  assert.ok(a.signals.some((s) => s.id === "overdue-invoices"));
  assert.ok(a.signals.some((s) => s.id === "overdue-tickets"));
  assert.equal(a.bottleneck?.stage, "support");
  assert.ok(a.prescriptions.some((p) => p.title === "Raise prices first and fastest"));
  assert.ok(a.prescriptions.some((p) => p.title === "Clear the oldest high-priority tickets first"));
});

test("demand verdict: a thin pipeline and low acceptance names demand", () => {
  const a = analyzeConstraintInput(demandInput(), AS_OF);
  assert.equal(a.verdict, "demand");
  assert.ok(a.signals.some((s) => s.id === "thin-pipeline"));
  assert.ok(a.signals.some((s) => s.id === "low-conversion"));
  assert.equal(a.bottleneck?.stage, "lead-gen");
  assert.ok(a.prescriptions.some((p) => p.title === "Fix the funnel leak first"));
  // A low close rate must not prescribe raising prices: fix sales first.
  assert.ok(!a.prescriptions.some((p) => p.title.startsWith("Raise price to afford")));
});

test("demand verdict with a healthy close rate may prescribe raising prices", () => {
  const input = demandInput();
  input.quotes = [
    { status: "Accepted", total: 3000 },
    { status: "Accepted", total: 4000 },
    { status: "Accepted", total: 5000 },
    { status: "Declined", total: 6000 },
  ];
  const a = analyzeConstraintInput(input, AS_OF);
  assert.equal(a.verdict, "demand");
  assert.ok(a.prescriptions.some((p) => p.title === "Raise price to afford the cost of acquiring customers"));
});

test("insufficient verdict: empty data says so instead of inventing a constraint", () => {
  const a = analyzeConstraintInput(EMPTY_INPUT, AS_OF);
  assert.equal(a.verdict, "insufficient");
  assert.equal(a.confidence, "low");
  assert.equal(a.signals.length, 0);
  assert.equal(a.bottleneck, null);
  assert.ok(a.prescriptions.some((p) => p.title === "Get the numbers in first"));
  assert.match(a.verdictReason, /does not show a clear constraint/);
});

test("mixed verdict: signals pointing both ways read mixed", () => {
  // Supply and demand scores land within two points of each other:
  // tied evidence reads mixed and names no bottleneck (Batch B).
  const input = {
    ...EMPTY_INPUT,
    deals: [{ stage: "New lead", value: 3000, next: "2026-12-05" }],
    quotes: [
      { status: "Accepted", total: 3000 },
      { status: "Accepted", total: 4000 },
    ],
    orders: [
      { status: "Awaiting parts", due: "2026-12-20", total: 3000 },
      { status: "Delivered", due: "2026-12-05", total: 4000 },
    ],
    invoices: [{ status: "Sent", due: "2026-12-03", owed: 3000 }],
    tickets: [{ status: "Resolved", priority: "Low", due: "2026-12-06" }],
    tasks: [{ status: "Done", due: "2026-12-05" }],
  };
  const a = analyzeConstraintInput(input, AS_OF);
  assert.equal(a.verdict, "mixed");
  assert.equal(a.bottleneck, null);
  assert.match(a.verdictReason, /evidence is mixed/);
});

test("idle capacity names demand when nothing is in production", () => {
  const input = {
    ...EMPTY_INPUT,
    deals: [
      { stage: "Proposal", value: 10000, next: "2026-12-12" },
      { stage: "Qualified", value: 5000, next: "2026-12-11" },
      { stage: "Contacted", value: 8000, next: "2026-12-15" },
      { stage: "New lead", value: 4000, next: "2026-12-16" },
    ],
    quotes: [{ status: "Accepted", total: 10000 }],
    orders: [{ status: "Delivered", due: "2026-12-05", total: 10000 }],
    invoices: [{ status: "Paid", due: "2026-12-08", owed: 0 }],
    tickets: [],
    tasks: [],
  };
  const a = analyzeConstraintInput(input, AS_OF);
  assert.equal(a.verdict, "demand");
  assert.ok(a.signals.some((s) => s.id === "idle-capacity"));
});

test("funnel stages measure every source, and coverage counts the rows", () => {
  const a = analyzeConstraintInput(supplyInput(), AS_OF);
  assert.deepEqual(
    a.funnel.map((f) => f.stage),
    ["lead-gen", "conversion", "fulfilment", "collection", "support"]
  );
  assert.deepEqual(a.coverage, { deals: 4, quotes: 3, orders: 3, invoices: 2, tickets: 2, tasks: 1 });
  assert.equal(a.measuredAt, AS_OF);
});

// --- Visibility rules: fake ActusDb ------------------------------------------

// Minimal in-memory ActusDb for the visibility table: prepare() matches
// the SQL the lib sends and answers from an array of rows.
function visibilityDb(initial = []) {
  const rows = initial.map((r) => ({ ...r }));
  return {
    rows,
    prepare(sql) {
      if (sql.includes("SELECT 1 FROM page_visibility")) {
        return { all: async () => [{ "1": 1 }], get: async () => ({ "1": 1 }), run: async () => ({ changes: 0 }) };
      }
      if (sql.startsWith("SELECT item_key, subject_type, subject_id, visible FROM page_visibility")) {
        return {
          all: async (...params) => rows.filter((r) => r.entity_id === params[0] && r.item_key === params[1]),
          get: async () => undefined,
          run: async () => ({ changes: 0 }),
        };
      }
      if (sql.startsWith("INSERT INTO page_visibility")) {
        return {
          all: async () => [],
          get: async () => undefined,
          run: async (...params) => {
            const [entity_id, item_key, subject_type, subject_id, visible] = params;
            const existing = rows.find(
              (r) => r.entity_id === entity_id && r.item_key === item_key && r.subject_type === subject_type && r.subject_id === subject_id
            );
            if (existing) existing.visible = visible;
            else rows.push({ entity_id, item_key, subject_type, subject_id, visible });
            return { changes: 1 };
          },
        };
      }
      if (sql.includes("SELECT cols FROM seed_dbs")) {
        return {
          all: async () => [],
          get: async () => undefined,
          run: async () => ({ changes: 0 }),
        };
      }
      if (sql.includes("FROM seed_rows WHERE db_key")) {
        return {
          all: async () => [],
          get: async () => undefined,
          run: async () => ({ changes: 0 }),
        };
      }
      throw new Error("unexpected SQL in fake db: " + sql);
    },
    exec: async () => {},
    query: async () => ({ rows: [], rowCount: 0 }),
  };
}

test("visibility: no row means visible, for any role and any user", async () => {
  const db = visibilityDb();
  assert.equal(await isItemVisible(db, "Entity 1", "constraints", "Viewer", "u6"), true);
  assert.equal(await isItemVisible(db, "Entity 1", "constraints", "Staff", "u3"), true);
});

test("visibility: a role row hides the page for that role only", async () => {
  const db = visibilityDb([
    { entity_id: "Entity 1", item_key: "constraints", subject_type: "role", subject_id: "Viewer", visible: 0 },
  ]);
  assert.equal(await isItemVisible(db, "Entity 1", "constraints", "Viewer", "u6"), false);
  assert.equal(await isItemVisible(db, "Entity 1", "constraints", "Staff", "u3"), true);
});

test("visibility: an explicit user row wins over the role row", async () => {
  const db = visibilityDb([
    { entity_id: "Entity 1", item_key: "constraints", subject_type: "role", subject_id: "Viewer", visible: 0 },
    { entity_id: "Entity 1", item_key: "constraints", subject_type: "user", subject_id: "u6", visible: 1 },
  ]);
  assert.equal(await isItemVisible(db, "Entity 1", "constraints", "Viewer", "u6"), true);
  assert.equal(await isItemVisible(db, "Entity 1", "constraints", "Viewer", "u9"), false);
});

test("visibility: an unknown page is never hidden", async () => {
  const db = visibilityDb([
    { entity_id: "Entity 1", item_key: "constraints", subject_type: "role", subject_id: "Viewer", visible: 0 },
  ]);
  assert.equal(await isItemVisible(db, "Entity 1", "not-a-page", "Viewer", "u6"), true);
});

test("visibility: setItemVisibility upserts and lists back", async () => {
  const db = visibilityDb();
  await setItemVisibility(db, "Entity 1", "constraints", "role", "Viewer", false, "Demo Admin");
  assert.equal(await isItemVisible(db, "Entity 1", "constraints", "Viewer", "u6"), false);
  await setItemVisibility(db, "Entity 1", "constraints", "role", "Viewer", true, "Demo Admin");
  assert.equal(await isItemVisible(db, "Entity 1", "constraints", "Viewer", "u6"), true);
  const rows = await listItemVisibility(db, "Entity 1", "constraints");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].visible, true);
});

test("visibility: setting an unknown page or an empty subject fails", async () => {
  const db = visibilityDb();
  await assert.rejects(() => setItemVisibility(db, "Entity 1", "not-a-page", "role", "Viewer", false, "Demo Admin"), /Unknown page/);
  await assert.rejects(() => setItemVisibility(db, "Entity 1", "constraints", "role", "", false, "Demo Admin"), /Pick a role/);
});

test("visibility: roles and users fall back when the seed databases are missing", async () => {
  const db = visibilityDb();
  assert.deepEqual(await listRoles(db), ["Admin", "Manager", "Staff", "Viewer"]);
  assert.deepEqual(await listVisibilityUsers(db), []);
});

test("visibility: seven pages are governed, Constraints first (Batch 3)", () => {
  assert.deepEqual(
    GOVERNED_ITEMS.map((g) => g.key),
    ["constraints", "ai", "drive", "usage", "backup", "audit", "health"]
  );
});

// --- Route gating: signed-out callers get 401 --------------------------------

async function jsonBody(res) {
  return res.json().catch(() => null);
}

test("GET /api/constraints is session-gated: signed-out callers get 401", async () => {
  const { GET } = await import("../src/app/api/constraints/route.ts");
  const res = await GET(new Request("http://localhost/api/constraints"));
  assert.equal(res.status, 401);
  assert.equal((await jsonBody(res))?.error, "Not signed in");
});

test("GET /api/visibility is session-gated: signed-out callers get 401", async () => {
  const { GET } = await import("../src/app/api/visibility/route.ts");
  const res = await GET(new Request("http://localhost/api/visibility?item=constraints"));
  assert.equal(res.status, 401);
  assert.equal((await jsonBody(res))?.error, "Not signed in");
});

test("POST /api/visibility is session-gated: signed-out callers get 401", async () => {
  const { POST } = await import("../src/app/api/visibility/route.ts");
  const res = await POST(
    new Request("http://localhost/api/visibility", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ item: "constraints", subjectType: "role", subjectId: "Viewer", visible: false }),
    })
  );
  assert.equal(res.status, 401);
  assert.equal((await jsonBody(res))?.error, "Not signed in");
});

// --- Source assertions: wiring and seam --------------------------------------

test("source: the Constraint finder tab in the dashboards section opens /constraints", () => {
  const src = fs.readFileSync(path.join(root, "src", "app", "erp", "crm-app.js"), "utf8");
  assert.ok(src.includes('dbKey === "reporting:constraint-finder"'), "renderSubPage has no constraint-finder case");
  assert.ok(src.includes('window.location.href = "/constraints"'), "the tab does not navigate to /constraints");
  assert.ok(
    src.includes("/api/visibility?items=drive,ai,usage,backup,audit,health,constraints"),
    "the app never fetches the batch tab visibility"
  );
  assert.ok(src.includes("CONSTRAINTS_VISIBLE"), "the sidebar filter has no visibility flag");
});

test("source: the chat panel talks to the AI section seam, POST /api/ai/chat", () => {
  const src = fs.readFileSync(path.join(root, "src", "app", "constraints", "page.tsx"), "utf8");
  assert.ok(src.includes('guardedFetch("/api/ai/chat"'), "the chat panel does not call /api/ai/chat");
  assert.ok(src.includes("does not know"), "the panel never says the chatbot says it does not know");
  assert.ok(!src.includes("Goldratt"), "user-facing copy names Goldratt");
  assert.ok(!src.includes("The Goal"), "user-facing copy names The Goal");
});

test("source: migration 0007 creates the page_visibility table", () => {
  const sql = fs.readFileSync(path.join(root, "supabase", "migrations", "0007_constraint_visibility.sql"), "utf8");
  assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS page_visibility"), "migration does not create page_visibility");
  assert.ok(sql.includes("PRIMARY KEY (entity_id, item_key, subject_type, subject_id)"), "migration has no composite key");
});

test("source: the backup export carries page_visibility and tolerates a missing table", () => {
  const src = fs.readFileSync(path.join(root, "src", "lib", "backup.ts"), "utf8");
  assert.ok(src.includes("page_visibility: {"), "BACKUP_TABLES has no page_visibility entry");
  assert.ok(src.includes('table === "page_visibility"'), "the missing-table tolerance does not cover page_visibility");
});

test("source: no em dashes in the new user-facing copy", () => {
  for (const rel of [
    "src/app/constraints/page.tsx",
    "src/app/settings/visibility/page.tsx",
    "src/lib/constraints.ts",
    "src/lib/visibility.ts",
  ]) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    assert.ok(!src.includes("—"), `${rel} contains an em dash`);
    assert.ok(!src.includes("–"), `${rel} contains an en dash`);
  }
});

// --- Live Postgres tests -------------------------------------------------------

import { applyMigrations, createScratchDb, findLivePostgres, scratchDbUrl } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
if (!live) {
  console.log(
    "constraints: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; live constraint tests skipped."
  );
}

const dbName = live ? await createScratchDb(admin, "actus_constraints_test") : null;
let liveDb = null;
let closeDb = null;

if (live) {
  const scratchUrl = scratchDbUrl(adminUrl, dbName);
  process.env.DATABASE_URL = scratchUrl;
  await applyMigrations(scratchUrl, (msg) => console.log("constraints: " + msg));
  const dbMod = await import("../src/lib/db.ts");
  liveDb = dbMod.getDb();
  closeDb = dbMod.closeDb;
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(liveDb);
  await closeDb();
  liveDb = dbMod.getDb();
}

test.after(async () => {
  if (!live) return;
  if (closeDb) await closeDb();
  await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  await admin.end();
});

const liveTest = live ? test : test.skip;

liveTest("live engine over the seeded data names supply from real rows", async () => {
  const { analyzeConstraints, loadConstraintInput } = await import("../src/lib/constraints.ts");
  const input = await loadConstraintInput(liveDb, "Entity 1");
  // Seeded totals are seed.json plus the two shipped demo verticals
  // (agency and restaurants), which add 5 quotes and 10 tasks. Orders,
  // invoices, and tickets get no vertical rows.
  assert.equal(input.quotes.length, 14, "seeded quotes (9 base + 5 vertical)");
  assert.equal(input.orders.length, 6, "seeded orders");
  assert.equal(input.invoices.length, 6, "seeded invoices");
  assert.equal(input.tickets.length, 8, "seeded tickets");
  assert.equal(input.tasks.length, 22, "seeded tasks (12 base + 10 vertical)");
  assert.ok(input.deals.length >= 19, "seeded open deals");
  const a = await analyzeConstraints(liveDb, "Entity 1");
  assert.equal(a.verdict, "supply", a.verdictReason);
  assert.ok(a.signals.some((s) => s.id === "overdue-invoices"), "overdue invoice signal");
  assert.ok(a.signals.some((s) => s.id === "overdue-tickets"), "overdue ticket signal");
  assert.ok(a.bottleneck, "a bottleneck is named");
  assert.ok(a.prescriptions.length > 0, "prescriptions exist");
});

liveTest("live visibility round-trip on a migrated database", async () => {
  assert.equal(await isItemVisible(liveDb, "Entity 1", "constraints", "Viewer", "u6"), true);
  await setItemVisibility(liveDb, "Entity 1", "constraints", "role", "Viewer", false, "Demo Admin");
  assert.equal(await isItemVisible(liveDb, "Entity 1", "constraints", "Viewer", "u6"), false);
  assert.equal(await isItemVisible(liveDb, "Entity 1", "constraints", "Staff", "u3"), true);
  await setItemVisibility(liveDb, "Entity 1", "constraints", "user", "u6", true, "Demo Admin");
  assert.equal(await isItemVisible(liveDb, "Entity 1", "constraints", "Viewer", "u6"), true);
  const roles = await listRoles(liveDb);
  assert.ok(roles.includes("Admin") && roles.includes("Viewer"), "roles come from the seed database: " + roles.join(", "));
  const users = await listVisibilityUsers(liveDb);
  assert.ok(users.some((u) => u.id === "u1" && u.role === "Admin"), "users come from users:users");
});
