// Security review highs 1, 2, 3, 5, 6, 7, 8 (Dec 16, 2026
// independent review of PR #48/#49; high 4 handled elsewhere).
//
// - 1: a pre-PR48 backup (no process_design_archive, no 0035/0036
//   tables) validates, and restoring it over an install that has
//   those rows warns by name instead of wiping silently.
// - 2: demo/seed consolidation is scoped to the demo/seeded
//   entities; the demo route requires an Admin profile when auth
//   is configured.
// - 3: seed-rows POST requires a session profile and a writing
//   role when auth is configured; actor names are not trusted.
// - 5: audit-trail and multi-company rows are scoped in the
//   seed-rows GET the same way the boot payload scopes them.
// - 6: a process run's linked record must belong to the run's
//   business.
// - 7: post types are publish-role only, and a public type may
//   only point at an allowlisted content database.
// - 8: maps POST refuses read-only roles, updates require the
//   loaded revision, and the spine seedKey cannot be stripped or
//   duplicated.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const backup = await import("../src/lib/backup.ts");
const companyAccess = await import("../src/lib/company-access.ts");
const writeGuards = await import("../src/lib/write-guards.ts");
const tree = await import("../src/lib/process-tree.ts");
const exec = await import("../src/lib/process-execution.ts");
const mapsLib = await import("../src/lib/maps.ts");
const postTypes = await import("../src/lib/website/post-types.ts");
const auth = await import("../src/lib/auth.ts");

const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

// --- High 1: old backups restore, with named loss warnings -------------------

test("high 1: a pre-PR48 backup validates without the new tables", () => {
  const tables = {};
  for (const name of Object.keys(backup.BACKUP_TABLES)) tables[name] = [];
  for (const name of [
    "process_design_archive",
    "accounting_locations",
    "location_access_grants",
    "accounting_report_layouts",
    "brand_kits",
  ]) {
    delete tables[name];
  }
  const checked = backup.validateBackup({
    version: backup.BACKUP_VERSION,
    kind: "actus-backup",
    exportedAt: "2026-12-15T00:00:00.000Z",
    tables,
  });
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  for (const name of ["process_design_archive", "brand_kits"]) {
    assert.deepEqual(checked.data.tables[name], [], name + " reads as empty");
  }
});

test("high 1/11: restoring an older backup warns about each newer table it would wipe", () => {
  const base = {
    databases: 10, seedRows: 100, crmRecords: 5, auditEntries: 1,
    entities: ["Entity 1"], views: 2, importHistory: 0,
    widgetPackages: 0, widgetInstalls: 0, widgetData: 0,
    processDesignArchive: 3, accountingLocations: 2,
    locationAccessGrants: 1, accountingReportLayouts: 1, brandKits: 1,
    totalRows: 120,
  };
  const older = {
    ...base,
    processDesignArchive: 0, accountingLocations: 0,
    locationAccessGrants: 0, accountingReportLayouts: 0, brandKits: 0,
  };
  const warnings = backup.restoreWarnings(base, older);
  for (const label of [
    "archived legacy process designs",
    "accounting locations",
    "location access grants",
    "saved report layouts",
    "brand kits",
  ]) {
    assert.ok(warnings.some((w) => w.includes(label)), label + " named: " + warnings.join(" | "));
  }
  assert.deepEqual(backup.restoreWarnings(base, base), [], "matching backup warns about nothing");
});

// --- High 2: scoped consolidation + demo route auth --------------------------

function consolidationDb() {
  const graph = JSON.stringify({ nodes: [], edges: [], steps: [] });
  const legacy = JSON.stringify({ nodes: [{ id: "old" }], edges: [], steps: [] });
  const maps = [
    { id: "demo-map", title: "Demo tree", seed_key: "demo-map", current_json: graph, after_a_json: legacy, after_b_json: null, after_c_json: null, entity: "Entity 9" },
    { id: "real-map", title: "Real tree", seed_key: "real-map", current_json: graph, after_a_json: legacy, after_b_json: null, after_c_json: null, entity: "Entity 1" },
  ];
  const seedRows = {
    "workflows:process-maps": [
      { id: "demo-map", cells: JSON.stringify(["demo-map", "Demo tree", 1, "Owner", "", "Entity 9"]) },
      { id: "real-map", cells: JSON.stringify(["real-map", "Real tree", 1, "Owner", "", "Entity 1"]) },
    ],
    "workflows:workflows": [],
  };
  return {
    async exec() {},
    prepare(sql) {
      const q = sql.replace(/\s+/g, " ");
      return {
        async all(...args) {
          if (q.includes("FROM process_maps")) return maps;
          if (q.includes("SELECT revision FROM process_maps")) return [{ revision: 1 }];
          if (q.includes("FROM seed_rows")) return seedRows[args[0]] || [];
          return [];
        },
        async get() { return undefined; },
        async run() { return {}; },
      };
    },
  };
}

test("high 2: scoped consolidation plans only the named business", async () => {
  const db = consolidationDb();
  const scoped = await tree.planProcessTreeConsolidationFromDb(db, [], { entities: ["Entity 9"] });
  assert.equal(scoped.changed, true);
  assert.ok(scoped.items.join(" ").includes("Demo tree"), scoped.items.join(" | "));
  assert.ok(!scoped.items.join(" ").includes("Real tree"), "other business untouched: " + scoped.items.join(" | "));
  assert.deepEqual(scoped.clearLegacyColumns, ["demo-map"]);
  assert.ok(scoped.spines.every((s) => s.entity === "Entity 9"));
  assert.ok(scoped.archives.every((a) => a.entity === "Entity 9"));

  const none = await tree.planProcessTreeConsolidationFromDb(db, [], { entities: [] });
  assert.equal(none.changed, false, "empty scope plans nothing");
});

test("high 2: demo load and seed scope their consolidation; demo route checks the profile", () => {
  const demoLoader = read("src/lib/demo-loader.ts");
  assert.match(demoLoader, /planProcessTreeConsolidationFromDb\(db, \[\], \{ entities: \[entityTag\] \}\)/);
  const seed = read("src/lib/seed.ts");
  assert.match(seed, /preExistingMapEntities/);
  assert.match(seed, /entities: consolidateEntities/);
  const demoRoute = read("src/app/api/demo/route.ts");
  assert.match(demoRoute, /supabaseAuthConfigured\(\)/);
  assert.match(demoRoute, /getSessionUser\(request\)/);
  assert.match(demoRoute, /session\.role !== "Admin"/);
  assert.match(demoRoute, /user = session\.name/);
});

// --- High 3 + 5: seed-rows session/role and GET scoping ----------------------

test("high 3: seed-row write denial covers Admin-only tables and read-only roles", () => {
  assert.match(writeGuards.seedRowWriteDenial("users:users", "Staff"), /Only an Admin/);
  assert.match(writeGuards.seedRowWriteDenial("users:entity-access", "Manager"), /Only an Admin/);
  assert.equal(writeGuards.seedRowWriteDenial("users:users", "Admin"), null);
  assert.match(writeGuards.seedRowWriteDenial("projects:tasks", "Viewer"), /read only/);
  assert.match(writeGuards.seedRowWriteDenial("projects:tasks", "Contractor"), /read only/);
  assert.equal(writeGuards.seedRowWriteDenial("projects:tasks", "Staff"), null);
  assert.equal(writeGuards.seedRowWriteDenial("users:users", null), null, "unidentified local caller unchanged");
  assert.match(writeGuards.seedRowWriteDenial("projects:tasks", ""), /no role/);
});

test("high 3: seed-rows write routes require a profile when auth is configured", () => {
  for (const rel of [
    "src/app/api/seed-rows/route.ts",
    "src/app/api/seed-rows/create/route.ts",
    "src/app/api/seed-rows/cell/route.ts",
    "src/app/api/seed-rows/delete/route.ts",
    "src/app/api/seed-rows/custom/route.ts",
  ]) {
    const src = read(rel);
    assert.match(src, /supabaseAuthConfigured\(\) && !session/, rel);
    assert.match(src, /resolveActingUser\(db, session, session \? null : body\.actor\)/, rel);
  }
});

test("high 3: auth-configured detection follows the Supabase env", () => {
  const saved = { ...process.env };
  try {
    delete process.env.SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_ANON_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    assert.equal(auth.supabaseAuthConfigured(), false);
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
    assert.equal(auth.supabaseAuthConfigured(), true);
  } finally {
    process.env = saved;
  }
});

test("high 5: audit and multi-company rows scope to the caller's businesses", () => {
  const auditRows = [
    ["a1", "Edited invoice in Entity 1", "x"],
    ["a2", "Edited invoice in Entity 2", "y"],
    ["a3", "Install-wide setting changed", "z"],
    ["a4", "Moved a record from Entity 1 to Entity 2", "w"],
  ];
  assert.deepEqual(
    companyAccess.filterAuditTrailRows(auditRows, ["Entity 1"]).map((r) => r[0]),
    ["a1", "a3"]
  );
  const multiRows = [
    ["m1", "Demo Company"],
    ["m2", "Other Business LLC"],
  ];
  assert.deepEqual(
    companyAccess.filterMultiCompanyRows(multiRows, new Set(["Demo Company"])).map((r) => r[0]),
    ["m1"]
  );
  assert.deepEqual(companyAccess.filterMultiCompanyRows(multiRows, new Set()), []);
  const route = read("src/app/api/seed-rows/route.ts");
  assert.match(route, /filterAuditTrailRows\(cells, caller\.entities\)/);
  assert.match(route, /filterMultiCompanyRows\(cells, names\)/);
});

// --- High 6: linked record entity scope --------------------------------------

function linkedDb() {
  const cols = {
    "hr:employees": [["Employee"], ["Role"], ["Status", "chip"], ["Entity"]],
    "users:users": [["User"], ["Role"], ["Status", "chip"]],
  };
  const rows = {
    "hr:employees:e1": ["e1", "Ada", "Staff", "Active", "Entity 1"],
    "hr:employees:e2": ["e2", "Grace", "Staff", "Active", "Entity 2"],
    "users:users:u1": ["u1", "Ada", "Admin", "Active"],
  };
  const crm = {
    "deals:d1": { id: "d1", name: "Deal One", entity: "Entity 1" },
    "deals:d2": { id: "d2", name: "Deal Two", entity: "Entity 2" },
  };
  return {
    async exec() {},
    prepare(sql) {
      const q = sql.replace(/\s+/g, " ");
      return {
        async all() { return []; },
        async get(...args) {
          if (q.includes("FROM crm_records")) {
            const rec = crm[args[0] + ":" + args[1]];
            return rec ? { data: JSON.stringify(rec) } : undefined;
          }
          if (q.includes("FROM seed_dbs")) {
            return cols[args[0]] ? { cols: JSON.stringify(cols[args[0]]) } : undefined;
          }
          if (q.includes("FROM seed_rows")) {
            const cells = rows[args[0] + ":" + args[1]];
            return cells ? { cells: JSON.stringify(cells) } : undefined;
          }
          return undefined;
        },
        async run() { return {}; },
      };
    },
  };
}

test("high 6: linked records resolve only inside the run's business", async () => {
  const db = linkedDb();
  const mine = await exec.lookupLinkedRecord(db, "Entity 1", "hr:employees", "e1");
  assert.equal(mine.title, "Ada");
  assert.equal(await exec.lookupLinkedRecord(db, "Entity 1", "hr:employees", "e2"), null,
    "another business's record reads as missing");
  assert.equal(await exec.lookupLinkedRecord(db, "Entity 1", "users:users", "u1"), null,
    "install-wide tables fail closed");
  assert.equal((await exec.lookupLinkedRecord(db, "Entity 1", "crm:deals", "d1")).title, "Deal One");
  assert.equal(await exec.lookupLinkedRecord(db, "Entity 1", "crm:deals", "d2"), null);
  assert.equal(await exec.lookupLinkedRecord(db, "Entity 1", "crm:made-up", "d1"), null);
  assert.equal(await exec.lookupLinkedRecord(db, "", "hr:employees", "e1"), null);
});

// --- High 7: post types -------------------------------------------------------

test("high 7: public post types only point at allowlisted content databases", () => {
  assert.equal(postTypes.isPublicPostTypeDbKey("hr:job-postings"), true);
  assert.equal(postTypes.isPublicPostTypeDbKey("website:pages"), true);
  assert.equal(postTypes.isPublicPostTypeDbKey("crm:referrals-and-reviews"), true);
  assert.equal(postTypes.isPublicPostTypeDbKey("hr:employees"), false);
  assert.equal(postTypes.isPublicPostTypeDbKey("users:users"), false);
  assert.equal(postTypes.isPublicPostTypeDbKey("accounting:journal-entries"), false);
  const route = read("src/app/api/website/post-types/route.ts");
  assert.match(route, /requireWebsiteAdminAuth\(getDb\(\), request, "publish"\)/);
  assert.match(route, /isPublicPostTypeDbKey\(body\.dbKey\)/);
});

// --- High 8: maps role, revision, spine marker --------------------------------

function mapsDb(initial) {
  const rows = new Map(initial.map((r) => [r.id, { ...r }]));
  return {
    rows,
    async exec() {},
    prepare(sql) {
      const q = sql.replace(/\s+/g, " ");
      return {
        async all() { return [{ revision: 1 }]; },
        async get(...args) {
          if (q.includes("WHERE id = ? FOR UPDATE")) return rows.get(args[0]);
          if (q.includes("seed_key = ? AND entity = ?")) {
            return [...rows.values()].find((r) => r.seed_key === args[0] && r.entity === args[1]);
          }
          if (q.includes("seed_key = ? AND id <> ?")) {
            return [...rows.values()].find((r) => r.seed_key === args[0] && r.id !== args[1]);
          }
          return undefined;
        },
        async run(...args) {
          if (q.startsWith("UPDATE process_maps")) {
            const [title, seed_key, current_json, updated_at, revision, id] = args;
            Object.assign(rows.get(id), { title, seed_key, current_json, updated_at, revision });
          } else if (q.startsWith("INSERT INTO process_maps")) {
            const [id, title, seed_key, current_json, updated_at, entity] = args;
            rows.set(id, { id, title, seed_key, current_json, updated_at, entity, revision: 1 });
          }
          return {};
        },
      };
    },
  };
}

const graph = { nodes: [], edges: [], steps: [] };

test("high 8: map updates require the loaded revision", async () => {
  const db = mapsDb([
    { id: "pm1", title: "Tree", seed_key: "pm1", entity: "Entity 1", revision: 3, current_json: "{}" },
  ]);
  await assert.rejects(
    () => mapsLib.saveMap(db, { id: "pm1", title: "Tree", seedKey: "pm1", current: graph, entity: "Entity 1" }, ["Entity 1"], "Staff"),
    /changed since you opened it/,
    "omitting revision no longer bypasses stale-edit rejection"
  );
  const saved = await mapsLib.saveMap(
    db,
    { id: "pm1", title: "Tree", seedKey: "pm1", current: graph, entity: "Entity 1", revision: 3 },
    ["Entity 1"],
    "Staff"
  );
  assert.equal(saved.revision, 4);
});

test("high 8: read-only roles cannot save maps", async () => {
  const db = mapsDb([]);
  await assert.rejects(
    () => mapsLib.saveMap(db, { id: "pm9", title: "Tree", seedKey: "pm9", current: graph, entity: "Entity 1" }, ["Entity 1"], "Viewer"),
    /read only/
  );
  const route = read("src/app/api/maps/route.ts");
  assert.match(route, /session\.role === "Viewer" \|\| session\.role === "Contractor"/);
});

test("high 8: the spine marker cannot be stripped or duplicated by an update", async () => {
  const db = mapsDb([
    { id: "spine1", title: "Process tree", seed_key: "actus:process-tree", entity: "Entity 1", revision: 2, current_json: "{}" },
    { id: "pm1", title: "Branch", seed_key: "pm1", entity: "Entity 1", revision: 1, current_json: "{}" },
  ]);
  await assert.rejects(
    () => mapsLib.saveMap(db, { id: "spine1", title: "Process tree", seedKey: null, current: graph, entity: "Entity 1", revision: 2 }, ["Entity 1"], "Manager"),
    /spine marker/,
    "spine keeps its delete protection"
  );
  await assert.rejects(
    () => mapsLib.saveMap(db, { id: "pm1", title: "Branch", seedKey: "actus:process-tree", current: graph, entity: "Entity 1", revision: 1 }, ["Entity 1"], "Manager"),
    /keeps the seed key/,
    "a branch cannot become a second spine"
  );
  assert.equal(db.rows.get("spine1").seed_key, "actus:process-tree");
  assert.equal(db.rows.get("pm1").seed_key, "pm1");
});
