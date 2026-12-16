// Codex PR #40-#45 triage fixes (Dec 16, 2026): findings 1, 2, 6,
// 7, 8, 13, 14. Unit tests run everywhere; the database-backed
// tests follow the audit-batch pattern and skip without a live
// Postgres (CI sets ACTUS_REQUIRE_POSTGRES=1, so they run there).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

// --- Finding 8: local-secret reads .env too, never rotates ----------

const { ensureLocalWidgetSecret } = await import("../scripts/local-secret.mjs");
const VALID = "a".repeat(48);

test("8: a valid key in .env is present, not rotated into .env.local", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "actus-secret-env-"));
  fs.writeFileSync(path.join(dir, ".env"), `DATABASE_URL=x\nACTUS_WIDGET_SIGNING_SECRET=${VALID}\n`);
  const env = {};
  assert.equal(ensureLocalWidgetSecret(dir, env).status, "present");
  assert.equal(env.ACTUS_WIDGET_SIGNING_SECRET, VALID);
  assert.equal(fs.existsSync(path.join(dir, ".env.local")), false, "no new key written");
  // Production local install with only .env: present, not skipped.
  const envProd = { NODE_ENV: "production" };
  assert.equal(ensureLocalWidgetSecret(dir, envProd).status, "present");
  assert.equal(envProd.ACTUS_WIDGET_SIGNING_SECRET, VALID);
});

test("8: placeholder in .env.local does not shadow or rotate a valid .env key", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "actus-secret-shadow-"));
  fs.writeFileSync(path.join(dir, ".env"), `ACTUS_WIDGET_SIGNING_SECRET="${VALID}"\n`);
  fs.writeFileSync(
    path.join(dir, ".env.local"),
    "KEEP_ME=1\nACTUS_WIDGET_SIGNING_SECRET=paste-your-secret-here\n"
  );
  const env = {};
  assert.equal(ensureLocalWidgetSecret(dir, env).status, "present");
  assert.equal(env.ACTUS_WIDGET_SIGNING_SECRET, VALID, "the valid key survives");
  const local = fs.readFileSync(path.join(dir, ".env.local"), "utf8");
  assert.match(local, /KEEP_ME=1/, "other lines kept");
  assert.doesNotMatch(local, /ACTUS_WIDGET_SIGNING_SECRET/, "placeholder line dropped");
});

test("8: no usable key anywhere still generates into .env.local once", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "actus-secret-gen-"));
  fs.writeFileSync(path.join(dir, ".env"), "ACTUS_WIDGET_SIGNING_SECRET=short\n");
  const env = {};
  assert.equal(ensureLocalWidgetSecret(dir, env).status, "generated");
  assert.ok(env.ACTUS_WIDGET_SIGNING_SECRET.length >= 32);
  const env2 = {};
  assert.equal(ensureLocalWidgetSecret(dir, env2).status, "present");
  assert.equal(env2.ACTUS_WIDGET_SIGNING_SECRET, env.ACTUS_WIDGET_SIGNING_SECRET);
});

// --- Finding 6: widget form saves serialize --------------------------

const { WIDGET_RUNTIME_SCRIPT } = await import("../src/lib/widget-runtime.ts");
// vm-realm arrays fail deepStrictEqual on prototypes; copy locally.
const titles = (a) => Array.from(a, (e) => e.title);

function runRuntime() {
  const sent = [];
  let handler = null;
  const parent = { postMessage: (msg) => sent.push(msg) };
  const context = {
    console,
    URL,
    parent,
    window: {
      __WIDGET_BLOCKS__: [],
      __WIDGET_PERMISSIONS__: ["data:write-own"],
      addEventListener: (type, fn) => { if (type === "message") handler = fn; },
    },
    document: {
      querySelectorAll: () => [],
      getElementById: () => null,
    },
  };
  context.window.parent = parent;
  vm.createContext(context);
  vm.runInContext(WIDGET_RUNTIME_SCRIPT, context);
  const reply = (req, ok, error) =>
    handler({ source: parent, data: { widgetReply: true, type: "data-set", req, ok, error } });
  return { context, sent, reply };
}

test("6: two saves before the first reply both land, in order", () => {
  const { context, sent, reply } = runRuntime();
  context.saveEntries({ title: "First" }, null, null);
  context.saveEntries({ title: "Second" }, null, null);
  const sets = () => sent.filter((m) => m.type === "data-set");
  assert.equal(sets().length, 1, "second save waits for the first reply");
  assert.deepEqual(titles(sets()[0].value), ["First"]);
  reply(sets()[0].req, true);
  assert.equal(sets().length, 2, "second save dispatched after confirmation");
  assert.deepEqual(
    titles(sets()[1].value),
    ["Second", "First"],
    "replacement list includes the confirmed first entry"
  );
  reply(sets()[1].req, true);
  assert.deepEqual(titles(context.entries), ["Second", "First"]);
});

test("6: a failed save does not block or poison the queued save", () => {
  const { context, sent, reply } = runRuntime();
  context.saveEntries({ title: "Lost" }, null, null);
  context.saveEntries({ title: "Kept" }, null, null);
  const sets = () => sent.filter((m) => m.type === "data-set");
  reply(sets()[0].req, false, "nope");
  assert.equal(sets().length, 2, "queued save still dispatched");
  assert.deepEqual(titles(sets()[1].value), ["Kept"], "failed entry not carried");
  reply(sets()[1].req, true);
  assert.deepEqual(titles(context.entries), ["Kept"]);
});

// --- Findings 1, 2, 7, 13, 14: source guards -------------------------
// The behavioral versions are the live tests below; these pin the
// exact shapes so a refactor cannot quietly drop a guard.

test("1: widget management authorizes against the stored scope", () => {
  const route = read("src/app/api/widgets/route.ts");
  assert.match(route, /findWidgetInstallById\(db, entity, installId\)/);
  assert.match(route, /\(storedScope \?\? scope\) === "business"/);
  assert.equal(
    (route.match(/canManageBusiness: manage/g) || []).length,
    4,
    "enable/disable, update, uninstall, and save-to-my-library all pass the role"
  );
  const widgets = read("src/lib/widgets.ts");
  assert.equal(
    (widgets.match(/assertCanManageInstall\(row, ownerEmail,/g) || []).length,
    3,
    "setWidgetEnabled, uninstallWidget, updateWidget all re-check the stored row"
  );
});

test("2: every jsonb array-index parameter is cast to int", () => {
  const mcp = read("src/lib/mcp-tools.ts");
  assert.doesNotMatch(mcp, /->> \?(?:::int)?(?!\))/, "no uncast index parameter");
  assert.equal((mcp.match(/->> \(\?::int\)/g) || []).length, 5);
});

test("7: Stripe audit runs on the outer handle, not the transaction client", () => {
  const stripe = read("src/lib/stripe-payments.ts");
  assert.match(stripe, /const outerDb = db;/);
  assert.match(stripe, /logStripePayment\(outerDb,/);
  assert.doesNotMatch(stripe, /logStripePayment\(db,/);
});

test("13+14: search prefilter covers owner indices and custom markers", () => {
  const mcp = read("src/lib/mcp-tools.ts");
  assert.match(mcp, /data::jsonb ->> 'owner' IN \(/);
  assert.equal(
    (mcp.match(/customMarkerClause \+/g) || []).length,
    2,
    "candidate query and custom-values fetch both check custom_values markers"
  );
  assert.match(mcp, /cvm\.value LIKE \?/);
});

// --- Live Postgres ----------------------------------------------------

import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
if (!live) console.log("codex-pr40-45: no live Postgres reachable; live tests skipped.");

let scratchDbName = null;
let db = null;
let dbMod = null;

async function colsFor(key) {
  const row = await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(key);
  return JSON.parse(row.cols);
}
async function insertRow(key, id, values) {
  const cols = await colsFor(key);
  const cells = [id, ...cols.map(() => "")];
  for (const [label, value] of Object.entries(values)) {
    const idx = cols.findIndex((c) => c[0] === label);
    assert.ok(idx >= 0, key + " has column " + label);
    cells[idx + 1] = value;
  }
  const pos = await db.prepare("SELECT COALESCE(MAX(position), -1) + 1 AS p FROM seed_rows WHERE db_key = ?").get(key);
  await db
    .prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?) ON CONFLICT (db_key, id) DO UPDATE SET cells = EXCLUDED.cells")
    .run(key, id, JSON.stringify(cells), pos.p);
  return cells;
}
async function insertCells(key, id, cells) {
  const pos = await db.prepare("SELECT COALESCE(MAX(position), -1) + 1 AS p FROM seed_rows WHERE db_key = ?").get(key);
  await db
    .prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?) ON CONFLICT (db_key, id) DO UPDATE SET cells = EXCLUDED.cells")
    .run(key, id, JSON.stringify(cells), pos.p);
}

if (live) {
  const scratch = await setupMigratedScratchDb(found.admin, found.url, "actus_codex4045", (m) =>
    console.log("codex4045: " + m)
  );
  scratchDbName = scratch.dbName;
  process.env.DATABASE_URL = scratch.url;
  dbMod = await import("../src/lib/db.ts");
  db = dbMod.getDb();
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(db);
}

test("1 live: non-manager cannot disable, update, or uninstall a business install by id", { skip: !live }, async () => {
  const widgets = await import("../src/lib/widgets.ts");
  await db.prepare(
    "INSERT INTO widget_installs (id, entity, slug, version, scope, owner_email, enabled, tab_id, installed_by, installed_at, updated_at) " +
      "VALUES (?, 'Entity 1', 'codex4045-widget', '1.0.0', 'business', '', 1, '', 'Owner', '', '') " +
      "ON CONFLICT (id) DO NOTHING"
  ).run("winstall-codex4045");
  const staff = { canManageBusiness: false };
  // The bypass shape: client scope "user", business installId.
  await assert.rejects(
    widgets.setWidgetEnabled(db, "Entity 1", "", "user", "staff@example.com", false, "Staff", "winstall-codex4045", staff),
    /Admin or Manager only/
  );
  await assert.rejects(
    widgets.updateWidget(db, "Entity 1", "", "user", "staff@example.com", "Staff", {
      installId: "winstall-codex4045", canManageBusiness: false,
    }),
    /Admin or Manager only/
  );
  await assert.rejects(
    widgets.uninstallWidget(db, "Entity 1", "", "user", "staff@example.com", {
      deleteData: true, installId: "winstall-codex4045", canManageBusiness: false,
    }, "Staff"),
    /Admin or Manager only/
  );
  const row = await db.prepare("SELECT enabled FROM widget_installs WHERE id = ?").get("winstall-codex4045");
  assert.equal(Number(row.enabled), 1, "install untouched by the refused actions");
  // A manager still can, whatever scope the client sent.
  const disabled = await widgets.setWidgetEnabled(
    db, "Entity 1", "", "user", "boss@example.com", false, "Boss", "winstall-codex4045",
    { canManageBusiness: true }
  );
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.scope, "business");
});

test("2 live: Entity 2 journal lines stay out of Entity 1 search and counts", { skip: !live }, async () => {
  const mcp = await import("../src/lib/mcp-tools.ts");
  const scope1 = { entity: "Entity 1", caller: { name: "Tester", role: "Admin", entities: ["Entity 1"] } };
  const scope2 = { entity: "Entity 2", caller: { name: "Tester", role: "Admin", entities: ["Entity 2"] } };
  const linesCount = async (scope) =>
    (await mcp.listDatabases(db, scope)).find((d) => d.key === "accounting:journal-lines").rowCount;
  const before1 = await linesCount(scope1);
  const before2 = await linesCount(scope2);
  await insertCells("accounting:journal-entries", "je-codex4045",
    ["je-codex4045", "JE-9999", "2026-12-16", "Zqxwvut entry", "Entity 2"]);
  await insertCells("accounting:journal-lines", "jl-codex4045",
    ["jl-codex4045", "Zqxwvut line", "je-codex4045", "ac1", 10, 0, "Zqxwvut line"]);
  assert.equal(await linesCount(scope1), before1, "Entity 1 count unchanged");
  assert.equal(await linesCount(scope2), before2 + 1, "Entity 2 count includes its line");
  const found1 = await mcp.searchRecords(db, "zqxwvut", "accounting:journal-lines", scope1);
  assert.equal(found1.matches.length, 0, "no cross-business journal line leak");
  const found2 = await mcp.searchRecords(db, "zqxwvut", "accounting:journal-lines", scope2);
  assert.ok(found2.matches.some((m) => m.id === "jl-codex4045"), "own business finds its line");
});

test("13 live: search finds a CRM record by owner name", { skip: !live }, async () => {
  const mcp = await import("../src/lib/mcp-tools.ts");
  // owners.json index 2 is Brian Fantana; the name appears nowhere
  // in the stored record, only the numeric index.
  await db.prepare(
    "INSERT INTO crm_records (db, id, data, position) VALUES ('deals', 'deal-codex4045', ?, 99999) " +
      "ON CONFLICT (db, id) DO UPDATE SET data = EXCLUDED.data"
  ).run(JSON.stringify({
    id: "deal-codex4045", name: "Plain codex deal", owner: 2,
    entity: "Entity 1", stage: "New", value: 100,
  }));
  const found = await mcp.searchRecords(db, "Brian Fantana", "crm:deals", {
    entity: "Entity 1",
    caller: { name: "Tester", role: "Admin", entities: ["Entity 1"] },
  });
  assert.ok(
    found.matches.some((m) => m.id === "deal-codex4045"),
    "owner-name match reaches the candidate set"
  );
});

test("14 live: search finds a seed row by its custom relation marker", { skip: !live }, async () => {
  const mcp = await import("../src/lib/mcp-tools.ts");
  await db.prepare(
    "INSERT INTO crm_records (db, id, data, position) VALUES ('companies', 'co-codex4045', ?, 99999) " +
      "ON CONFLICT (db, id) DO UPDATE SET data = EXCLUDED.data"
  ).run(JSON.stringify({ id: "co-codex4045", name: "Zqxwvut Holdings", entity: "Entity 1" }));
  await insertRow("crm:support-tickets", "ticket-codex4045", {
    Ticket: "Ordinary ticket", Entity: "Entity 1",
  });
  await db.prepare(
    "INSERT INTO custom_cols (db_key, col_id, label, type, position) VALUES (?, ?, ?, ?, ?) " +
      "ON CONFLICT (db_key, col_id) DO NOTHING"
  ).run("crm:support-tickets", "codex4045-company", "Company link", "relation", 99);
  await db.prepare(
    "INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT (db_key, col_id, row_id) DO UPDATE SET value = EXCLUDED.value"
  ).run("crm:support-tickets", "codex4045-company", "ticket-codex4045", JSON.stringify("@co:co-codex4045"));
  const found = await mcp.searchRecords(db, "Zqxwvut Holdings", "crm:support-tickets", {
    entity: "Entity 1",
    caller: { name: "Tester", role: "Admin", entities: ["Entity 1"] },
  });
  assert.ok(
    found.matches.some((m) => m.id === "ticket-codex4045"),
    "custom relation marker match reaches the candidate set"
  );
});

test.after(async () => {
  if (dbMod) await dbMod.closeDb().catch(() => {});
  if (live && scratchDbName) {
    await found.admin.query(`DROP DATABASE IF EXISTS "${scratchDbName}" WITH (FORCE)`).catch(() => {});
    await found.admin.end().catch(() => {});
  }
});
