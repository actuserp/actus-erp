// Codex review fixes (Dec 14, 2026): template import must not widen
// access for a Manager, concurrent map saves must not share one
// transaction, the payroll provider export must not drop employees
// without bank details, unknown payroll formats are refused,
// reversal dates are validated, sub-process map ids remap on
// template install, template export keeps schemas shared with
// another business, and the channel picker renders through a custom
// link tab. Fake ActusDb adapters throughout; no live Postgres.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const templates = await import("../src/lib/portable-templates.ts");
const maps = await import("../src/lib/maps.ts");
const payroll = await import("../src/lib/payroll-export.ts");
const journal = await import("../src/lib/journal-posting.ts");
const periodClose = await import("../src/lib/period-close.ts");

// --- Template install fake ---------------------------------------------------

function installFakeDb() {
  const runs = [];
  const db = {
    runs,
    prepare(sql) {
      return {
        async get() {
          if (sql.includes("FROM column_access")) {
            return {
              view_roles: JSON.stringify(["Admin"]),
              view_users: "[]",
              edit_roles: "[]",
              edit_users: JSON.stringify(["Alice Example"]),
            };
          }
          if (sql.includes("FROM page_visibility")) return { visible: 0 };
          if (sql.includes("MAX(position)")) return { m: 0 };
          return undefined;
        },
        async all() {
          return [];
        },
        async run(...params) {
          runs.push({ sql, params });
          return { changes: 1 };
        },
      };
    },
    async exec() {},
    async query() {
      return { rows: [], rowCount: 0 };
    },
  };
  return db;
}

function wideningTemplate() {
  return {
    kind: "actus-template",
    version: 1,
    id: "codex-test",
    name: "Codex test",
    description: "",
    industry: "",
    exportedAt: "",
    sidebar: { mode: null, modules: [], tabs: [] },
    schemas: {
      databases: [], userDbs: [], customCols: [], labels: [],
      hiddenCols: [], columnOrders: [], views: [], activeViews: [],
    },
    maps: [
      {
        id: "map-a", title: "A", seedKey: null,
        current: {
          nodes: [
            { id: "n1", kind: "sub-process", title: "Sub", subMapId: "map-b" },
            { id: "n2", kind: "sub-process", title: "Outside", subMapId: "outside-map" },
          ],
          edges: [], steps: [],
        },
        afterA: null, afterB: null, afterC: null,
      },
      {
        id: "map-b", title: "B", seedKey: null,
        current: { nodes: [], edges: [], steps: [] },
        afterA: null, afterB: null, afterC: null,
      },
    ],
    setupRows: [],
    skills: [],
    skillVersions: [],
    taskLinks: [],
    aiSettings: null,
    roles: {
      columnAccess: [
        { dbKey: "hr:employees", colId: "c5", viewRoles: ["Manager", "Staff"], editRoles: ["Manager"] },
      ],
      pageVisibility: [{ itemKey: "payroll", role: "Staff", visible: true }],
    },
    dashboards: { savedSearches: [], layouts: [] },
    constraintMappings: [],
  };
}

test("manager template import never widens existing column access or page visibility", async () => {
  const db = installFakeDb();
  await templates.installTemplate(db, "Entity 1", wideningTemplate(), "Manny Manager", { actorRole: "Manager" });
  const colRun = db.runs.find((r) => r.sql.includes("INSERT INTO column_access"));
  assert.ok(colRun, "column access row written");
  assert.deepEqual(JSON.parse(colRun.params[2]), ["Admin"], "view roles stay Admin-only");
  assert.deepEqual(JSON.parse(colRun.params[4]), [], "edit roles stay restricted to the named user");
  assert.equal(
    db.runs.some((r) => r.sql.includes("INSERT INTO page_visibility")),
    false,
    "hidden page is not flipped visible by a Manager import"
  );
});

test("admin template import may widen column access and page visibility", async () => {
  const db = installFakeDb();
  await templates.installTemplate(db, "Entity 1", wideningTemplate(), "Ada Admin", { actorRole: "Admin" });
  const colRun = db.runs.find((r) => r.sql.includes("INSERT INTO column_access"));
  assert.deepEqual(JSON.parse(colRun.params[2]), ["Admin", "Manager", "Staff"]);
  assert.deepEqual(JSON.parse(colRun.params[4]), ["Manager"]);
  const pageRun = db.runs.find((r) => r.sql.includes("INSERT INTO page_visibility"));
  assert.ok(pageRun && pageRun.params[3] === 1, "Admin import flips the page visible");
});

test("install without a stated role defaults to never widening", async () => {
  const db = installFakeDb();
  await templates.installTemplate(db, "Entity 1", wideningTemplate(), "Tester");
  const colRun = db.runs.find((r) => r.sql.includes("INSERT INTO column_access"));
  assert.deepEqual(JSON.parse(colRun.params[2]), ["Admin"]);
});

test("templates route passes the session role into installTemplate", () => {
  const route = fs.readFileSync(path.join(root, "src/app/api/templates/route.ts"), "utf8");
  assert.equal(route.split("actorRole: session.role").length - 1, 2, "builtin and import installs both pass the role");
});

test("sub-process map ids remap to the installed maps, outside links unlink", async () => {
  const db = installFakeDb();
  await templates.installTemplate(db, "Entity 1", wideningTemplate(), "Ada Admin", { actorRole: "Admin" });
  const mapRuns = db.runs.filter((r) => r.sql.includes("INSERT INTO process_maps"));
  assert.equal(mapRuns.length, 2);
  const graphA = JSON.parse(mapRuns[0].params[3]);
  assert.equal(
    graphA.nodes[0].subMapId,
    templates.templateItemId("codex-test", "Entity 1", "map", "map-b"),
    "subMapId points at the installed copy of map-b"
  );
  assert.equal(mapRuns[1].params[0], graphA.nodes[0].subMapId, "installed map-b has that id");
  assert.equal(graphA.nodes[1].subMapId, null, "a sub-map outside the template does not keep the source id");
});

// --- Template export fake ----------------------------------------------------

test("export keeps schemas shared with another business, drops other-only schemas", async () => {
  const db = {
    prepare(sql) {
      return {
        async get() { return undefined; },
        async run() { return { changes: 1 }; },
        async all() {
          if (sql.includes("workspace_tabs") && sql.includes("entity <>")) {
            return [
              { target: "custom:shared" },
              { target: "custom:linked-shared" },
              { target: "custom:other-only" },
            ];
          }
          if (sql.includes("FROM workspace_tabs")) {
            return [
              { id: "t1", parent_key: "", kind: "database", label: "Shared", icon: "table", target: "custom:shared", config: "{}", position: 0, visible: 1 },
              { id: "t2", parent_key: "", kind: "link", label: "Linked", icon: "table", target: "custom:linked-shared", config: "{}", position: 1, visible: 1 },
            ];
          }
          if (sql.includes("FROM seed_dbs")) {
            return ["custom:shared", "custom:linked-shared", "custom:other-only"].map((key) => ({
              key,
              module: "custom",
              sub_key: key.split(":")[1],
              cols: JSON.stringify([["Title"]]),
            }));
          }
          return [];
        },
      };
    },
    async exec() {},
    async query() { return { rows: [], rowCount: 0 }; },
  };
  const exported = await templates.exportTemplate(db, "Entity 1", { id: "shared-test", name: "Shared test" });
  const keys = exported.schemas.databases.map((d) => d.key);
  assert.ok(keys.includes("custom:shared"), "database tab in both businesses still exports");
  assert.ok(keys.includes("custom:linked-shared"), "link tab in this business still exports");
  assert.ok(!keys.includes("custom:other-only"), "other business's own database stays behind");
});

// --- Concurrent map saves ------------------------------------------------------

test("concurrent map saves and deletes never share one transaction", async () => {
  const events = [];
  const tick = () => new Promise((r) => setTimeout(r, 5));
  const db = {
    prepare(sql) {
      return {
        async get() {
          await tick();
          events.push("get:" + (sql.includes("revision") ? "save" : "delete"));
          return sql.includes("revision") ? undefined : { entity: "Entity 1" };
        },
        async all() {
          await tick();
          return [{ revision: 1 }];
        },
        async run() {
          await tick();
          events.push("run");
          return { changes: 1 };
        },
      };
    },
    async exec(sql) {
      await tick();
      events.push(sql);
    },
    async query() { return { rows: [], rowCount: 0 }; },
  };
  const graph = { nodes: [], edges: [], steps: [] };
  const [a, b] = await Promise.all([
    maps.saveMap(db, { id: "map-1", title: "One", current: graph, entity: "Entity 1" }, ["Entity 1"]),
    maps.saveMap(db, { id: "map-2", title: "Two", current: graph, entity: "Entity 1" }, ["Entity 1"]),
  ]);
  assert.equal(a.revision, 1);
  assert.equal(b.revision, 1);
  assert.deepEqual(
    events.filter((e) => e === "BEGIN" || e === "COMMIT" || e === "ROLLBACK"),
    ["BEGIN", "COMMIT", "BEGIN", "COMMIT"],
    "each save owns its transaction; no interleaved BEGIN"
  );

  events.length = 0;
  await Promise.all([
    maps.saveMap(db, { id: "map-3", title: "Three", current: graph, entity: "Entity 1" }, ["Entity 1"]),
    maps.deleteMap(db, "map-1", ["Entity 1"]),
  ]);
  const commitAt = events.indexOf("COMMIT");
  const deleteGetAt = events.indexOf("get:delete");
  assert.ok(commitAt !== -1 && deleteGetAt > commitAt, "delete waits for the save transaction to commit");
});

// --- Payroll -------------------------------------------------------------------

test("provider export includes employees without bank details", () => {
  const rows = payroll.selectProviderRows([
    { name: "Banked Beth", netCents: 100000, accountType: "Checking", resolved: true, hasBankDetails: true },
    { name: "No Bank Ned", netCents: 90000, accountType: "", resolved: true, hasBankDetails: false },
    { name: "Ghost", netCents: 50000, accountType: "", resolved: false, hasBankDetails: false },
    { name: "Zero Zed", netCents: 0, accountType: "Checking", resolved: true, hasBankDetails: true },
  ]);
  assert.deepEqual(rows.map((r) => r.name), ["Banked Beth", "No Bank Ned"]);
  const csv = payroll.buildProviderCsv({ runLabel: "PR-1", payDate: "2026-12-31", providerName: "Provider", rows });
  assert.ok(csv.includes("No Bank Ned"), "bankless employee is in the provider file, not silently dropped");
});

test("unknown payroll format is refused, never the live file", () => {
  assert.equal(payroll.parsePayrollFormat(null), "nacha");
  assert.equal(payroll.parsePayrollFormat("provider"), "provider");
  assert.equal(payroll.parsePayrollFormat("json"), "json");
  assert.equal(payroll.parsePayrollFormat("nacha"), "nacha");
  assert.equal(payroll.parsePayrollFormat("csv"), null);
  assert.equal(payroll.parsePayrollFormat("nachaa"), null);
  assert.equal(payroll.parsePayrollFormat("provider2"), null);
  const route = fs.readFileSync(path.join(root, "src/app/api/payroll/route.ts"), "utf8");
  assert.ok(route.includes("parsePayrollFormat"), "route validates the format");
  assert.ok(route.includes("Unknown payroll format"), "route answers 400 for an unknown format");
  assert.ok(route.includes("selectProviderRows(providerStubs)"), "provider branch pays every payable stub");
});

// --- Reversal and journal dates --------------------------------------------------

test("journal and reversal dates must be real calendar dates", async () => {
  assert.equal(periodClose.assertIsoDate("2026-12-31", "Date"), "2026-12-31");
  assert.throws(() => periodClose.assertIsoDate("2026-02-30", "Date"), /real calendar date/);
  assert.throws(() => periodClose.assertIsoDate("2026-13-01", "Date"), /real calendar date/);
  assert.throws(() => periodClose.assertIsoDate("garbage", "Date"), /must be a date/);
  assert.equal(periodClose.isIsoDate("2024-02-29"), true, "leap day is real");
  assert.equal(periodClose.isIsoDate("2026-02-29"), false, "non-leap Feb 29 is not");

  const db = { prepare() { throw new Error("must not reach the database"); } };
  await assert.rejects(
    journal.postJournalEntry(db, {
      date: "not-a-date", memo: "x", entity: "Entity 1",
      lines: [{ accountId: "a1", debit: 1, credit: 0 }, { accountId: "a2", debit: 0, credit: 1 }],
    }),
    /Journal entry date/
  );
});

test("reversal cannot predate the original entry or carry a bad date", async () => {
  const db = {
    prepare(sql) {
      return {
        async get() {
          if (sql.includes("accounting:journal-entries") || sql.includes("seed_rows")) {
            return { cells: JSON.stringify(["je1", "JE-1", "2026-12-10", "Original", "Entity 1"]) };
          }
          return undefined;
        },
        async all() {
          return [
            { cells: JSON.stringify(["jl1", "l1", "je1", "a1", 100, 0, "m"]) },
            { cells: JSON.stringify(["jl2", "l2", "je1", "a2", 0, 100, "m"]) },
          ];
        },
        async run() { return { changes: 1 }; },
      };
    },
    async exec() {},
    async query() { return { rows: [], rowCount: 0 }; },
  };
  await assert.rejects(
    journal.reverseJournalEntry(db, { entryId: "je1", date: "2026-12-09" }),
    /cannot be dated before the entry it reverses/
  );
  await assert.rejects(
    journal.reverseJournalEntry(db, { entryId: "je1", date: "2026-02-30" }),
    /Reversal date/
  );
  await assert.rejects(
    journal.reverseJournalEntry(db, { entryId: "je1", date: "next week" }),
    /Reversal date/
  );
});

// --- Channel picker through a custom link tab ------------------------------------

test("channel picker sidebar group follows the team-channels page, link tab or not", () => {
  const src = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
  const groupFn = src.slice(src.indexOf("function sidebarGroupFor()"));
  const body = groupFn.slice(0, groupFn.indexOf("\n      }"));
  const channelsCheck = body.indexOf('state.module === "channels" && state.sub === "team-channels"');
  assert.ok(channelsCheck !== -1, "sidebarGroupFor routes the channels page to the channels group");
  assert.ok(
    channelsCheck < body.indexOf("return sel"),
    "the channels check runs before falling back to the selected tab or parent"
  );
  assert.ok(body.includes('return "channels"'), "channels group renders chSidebarHtml, the channel picker");
  assert.ok(src.includes('if (group === "channels") bindChannelSidebar(el)'), "picker buttons bind in that group");
});
