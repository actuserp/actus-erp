// Batch D portable templates tests (Dec 14, 2026, IDs 3 and 10).
// Validation and scrubbing as pure functions, the included service
// business template, and, when live Postgres is reachable, install
// twice into a fresh seeded database with no duplicates, no
// customer rows, and an export that carries setup only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);
const lib = await import("../src/lib/portable-templates.ts");
const svc = await import("../src/lib/service-business-template.ts");

test("ID 3/10: service business template is a valid portable template", () => {
  const checked = lib.validateTemplate(svc.SERVICE_BUSINESS_TEMPLATE);
  assert.equal(checked.ok, true, checked.ok ? "" : checked.errors.join("; "));
  const s = lib.templateSummary(svc.SERVICE_BUSINESS_TEMPLATE);
  assert.ok(s.tabs >= 5 && s.databases >= 10 && s.views >= 5, JSON.stringify(s));
  assert.ok(s.maps >= 1 && s.sops >= 4 && s.automations >= 3 && s.skills >= 1);
  assert.ok(s.dashboards >= 1 && s.charts >= 2 && s.constraintMappings >= 10);
  assert.equal(svc.SERVICE_BUSINESS_TEMPLATE.sidebar.mode, "starter");
  const json = JSON.stringify(svc.SERVICE_BUSINESS_TEMPLATE);
  assert.ok(!json.includes("@"), "no email addresses in the included template");
  assert.equal(lib.findCredentialKey(svc.SERVICE_BUSINESS_TEMPLATE), null);
});

test("import gate refuses credentials and customer-row databases", () => {
  const base = JSON.parse(JSON.stringify(svc.SERVICE_BUSINESS_TEMPLATE));
  const withKey = { ...base, aiSettings: { approvalMode: "ask", api_key: "sk-nope" } };
  const checked = lib.validateTemplate(withKey);
  assert.equal(checked.ok, false);
  assert.ok(checked.errors.join(" ").includes("credential"));
  const withRows = {
    ...base,
    setupRows: [{ dbKey: "crm:companies", id: "x1", cells: ["x1", "A customer"] }],
  };
  assert.equal(lib.validateTemplate(withRows).ok, false);
  const wrongKind = { ...base, kind: "actus-backup" };
  assert.equal(lib.validateTemplate(wrongKind).ok, false);
});

test("export scrub drops credential keys, emails, markers, and the business name", () => {
  const scrubbed = lib.scrubTemplateValue(
    {
      title: "Call Demo Company at owner@example.com",
      password: "hunter2",
      nested: { apiKey: "sk-nope", link: "@co:comp1", keep: "Stage is Won" },
    },
    "Demo Company"
  );
  const json = JSON.stringify(scrubbed);
  assert.ok(!json.includes("hunter2") && !json.includes("sk-nope"));
  assert.ok(!json.includes("owner@example.com") && !json.includes("Demo Company"));
  assert.ok(!json.includes("@co:"));
  assert.ok(json.includes("Stage is Won"));
});

test("deterministic ids: same template and business, same id; other business differs", () => {
  const a = lib.templateItemId("service-business", "Entity 1", "map", "svc-map");
  assert.equal(a, lib.templateItemId("service-business", "Entity 1", "map", "svc-map"));
  assert.notEqual(a, lib.templateItemId("service-business", "Entity 2", "map", "svc-map"));
});

test("migration 0023, backups, and the session-gated API are in place", () => {
  const migration = fs.readFileSync(
    path.join(root, "supabase/migrations/0023_portable_templates.sql"), "utf8");
  assert.ok(migration.includes("template_installs"));
  const backup = fs.readFileSync(path.join(root, "src/lib/backup.ts"), "utf8");
  assert.ok(backup.includes("template_installs:"));
  const route = fs.readFileSync(path.join(root, "src/app/api/templates/route.ts"), "utf8");
  assert.ok(route.includes("getSessionUser"), "session gated");
  assert.ok(route.includes("entityName"), "business names user-facing");
  assert.ok(route.includes("Admin or Manager"), "setup changes are manager-gated");
});

// --- Live Postgres -----------------------------------------------------------
import { applyMigrations, createScratchDb, findLivePostgres, scratchDbUrl } from "./test-db.mjs";
const found = await findLivePostgres();
const live = found !== null;
if (!live) console.log("batch-d templates: no live Postgres reachable; live tests skipped.");
const dbName = live ? await createScratchDb(found.admin, "actus_batch_d_templates") : null;
let liveDb = null, closeDb = null;
if (live) {
  const scratchUrl = scratchDbUrl(found.url, dbName);
  process.env.DATABASE_URL = scratchUrl;
  await applyMigrations(scratchUrl, (msg) => console.log("batch-d templates: " + msg));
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
  await found.admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  await found.admin.end();
});
const liveTest = live ? test : test.skip;

async function count(sql, ...params) {
  const row = await liveDb.prepare(sql).get(...params);
  return Number(row.c);
}
async function setupCounts(entity) {
  return {
    tabs: await count("SELECT COUNT(*) AS c FROM workspace_tabs WHERE entity = ?", entity),
    maps: await count("SELECT COUNT(*) AS c FROM process_maps WHERE entity = ?", entity),
    skills: await count("SELECT COUNT(*) AS c FROM ai_skills WHERE entity_id = ?", entity),
    charts: await count("SELECT COUNT(*) AS c FROM saved_searches WHERE entity = ?", entity),
    dashboards: await count("SELECT COUNT(*) AS c FROM dashboard_layouts WHERE entity = ?", entity),
    mappings: await count("SELECT COUNT(*) AS c FROM constraint_stage_meanings WHERE entity = ?", entity),
    installs: await count("SELECT COUNT(*) AS c FROM template_installs WHERE entity = ?", entity),
    sops: await count(
      "SELECT COUNT(*) AS c FROM seed_rows WHERE db_key = 'workflows:sop-library-and-knowledge-base' AND cells LIKE ?",
      `%"${entity}"%`),
    automations: await count(
      "SELECT COUNT(*) AS c FROM seed_rows WHERE db_key = 'workflows:automations' AND cells LIKE ?",
      `%"${entity}"%`),
    roles: await count("SELECT COUNT(*) AS c FROM seed_rows WHERE db_key = 'users:roles-and-permissions'"),
    crm: await count("SELECT COUNT(*) AS c FROM crm_records"),
    // Audit trail excluded: each install writes one audit entry by
    // design. Setup rows are what must not duplicate.
    seedRows: await count("SELECT COUNT(*) AS c FROM seed_rows WHERE db_key <> 'users:audit-trail'"),
  };
}

liveTest("install service template twice into a fresh business: no duplicates, no customer rows", async () => {
  const before = await setupCounts("Entity 2");
  const first = await lib.installTemplate(liveDb, "Entity 2", svc.SERVICE_BUSINESS_TEMPLATE, "Tester");
  const afterFirst = await setupCounts("Entity 2");
  assert.ok(first.created.tabs >= 5 && first.created.maps === 1 && first.created.skills === 1);
  assert.equal(afterFirst.installs, 1);
  assert.equal(afterFirst.crm, before.crm, "no CRM customer rows added");
  // Only allowlisted setup rows were added to seed_rows.
  const setupAdded = svc.SERVICE_BUSINESS_TEMPLATE.setupRows.length;
  assert.ok(afterFirst.seedRows - before.seedRows <= setupAdded,
    `seed rows grew by ${afterFirst.seedRows - before.seedRows}, setup rows ${setupAdded}`);
  // Starter workspace for the fresh business.
  const mode = await liveDb.prepare("SELECT mode FROM entity_workspace WHERE entity = 'Entity 2'").get();
  assert.equal(mode.mode, "starter");

  const second = await lib.installTemplate(liveDb, "Entity 2", svc.SERVICE_BUSINESS_TEMPLATE, "Tester");
  const afterSecond = await setupCounts("Entity 2");
  assert.deepEqual(afterSecond, afterFirst, "second install changed nothing");
  const createdTotal = Object.values(second.created).reduce((a, n) => a + n, 0);
  assert.equal(createdTotal, 0, `second install created ${JSON.stringify(second.created)}`);

  // A workspace choice made after install is never flipped back.
  await liveDb.prepare("UPDATE entity_workspace SET mode = 'full' WHERE entity = 'Entity 2'").run();
  await lib.installTemplate(liveDb, "Entity 2", svc.SERVICE_BUSINESS_TEMPLATE, "Tester");
  const modeAfter = await liveDb.prepare("SELECT mode FROM entity_workspace WHERE entity = 'Entity 2'").get();
  assert.equal(modeAfter.mode, "full");
});

liveTest("export carries setup only, and the export installs twice cleanly elsewhere", async () => {
  const exported = await lib.exportTemplate(liveDb, "Entity 2", {
    id: "entity-two-setup", name: "Entity two setup", businessName: "Demo Company",
  });
  const json = JSON.stringify(exported);
  assert.ok(!json.includes("actusdemo.example"), "no user emails exported");
  assert.ok(!json.includes("encrypted"), "no credential material exported");
  assert.equal(lib.findCredentialKey(exported), null);
  assert.ok(exported.sidebar.tabs.length >= 5);
  assert.ok(exported.maps.length >= 1 && exported.skills.length >= 1);
  assert.ok(exported.dashboards.layouts.length >= 1);
  assert.ok(exported.constraintMappings.length >= 10);
  // No customer record names from the seeded CRM ride along.
  const crm = JSON.parse(fs.readFileSync(path.join(root, "seed-data/crm.json"), "utf8"));
  const companyName = crm.companies.records[0].name;
  assert.ok(companyName && !json.includes(companyName), `customer name ${companyName} leaked`);

  await lib.installTemplate(liveDb, "Entity 3", exported, "Tester");
  const afterFirst = await setupCounts("Entity 3");
  const second = await lib.installTemplate(liveDb, "Entity 3", exported, "Tester");
  assert.deepEqual(await setupCounts("Entity 3"), afterFirst);
  assert.equal(Object.values(second.created).reduce((a, n) => a + n, 0), 0);
  const installs = await lib.listTemplateInstalls(liveDb, "Entity 3");
  assert.equal(installs.length, 1);
  assert.equal(installs[0].templateId, "entity-two-setup");
});
