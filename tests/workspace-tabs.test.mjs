// Custom tabs, sub-tabs, and the starter workspace (Dec 13, 2026).
//
// Covers the starter set, Demo starter versus an existing business
// full, custom tab create/read/update/delete for each kind, hide
// and restore, reorder persistence, entity scoping, delete-tab data
// safety, and the process trees list fix (the sidebar slug now
// matches the workflows:process-maps database, and the category
// strip counts the rows on screen).
//
// The library tests run over a fake ActusDb. Live Postgres tests at
// the end prove migration 0014 and the same flows on a real
// database when one is reachable.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const wt = await import("../src/lib/workspace-tabs.ts");
const crmAppSrc = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
const subpages = JSON.parse(fs.readFileSync(path.join(root, "seed-data/subpages.json"), "utf8"));
const seed = JSON.parse(fs.readFileSync(path.join(root, "seed-data/seed.json"), "utf8"));

// --- Starter set -------------------------------------------------------------

test("starter set: CRM, Processes, Projects, Tasks, Meetings, Library, Constraints, My Day", () => {
  assert.deepEqual([...wt.STARTER_MODULES], ["crm", "workflows", "projects", "reporting", "website"]);
  assert.deepEqual(wt.STARTER_SUBS.website, ["website-editor", "wb-dashboard", "wb-pages", "wb-posts"]);
  assert.deepEqual(wt.STARTER_SUBS.crm, ["deals", "contacts", "companies"]);
  assert.deepEqual(wt.STARTER_SUBS.workflows, ["process-maps", "workflows"]);
  assert.deepEqual(wt.STARTER_SUBS.projects, ["projects", "tasks"]);
  assert.deepEqual(wt.STARTER_SUBS.meetings, ["meetings"]);
  assert.deepEqual(wt.STARTER_SUBS.reporting, ["my-day", "constraint-finder"]);
  assert.deepEqual([...wt.STARTER_SIDE], ["side:library", "side:meetings", "side:mytasks"]);
});

test("Constraints is in the starter set, explicit hide still wins", () => {
  // Demo and fresh installs resolve to starter, which now carries
  // Constraints under Reporting with no toggling and no migration.
  assert.equal(wt.resolveWorkspaceMode(undefined, "Demo"), "starter");
  assert.ok(wt.STARTER_SUBS.reporting.includes("constraint-finder"));
  assert.ok(wt.STARTER_MODULES.includes("reporting"));
  const entry = subpages.reporting.find((s) => s.label === "Constraints");
  assert.ok(entry, "Constraints tab exists under Reporting");
  // Hide and restore: an explicit switch is checked before the
  // starter default, so Off hides it and On brings it back.
  const fn = crmAppSrc.slice(crmAppSrc.indexOf("function starterSubVisible"));
  assert.ok(fn.indexOf("sidebarTabExplicit") < fn.indexOf("STARTER_SUBS[moduleId]"));
  assert.match(crmAppSrc, /reporting: \{ "my-day": true, "constraint-finder": true \}/);
});

test("Demo opens in the starter workspace, an existing business keeps the full workspace", () => {
  assert.equal(wt.defaultWorkspaceMode("Demo"), "starter");
  assert.equal(wt.defaultWorkspaceMode("Active"), "full");
  assert.equal(wt.defaultWorkspaceMode(""), "full");
  // No explicit choice: Demo Company (Entity 8) starter, BPIC
  // (Entity 2, Active) full. Nothing is backfilled or overwritten.
  assert.equal(wt.resolveWorkspaceMode(undefined, "Demo"), "starter");
  assert.equal(wt.resolveWorkspaceMode(undefined, "Active"), "full");
  // An explicit switch wins both ways.
  assert.equal(wt.resolveWorkspaceMode("full", "Demo"), "full");
  assert.equal(wt.resolveWorkspaceMode("starter", "Active"), "starter");
  assert.equal(wt.resolveWorkspaceMode("bogus", "Demo"), "starter");
});

test("client starter rules mirror the library", () => {
  assert.match(crmAppSrc, /var STARTER_MODULES = \{ crm: true, workflows: true, projects: true, reporting: true, website: true \}/);
  assert.match(crmAppSrc, /reporting: \{ "my-day": true, "constraint-finder": true \}/);
  assert.match(crmAppSrc, /workflows: \{ "process-maps": true, workflows: true \}/);
  assert.match(crmAppSrc, /projects: \{ projects: true, tasks: true \}/);
  assert.match(crmAppSrc, /function workspaceModeFor\(entityTag\)/);
  assert.match(crmAppSrc, /ent\.status === "Demo" \? "starter" : "full"/);
  assert.match(crmAppSrc, /\+ Add tab/);
  assert.match(crmAppSrc, /\+ Add sub-tab/);
  assert.match(crmAppSrc, /Add or hide tabs/);
  assert.match(crmAppSrc, /Use starter workspace/);
  assert.match(crmAppSrc, /Use full workspace/);
});

// --- Process trees list ------------------------------------------------------

test("process trees sidebar entry points at the process-maps database", () => {
  const entry = subpages.workflows.find((s) => s.label === "Process trees");
  assert.ok(entry, "Process trees entry exists");
  assert.equal(entry.key, "process-maps");
  assert.ok(seed["workflows:process-maps"], "the database exists in the seed");
  assert.ok(seed["workflows:process-maps"].rows.length > 0);
  // The old slug had no database, which rendered the placeholder.
  assert.equal(seed["workflows:process-trees"], undefined);
});

test("category strip counts the process trees on screen", () => {
  // Slice the actual client functions out and run them.
  function extract(name) {
    const start = crmAppSrc.indexOf("function " + name + "(");
    assert.ok(start >= 0, name + " missing");
    const brace = crmAppSrc.indexOf("{", start);
    let depth = 0;
    let i = brace;
    for (; i < crmAppSrc.length; i++) {
      if (crmAppSrc[i] === "{") depth += 1;
      else if (crmAppSrc[i] === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    return crmAppSrc.slice(start, i + 1);
  }
  const categories = { pm1: "Demand", pm2: "Supply", pm3: "Supply", pm4: "Operations" };
  const src =
    'var PROCESS_CATEGORIES = [{name:"Demand",color:"#0072b2",meaning:"d"},{name:"Supply",color:"#d55e00",meaning:"s"},{name:"Operations",color:"#009e73",meaning:"o"}];\n' +
    extract("esc") + "\n" + extract("percentShares") + "\n" + extract("categoryStripHtml") + "\nreturn categoryStripHtml;";
  const strip = new Function("processCategoryOf", src)((dbKey, id) => categories[id] || "");
  const rows = [["pm1"], ["pm2"], ["pm3"], ["pm4"], ["pm5"]];
  const html = strip("workflows:process-maps", rows);
  assert.match(html, /Demand<\/strong> 1 \(25%\)/);
  assert.match(html, /Supply<\/strong> 2 \(50%\)/);
  assert.match(html, /Operations<\/strong> 1 \(25%\)/);
  assert.match(html, /1 uncategorized/);
  assert.equal(strip("crm:deals", rows), "");
  // The list page renders the strip, including the empty state.
  assert.match(crmAppSrc, /var catStrip = categoryStripHtml\(dbKey, rows\)/);
  assert.match(crmAppSrc, /categoryStripHtml\(dbKey, \[\]\)/);
});

// --- Fake database -----------------------------------------------------------

function fakeDb() {
  const tabs = [];
  const modes = new Map();
  const seedDbs = new Map();
  const views = [];
  const activeViews = new Map();
  return {
    tabs, modes, seedDbs, views, activeViews,
    exec: async () => {},
    query: async () => ({ rows: [], rowCount: 0 }),
    prepare(sql) {
      const run = async (...params) => {
        if (sql.startsWith("INSERT INTO entity_workspace") && sql.includes("DO NOTHING")) {
          if (!modes.has(params[0])) modes.set(params[0], "starter");
          return { changes: 1 };
        }
        if (sql.startsWith("INSERT INTO entity_workspace")) {
          modes.set(params[0], params[1]);
          return { changes: 1 };
        }
        if (sql.startsWith("INSERT INTO seed_dbs")) {
          seedDbs.set(params[0], { key: params[0], module: params[1], sub_key: params[2], cols: params[3] });
          return { changes: 1 };
        }
        if (sql.startsWith("INSERT INTO views")) {
          views.push({ db_key: params[0], view_id: params[1], name: params[2], type: params[3] });
          return { changes: 1 };
        }
        if (sql.startsWith("INSERT INTO active_views")) {
          activeViews.set(params[0], "v-table");
          return { changes: 1 };
        }
        if (sql.startsWith("DELETE FROM meta")) return { changes: 0 };
        if (sql.startsWith("INSERT INTO workspace_tabs")) {
          tabs.push({
            id: params[0], entity: params[1], parent_key: params[2], kind: params[3],
            label: params[4], icon: params[5], target: params[6], config: params[7],
            position: params[8], visible: 1,
          });
          return { changes: 1 };
        }
        if (sql.startsWith("UPDATE workspace_tabs SET label")) {
          const t = tabs.find((x) => x.id === params[4] && x.entity === params[5]);
          if (t) { t.label = params[0]; t.icon = params[1]; t.visible = params[2]; t.config = params[3]; }
          return { changes: t ? 1 : 0 };
        }
        if (sql.startsWith("UPDATE workspace_tabs SET position")) {
          const t = tabs.find((x) => x.id === params[1] && x.entity === params[2] && x.parent_key === params[3]);
          if (t) t.position = params[0];
          return { changes: t ? 1 : 0 };
        }
        if (sql.startsWith("DELETE FROM workspace_tabs WHERE parent_key")) {
          const before = tabs.length;
          for (let i = tabs.length - 1; i >= 0; i--) {
            if (tabs[i].parent_key === params[0] && tabs[i].entity === params[1]) tabs.splice(i, 1);
          }
          return { changes: before - tabs.length };
        }
        if (sql.startsWith("DELETE FROM workspace_tabs WHERE id")) {
          const i = tabs.findIndex((x) => x.id === params[0] && x.entity === params[1]);
          if (i >= 0) tabs.splice(i, 1);
          return { changes: i >= 0 ? 1 : 0 };
        }
        throw new Error("unexpected SQL in fake db: " + sql);
      };
      const all = async (...params) => {
        if (sql.includes("SELECT 1 FROM workspace_tabs")) return [{ "1": 1 }];
        if (sql.includes("FROM workspace_tabs WHERE parent_key")) {
          return tabs.filter((t) => t.parent_key === params[0] && t.entity === params[1]);
        }
        if (sql.startsWith("SELECT id, entity, parent_key")) {
          return tabs.slice().sort((a, b) =>
            a.entity.localeCompare(b.entity) || a.parent_key.localeCompare(b.parent_key) || a.position - b.position);
        }
        if (sql.startsWith("SELECT entity, mode FROM entity_workspace")) {
          return [...modes.entries()].map(([entity, mode]) => ({ entity, mode }));
        }
        if (sql.startsWith("SELECT id FROM workspace_tabs WHERE parent_key")) {
          return tabs.filter((t) => t.parent_key === params[0] && t.entity === params[1]).map((t) => ({ id: t.id }));
        }
        throw new Error("unexpected SQL in fake db: " + sql);
      };
      const get = async (...params) => {
        if (sql.startsWith("SELECT id FROM workspace_tabs WHERE id")) {
          const t = tabs.find((x) => x.id === params[0] && x.entity === params[1]);
          return t ? { id: t.id } : undefined;
        }
        if (sql.startsWith("SELECT key FROM seed_dbs")) {
          return seedDbs.has(params[0]) ? { key: params[0] } : undefined;
        }
        if (sql.includes("MAX(position)")) {
          const mine = tabs.filter((t) => t.entity === params[0] && t.parent_key === params[1]);
          return { m: mine.length ? Math.max(...mine.map((t) => t.position)) : -1 };
        }
        if (sql.startsWith("SELECT id, entity, parent_key")) {
          return tabs.find((x) => x.id === params[0] && x.entity === params[1]);
        }
        throw new Error("unexpected SQL in fake db: " + sql);
      };
      return { run, all, get };
    },
  };
}

const actor = "Brendan Steele";

test("custom tab CRUD: database kind creates a scoped table with five views", async () => {
  const db = fakeDb();
  const tab = await wt.createWorkspaceTab(db, {
    entity: "Entity 8", parentKey: "crm", kind: "database", label: "Vendor notes",
    icon: "table", target: "", config: {}, actor,
  });
  assert.equal(tab.target, "crm:vendor-notes");
  assert.equal(tab.visible, true);
  const created = db.seedDbs.get("crm:vendor-notes");
  assert.ok(created, "database created");
  assert.deepEqual(JSON.parse(created.cols), wt.TAB_DATABASE_COLS);
  assert.deepEqual(
    db.views.filter((v) => v.db_key === "crm:vendor-notes").map((v) => v.type),
    ["table", "board", "calendar", "map", "chart"]
  );
  assert.equal(db.activeViews.get("crm:vendor-notes"), "v-table");
  // Rename and hide, then restore.
  const renamed = await wt.updateWorkspaceTab(db, "Entity 8", tab.id, { label: "Suppliers", visible: false }, actor);
  assert.equal(renamed.label, "Suppliers");
  assert.equal(renamed.visible, false);
  const restored = await wt.updateWorkspaceTab(db, "Entity 8", tab.id, { visible: true }, actor);
  assert.equal(restored.visible, true);
  // Delete the tab: the database stays by default.
  const out = await wt.deleteWorkspaceTab(db, "Entity 8", tab.id, actor);
  assert.equal(out.deleted.target, "crm:vendor-notes");
  assert.ok(db.seedDbs.has("crm:vendor-notes"), "data kept when the tab is deleted");
  assert.equal((await wt.listWorkspaceTabs(db)).length, 0);
});

test("custom tab CRUD: page, report, and link kinds", async () => {
  const db = fakeDb();
  const page = await wt.createWorkspaceTab(db, {
    entity: "Entity 8", parentKey: "", kind: "page", label: "Playbook", icon: "book",
    target: "", config: { blocks: [{ type: "heading", text: "Playbook" }, { type: "todo", text: "Call", done: true }, { type: "bogus", text: "x" }] }, actor,
  });
  assert.equal(page.config.blocks.length, 3);
  assert.equal(page.config.blocks[2].type, "text");
  const saved = await wt.updateWorkspaceTab(db, "Entity 8", page.id, {
    config: { blocks: [{ type: "text", text: "Updated" }] },
  }, actor);
  assert.equal(saved.config.blocks[0].text, "Updated");

  const report = await wt.createWorkspaceTab(db, {
    entity: "Entity 8", parentKey: "crm", kind: "report", label: "Pipeline", icon: "pie",
    target: "dashboard:db5", config: {}, actor,
  });
  assert.equal(report.target, "dashboard:db5");
  const chart = await wt.createWorkspaceTab(db, {
    entity: "Entity 8", parentKey: "crm", kind: "report", label: "Deals chart", icon: "pie",
    target: "chart:ss1", config: {}, actor,
  });
  assert.equal(chart.target, "chart:ss1");

  const link = await wt.createWorkspaceTab(db, {
    entity: "Entity 8", parentKey: "projects", kind: "link", label: "Invoices here", icon: "doc",
    target: "accounting:invoices-and-payments", config: {}, actor,
  });
  assert.equal(link.target, "accounting:invoices-and-payments");

  await assert.rejects(
    wt.createWorkspaceTab(db, { entity: "Entity 8", parentKey: "", kind: "link", label: "Bad", icon: "doc", target: "", config: {}, actor }),
    /Pick the database or page/
  );
  await assert.rejects(
    wt.createWorkspaceTab(db, { entity: "Entity 8", parentKey: "", kind: "report", label: "Bad", icon: "pie", target: "nope", config: {}, actor }),
    /Pick the dashboard or chart/
  );
  await assert.rejects(
    wt.createWorkspaceTab(db, { entity: "Entity 8", parentKey: "tab-missing", kind: "page", label: "Bad", icon: "doc", target: "", config: {}, actor }),
    /parent tab does not exist/
  );
});

test("reorder persists and stays inside its entity and parent", async () => {
  const db = fakeDb();
  const a = await wt.createWorkspaceTab(db, { entity: "Entity 8", parentKey: "crm", kind: "page", label: "A", icon: "doc", target: "", config: {}, actor });
  const b = await wt.createWorkspaceTab(db, { entity: "Entity 8", parentKey: "crm", kind: "page", label: "B", icon: "doc", target: "", config: {}, actor });
  const other = await wt.createWorkspaceTab(db, { entity: "Entity 2", parentKey: "crm", kind: "page", label: "Other", icon: "doc", target: "", config: {}, actor });
  const reordered = await wt.reorderWorkspaceTabs(db, "Entity 8", "crm", [b.id, a.id, other.id], actor);
  const mine = reordered.filter((t) => t.parentKey === "crm").sort((x, y) => x.position - y.position);
  assert.deepEqual(mine.map((t) => t.label), ["B", "A"]);
  const all = await wt.listWorkspaceTabs(db);
  assert.equal(all.find((t) => t.id === other.id).position, 0, "another entity tab never moves");
});

test("entity scoping: tabs and modes never cross entities", async () => {
  const db = fakeDb();
  const tab = await wt.createWorkspaceTab(db, { entity: "Entity 8", parentKey: "", kind: "page", label: "Demo only", icon: "doc", target: "", config: {}, actor });
  await assert.rejects(wt.updateWorkspaceTab(db, "Entity 2", tab.id, { label: "Hijack" }, actor), /does not exist in this entity/);
  await assert.rejects(wt.deleteWorkspaceTab(db, "Entity 2", tab.id, actor), /does not exist in this entity/);
  await wt.setWorkspaceMode(db, "Entity 8", "full", actor);
  assert.deepEqual(await wt.listWorkspaceModes(db), { "Entity 8": "full" });
  assert.equal(wt.resolveWorkspaceMode((await wt.listWorkspaceModes(db))["Entity 2"], "Active"), "full");
  // ensureStarterWorkspace never overwrites an explicit choice.
  await wt.ensureStarterWorkspace(db, "Entity 8");
  assert.equal((await wt.listWorkspaceModes(db))["Entity 8"], "full");
  await wt.ensureStarterWorkspace(db, "Entity 9");
  assert.equal((await wt.listWorkspaceModes(db))["Entity 9"], "starter");
});

test("deleting a top tab removes its sub-tabs and keeps their data", async () => {
  const db = fakeDb();
  const top = await wt.createWorkspaceTab(db, { entity: "Entity 8", parentKey: "", kind: "page", label: "Ops", icon: "folder", target: "", config: {}, actor });
  const sub = await wt.createWorkspaceTab(db, { entity: "Entity 8", parentKey: top.id, kind: "database", label: "Checklists", icon: "checksq", target: "", config: {}, actor });
  assert.equal(sub.target, "custom:checklists");
  const out = await wt.deleteWorkspaceTab(db, "Entity 8", top.id, actor);
  assert.deepEqual(out.childIds, [sub.id]);
  assert.equal((await wt.listWorkspaceTabs(db)).length, 0);
  assert.ok(db.seedDbs.has("custom:checklists"), "sub-tab database kept");
});

test("delete flow asks plainly about data and defaults to keeping it", () => {
  assert.match(crmAppSrc, /What happens to the data\?/);
  assert.match(crmAppSrc, /Keep the data\. The tab goes away and the database stays hidden from the sidebar, still listed in All databases\./);
  assert.match(crmAppSrc, /Delete the data too\. The database and its records are removed\. This cannot be undone\./);
  const route = fs.readFileSync(path.join(root, "src/app/api/workspace-tabs/route.ts"), "utf8");
  assert.match(route, /deleteData: body\.deleteData === true/);
});

test("migration 0014 is idempotent and backs up with the install", () => {
  const sql = fs.readFileSync(path.join(root, "supabase/migrations/0014_workspace_tabs.sql"), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS workspace_tabs/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS entity_workspace/);
  const backup = fs.readFileSync(path.join(root, "src/lib/backup.ts"), "utf8");
  assert.match(backup, /workspace_tabs: \{/);
  assert.match(backup, /entity_workspace: \{/);
});

// --- Live Postgres -----------------------------------------------------------

import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
if (!live) {
  console.log("workspace-tabs: no live Postgres reachable; live tests skipped.");
}
const liveTest = live ? test : test.skip;
let scratch = null;
let liveDb = null;
let closeDb = null;

if (live) {
  scratch = await setupMigratedScratchDb(found.admin, found.url, "actus_workspace_tabs", (m) =>
    console.log("workspace-tabs: " + m)
  );
  process.env.DATABASE_URL = scratch.url;
  const dbMod = await import("../src/lib/db.ts");
  liveDb = dbMod.getDb();
  closeDb = dbMod.closeDb;
}

test.after(async () => {
  if (!live) return;
  if (closeDb) await closeDb();
  await found.admin.query(`DROP DATABASE IF EXISTS "${scratch.dbName}"`);
  await found.admin.end();
});

liveTest("live: migration 0014 tables, tab CRUD, and delete-data path", async () => {
  const { deleteDatabase } = await import("../src/lib/delete-database.ts");
  const tab = await wt.createWorkspaceTab(liveDb, {
    entity: "Entity 8", parentKey: "crm", kind: "database", label: "Vendor notes",
    icon: "table", target: "", config: {}, actor,
  });
  assert.equal(tab.target, "crm:vendor-notes");
  const views = await liveDb.prepare("SELECT type FROM views WHERE db_key = ? ORDER BY position ASC").all(tab.target);
  assert.deepEqual(views.map((v) => v.type), ["table", "board", "calendar", "map", "chart"]);
  await wt.setWorkspaceMode(liveDb, "Entity 8", "starter", actor);
  assert.equal((await wt.listWorkspaceModes(liveDb))["Entity 8"], "starter");
  // Delete the tab keeping data, then delete the database itself.
  await wt.deleteWorkspaceTab(liveDb, "Entity 8", tab.id, actor);
  const kept = await liveDb.prepare("SELECT key FROM seed_dbs WHERE key = ?").get(tab.target);
  assert.ok(kept, "database kept after tab delete");
  await deleteDatabase(liveDb, tab.target);
  const gone = await liveDb.prepare("SELECT key FROM seed_dbs WHERE key = ?").get(tab.target);
  assert.equal(gone, undefined);
});
