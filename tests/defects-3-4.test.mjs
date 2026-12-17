// Defects 3 and 4 (Dec 13, 2026).
//
// 3. Process tree create: a picked Demand category saved as
//    Uncategorized or No value, delete said deleted but the tree
//    came back after reload, and the footer read 16 of 15 records.
// 4. Delete tab and its data left the database behind. The
//    delete-data choice must remove the database, its records,
//    and its chart views. Keep-data stays unchanged.
//
// Server pieces run over a small fake ActusDb that understands the
// SQL shapes these paths use. Client pieces slice the real
// functions out of crm-app.js and run them, the same pattern the
// create-process-tree tests use.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const client = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
const cats = await import("../src/lib/process-categories.ts");
const wt = await import("../src/lib/workspace-tabs.ts");
const { savedSearchTargetsDb } = await import("../src/lib/delete-database.ts");

function slice(startMarker, endMarker) {
  const start = client.indexOf(startMarker);
  assert.notEqual(start, -1, "missing " + startMarker);
  const end = client.indexOf(endMarker, start);
  assert.notEqual(end, -1, "missing " + endMarker);
  return client.slice(start, end);
}

// --- Fake database -----------------------------------------------------------

const ALL_TABLES = [
  "seed_dbs", "seed_rows", "custom_cols", "custom_values", "col_labels",
  "hidden_cols", "views", "active_views", "record_meta", "column_access",
  "column_orders", "user_dbs", "saved_searches", "dashboard_layouts",
  "meta", "workspace_tabs", "entity_workspace", "process_maps",
];

function fakeDb(seedTables = {}) {
  const tables = {};
  for (const name of ALL_TABLES) tables[name] = (seedTables[name] || []).map((r) => ({ ...r }));

  function matches(row, where, params) {
    if (!where) return true;
    let p = 0;
    const orParts = where.split(/\s+OR\s+/i);
    return orParts.some((part) => {
      let localP = p;
      const ok = part.split(/\s+AND\s+/i).every((cond) => {
        cond = cond.trim();
        let m = /^(\w+)\s*=\s*\?$/.exec(cond);
        if (m) return String(row[m[1]] ?? "") === String(params[localP++] ?? "");
        m = /^(\w+)\s*=\s*'([^']*)'$/.exec(cond);
        if (m) return String(row[m[1]] ?? "") === m[2];
        m = /^(\w+)\s+IN\s*\(([^)]*)\)$/i.exec(cond);
        if (m) {
          const values = [...m[2].matchAll(/'([^']*)'/g)].map((x) => x[1]);
          return values.includes(String(row[m[1]] ?? ""));
        }
        throw new Error("fake db cannot read condition: " + cond);
      });
      p = localP;
      return ok;
    });
  }

  function runSql(sql, params) {
    const text = sql.replace(/\s+/g, " ").trim();
    let m;
    if ((m = /^SELECT to_regclass\(\?\) AS t$/i.exec(text))) {
      const table = String(params[0]).replace(/^public\./, "");
      return [{ t: tables[table] ? table : null }];
    }
    if (text.includes("information_schema.columns")) {
      return [{ column_name: params[1] }];
    }
    if ((m = /^SELECT COALESCE\(MAX\(position\), -1\) AS m FROM (\w+)(?: WHERE (.+))?$/i.exec(text))) {
      const rows = tables[m[1]].filter((r) => matches(r, m[2], params));
      return [{ m: rows.length ? Math.max(...rows.map((r) => Number(r.position) || 0)) : -1 }];
    }
    if ((m = /^SELECT (.+?) FROM (\w+)(?: WHERE (.+?))?(?: ORDER BY .+)?$/i.exec(text))) {
      return tables[m[2]]
        .filter((r) => matches(r, m[3], params))
        .map((r) => ({ ...r }));
    }
    if ((m = /^INSERT INTO (\w+) \(([^)]*)\) VALUES \((.+)\)(?: ON CONFLICT.*)?$/i.exec(text))) {
      const cols = m[2].split(",").map((c) => c.trim());
      const values = m[3].split(",").map((v) => v.trim());
      const row = {};
      let p = 0;
      cols.forEach((col, i) => {
        const v = values[i];
        if (v === "?") row[col] = params[p++];
        else if (/^'[^']*'$/.test(v)) row[col] = v.slice(1, -1);
        else if (/^\d+$/.test(v)) row[col] = Number(v);
        else row[col] = v;
      });
      // Upsert shapes used here replace the row with the same key.
      const keyCols = ["key", "db_key", "id"].filter((c) => c in row);
      const existing = keyCols.length
        ? tables[m[1]].findIndex((r) => keyCols.every((c) => String(r[c]) === String(row[c])))
        : -1;
      if (existing >= 0 && /ON CONFLICT/i.test(text)) tables[m[1]][existing] = { ...tables[m[1]][existing], ...row };
      else tables[m[1]].push(row);
      return [{ changes: 1 }];
    }
    if ((m = /^DELETE FROM (\w+)(?: WHERE (.+))?$/i.exec(text))) {
      const before = tables[m[1]].length;
      tables[m[1]] = tables[m[1]].filter((r) => !matches(r, m[2], params));
      return [{ changes: before - tables[m[1]].length }];
    }
    if ((m = /^UPDATE (\w+) SET (.+?) WHERE (.+)$/i.exec(text))) {
      let p = 0;
      const sets = m[2].split(",").map((part) => {
        const sm = /^(\w+)\s*=\s*(.+)$/.exec(part.trim());
        return { col: sm[1], value: sm[2].trim() === "?" ? params[p++] : sm[2].trim() };
      });
      const whereParams = params.slice(p);
      let changes = 0;
      for (const row of tables[m[1]]) {
        if (matches(row, m[3], whereParams)) {
          for (const s of sets) row[s.col] = s.value;
          changes += 1;
        }
      }
      return [{ changes }];
    }
    throw new Error("fake db cannot run: " + text);
  }

  return {
    tables,
    exec: async () => {},
    query: async (sql, params = []) => ({ rows: runSql(sql, params), rowCount: 1 }),
    prepare(sql) {
      return {
        get: async (...params) => runSql(sql, params)[0],
        all: async (...params) => runSql(sql, params),
        run: async (...params) => runSql(sql, params)[0] || { changes: 0 },
      };
    },
  };
}

// --- Defect 3: category persistence -------------------------------------------

test("category column and database shell are restored before a tree create saves", async () => {
  const db = fakeDb();
  const out = await cats.ensureProcessCategoryColumns(db);
  assert.equal(out.columnsAdded, 2);
  assert.ok(db.tables.seed_dbs.some((r) => r.key === "workflows:process-maps"));
  const col = db.tables.custom_cols.find(
    (r) => r.db_key === "workflows:process-maps" && r.col_id === "category"
  );
  assert.ok(col, "category column exists, so the picked value is not skipped");
  assert.deepEqual(JSON.parse(col.options).map((o) => o.label), ["Demand", "Supply", "Operations"]);

  const createRoute = fs.readFileSync(path.join(root, "src/app/api/seed-rows/create/route.ts"), "utf8");
  const customRoute = fs.readFileSync(path.join(root, "src/app/api/seed-rows/custom/route.ts"), "utf8");
  assert.match(createRoute, /ensureProcessCategoryColumns\(db\)/);
  assert.match(customRoute, /ensureProcessCategoryColumns\(db\)/);
  assert.match(createRoute, /Category must be Demand, Supply, or Operations\./);
});

test("a plain Category seed column gets the picked value, not No value", () => {
  const cols = [["Process tree"], ["Steps"], ["Category"], ["Entity"]];
  const cells = cats.applyCategoryToCells(cols, ["map-1", "Lead follow up", "1", "", "Entity 8"], "Demand");
  assert.equal(cells[3], "Demand");
  const untouched = cats.applyCategoryToCells(cols, ["map-1", "Lead follow up", "1", "", "Entity 8"], "Bogus");
  assert.equal(untouched[3], "");
});

const CATEGORIES = [
  { name: "Demand", color: "#0072b2", meaning: "How customers get acquired" },
  { name: "Supply", color: "#d55e00", meaning: "How the work gets delivered after the sale" },
  { name: "Operations", color: "#009e73", meaning: "Internal work that supports both sides" },
];

function loadCreateClient(apiOverrides = {}) {
  const calls = { saveMap: [], seedRows: [], customValues: [], opened: [], modal: null, toasts: [], closed: 0 };
  const fields = {
    mTreeName: { value: "New lead follow up", focus() {} },
    mTreeStep: { value: "Call the lead" },
    mTreeRole: { value: "Sales rep" },
    modalSave: { disabled: false },
  };
  const state = { activeEntity: "Entity 8", query: "" };
  const MAPS = {};
  const SEED = {
    "workflows:process-maps": {
      cols: [["Process tree"], ["Steps"], ["Owner"], ["Updated", "date"], ["Category"], ["Entity"]],
      rows: [["pm1", "Lead to paid invoice", "14", "", "2026-12-02", "Demand", "Entity 8"]],
    },
    "workflows:workflows": {
      cols: [["Workflow"], ["Trigger", "chip"], ["Runs"], ["Status", "chip"], ["Due", "date"], ["Role", "chip"], ["Category"], ["Entity"]],
      rows: [],
    },
    "users:roles-and-permissions": { cols: [], rows: [["r1", "Sales rep"]] },
  };
  const api = {
    saveMap: async (map) => { calls.saveMap.push(map); return { ok: true }; },
    createSeedRowWith: async (dbKey, id, cells, customValues) => {
      calls.seedRows.push({ dbKey, id, cells, customValues });
      return { ok: true };
    },
    saveSeedCustomValue: async (dbKey, colId, rowId, value) => {
      calls.customValues.push({ dbKey, colId, rowId, value });
      return { ok: true };
    },
    ...apiOverrides,
  };
  const code =
    slice("function entityTagOf(dbKey, row)", "function isEntityScopedDb") +
    slice("function mapEntity(mp)", "function workflowForMap") +
    slice("function userMapCount()", "function mapStepCost") +
    "return { userMapCount, userMapRows, createProcessTreeFlow };";
  const factory = new Function(
    "state", "MAPS", "SEED", "PROCESS_CATEGORIES", "esc", "cellText", "entityDisplayName",
    "mapTitle", "mapTaskCount", "seedRow", "canEditDb", "toast", "openModal", "closeModal",
    "openMap", "api", "mapUid", "mapDefaultGraph", "mapNewStep", "mapNewTaskNode",
    "ALIGN_ROW_MIDDLE", "setSeedCustomValue", "processCategoryOf", "saveProcessCategory",
    "categoryStripHtml", "readOnlyTagHtml", "$", "document",
    "seedCustomValue", "mapPhaseTotal", "openWorkflow", "seedDb", "seedVisibleRows", "money", "workflowForMap", "mapSeedSteps",
    code
  );
  let uid = 0;
  const fns = factory(
    state, MAPS, SEED, CATEGORIES,
    (v) => String(v ?? ""),
    (v) => String(v ?? ""),
    () => "Demo Company",
    (id) => (MAPS[id] ? MAPS[id].title : "Process tree"),
    () => 1,
    () => null,
    () => true,
    (msg) => calls.toasts.push(msg),
    (title, sub, body, saveLabel, onSave) => { calls.modal = { title, sub, body, saveLabel, onSave }; },
    () => { calls.closed += 1; },
    (id) => calls.opened.push(id),
    api,
    (prefix) => prefix + "-" + ++uid,
    () => ({
      nodes: [
        { id: "n-start", kind: "start", title: "Start", x: 60, y: 100 },
        { id: "n-end", kind: "end", title: "End", x: 290, y: 100 },
      ],
      edges: [{ id: "e-0", from: "n-start", to: "n-end" }],
      steps: [],
    }),
    () => ({ id: "s-1", title: "New step", details: "", role: "", minutesPerRun: 30, reworkMinutesPerRun: 0, hourlyRate: 45, timesPerMonth: 10, linkDbKey: "", linkRecordId: "" }),
    (step, cx, cy) => ({ id: "n-task", kind: "task", title: step.title, x: cx - 100, y: cy - 52, stepId: step.id }),
    200,
    (dbKey, colId, rowId, value) => calls.customValues.push({ dbKey, colId, rowId, value, local: true }),
    () => "",
    () => Promise.resolve({ ok: true }),
    () => "",
    () => "",
    (id) => fields[id],
    { querySelector: () => ({ value: "Demand" }) },
    (dbKey, colId, rowId) => {
      const hit = calls.customValues.filter((v) => v.dbKey === dbKey && v.colId === colId && v.rowId === rowId).pop();
      return hit ? hit.value : "";
    },
    () => 0,
    (id) => calls.opened.push(id),
    (mod, key) => SEED[mod + ":" + key] || null,
    (dbKey, sd) => sd.rows,
    (n) => "$" + n,
    (mapId) => {
      const hit = calls.customValues.filter((v) => v.dbKey === "workflows:workflows" && v.colId === "map" && v.value === mapId).pop();
      return hit ? { id: hit.rowId } : null;
    },
    () => 0
  );
  return { fns, calls, MAPS, SEED };
}

async function settle() {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

test("adding a branch saves the picked Demand category on the workflow row and custom value", async () => {
  const { fns, calls, SEED } = loadCreateClient();
  fns.createProcessTreeFlow({});
  calls.modal.onSave();
  await settle();
  assert.equal(calls.seedRows.length, 1);
  assert.equal(calls.seedRows[0].dbKey, "workflows:workflows", "a workflow is created, not a second tree");
  assert.equal(calls.seedRows[0].customValues.category, "Demand");
  assert.equal(calls.seedRows[0].cells[7], "Demand", "plain Category cell carries Demand");
  assert.ok(SEED["workflows:workflows"].rows.some((r) => r[0] === calls.seedRows[0].id));
  assert.ok(calls.saveMap.some((m) => m.seedKey === "actus:process-tree"), "branch saved on the one tree");
  assert.equal(calls.opened.length, 1, "lands on the workflow builder");
  assert.match(calls.toasts.at(-1), /Branch added to the Demo Company process tree under Demand\./);
});

test("a failed workflow row write says so and does not announce a branch", async () => {
  const { fns, calls } = loadCreateClient({
    createSeedRowWith: async () => ({ ok: false, error: "cells mismatch" }),
  });
  fns.createProcessTreeFlow({});
  calls.modal.onSave();
  await settle();
  assert.equal(calls.opened.length, 0);
  assert.match(calls.toasts.at(-1), /Could not add the branch in Demo Company\./);
});

test("when the workflow write fails, create says so and opens nothing", async () => {
  const { fns, calls, MAPS } = loadCreateClient({
    createSeedRowWith: async () => ({ ok: false, error: "no" }),
    saveSeedCustomValue: async () => ({ ok: false, error: "no" }),
  });
  fns.createProcessTreeFlow({});
  calls.modal.onSave();
  await settle();
  assert.equal(calls.opened.length, 0);
  assert.equal(calls.closed, 0, "modal stays open for a retry");
  assert.match(calls.toasts.at(-1), /Could not add the branch in Demo Company\./);
  assert.doesNotMatch(calls.toasts.at(-1), /Branch added/);
});

// --- Defect 3: delete persistence and count math ------------------------------

test("deleting a tree deletes its saved canvas and clears workflow links", async () => {
  const db = fakeDb({
    process_maps: [
      { id: "map-1", seed_key: "pm1" },
      { id: "map-2", seed_key: "pm2" },
    ],
    custom_values: [
      { db_key: "workflows:process-maps", col_id: "category", row_id: "pm1", value: '"Demand"' },
      { db_key: "workflows:process-maps", col_id: "category", row_id: "map-1", value: '"Demand"' },
      { db_key: "workflows:workflows", col_id: "map", row_id: "wf1", value: '"pm1"' },
      { db_key: "workflows:workflows", col_id: "map", row_id: "wf2", value: '"map-1"' },
      { db_key: "workflows:workflows", col_id: "map", row_id: "wf3", value: '"pm2"' },
    ],
  });
  const out = await cats.deleteProcessTreeCanvas(db, "pm1");
  assert.deepEqual(out.deletedMapIds.sort(), ["map-1", "pm1"]);
  assert.deepEqual(db.tables.process_maps.map((r) => r.id), ["map-2"], "canvas gone, tree cannot come back");
  assert.deepEqual(
    db.tables.custom_values.map((r) => r.row_id),
    ["wf3"],
    "category values and workflow links to the deleted tree are gone"
  );

  const deleteRoute = fs.readFileSync(path.join(root, "src/app/api/seed-rows/delete/route.ts"), "utf8");
  assert.match(deleteRoute, /deleteProcessTreeCanvas\(db, deleteRowId\)/);
  const confirm = slice("function confirmDeleteSeedRecord", "function confirmDeleteCrmRecord");
  assert.match(confirm, /api\.deleteSeedRow\(dbKey, id\)\.then/);
  assert.match(confirm, /delete MAPS\[mapId\]/);
  assert.match(confirm, /Branch record deleted\./);
  assert.ok(
    confirm.indexOf("api.deleteSeedRow") < confirm.indexOf("Branch record deleted."),
    "deleted toast waits for the server"
  );
});

test("count math: a canvas for a listed tree is not a second record", () => {
  const { fns, MAPS, SEED } = loadCreateClient();
  const rows = [];
  for (let i = 1; i <= 15; i++) {
    rows.push(["pm" + i, "Tree " + i, "1", "", "2026-12-02", "Demand", "Entity 8"]);
  }
  SEED["workflows:process-maps"].rows = rows;
  // One canvas saved under another id for a listed tree, plus one
  // saved tree with no list row. Shown rows: 15 listed + 1 extra.
  MAPS["map-copy"] = { id: "map-copy", title: "Tree 1", seedKey: "pm1", entity: "Entity 8", current: { nodes: [], edges: [], steps: [] } };
  MAPS["map-extra"] = { id: "map-extra", title: "Extra tree", seedKey: "map-extra", entity: "Entity 8", current: { nodes: [], edges: [], steps: [] } };
  assert.equal(fns.userMapCount(), 1, "only the tree with no list row is extra");
  const extra = fns.userMapRows(rows);
  assert.deepEqual(extra.map((r) => r[0]), ["map-extra"]);
  const shown = rows.length + extra.length;
  const total = rows.length + fns.userMapCount();
  assert.equal(shown, 16);
  assert.equal(total, 16, "footer total matches the rows shown, never 16 of 15");

  const table = slice("function seedTableView", "function seedBoardView");
  assert.match(table, /userMapCount\(\)/, "footer total includes saved trees with no list row");
});

// --- Defect 4: delete tab and its data ----------------------------------------

async function tabFixture() {
  const db = fakeDb();
  const top = await wt.createWorkspaceTab(db, {
    entity: "Entity 8", parentKey: "", kind: "page", label: "Ops", icon: "folder",
    target: "", config: {}, actor: "Brendan Steele",
  });
  const sub = await wt.createWorkspaceTab(db, {
    entity: "Entity 8", parentKey: top.id, kind: "database", label: "Checklists",
    icon: "checksq", target: "", config: {}, actor: "Brendan Steele",
  });
  const target = sub.target;
  db.tables.seed_rows.push(
    { db_key: target, id: "r1", cells: '["r1","Morning check"]', position: 0 },
    { db_key: "crm:deals", id: "d1", cells: '["d1","Deal"]', position: 0 }
  );
  db.tables.custom_cols.push({ db_key: target, col_id: "note", label: "Note", type: "text" });
  db.tables.custom_values.push({ db_key: target, col_id: "note", row_id: "r1", value: '"done"' });
  db.tables.record_meta.push({ db_key: target, row_id: "r1" });
  db.tables.column_access.push({ db_key: target, col_id: "c1" });
  db.tables.column_orders.push({ db_key: target, col_ids: '["c0","c1"]' });
  db.tables.saved_searches.push(
    { id: "chart-1", kind: "chart", name: "Checks by status", definition: JSON.stringify({ dbKey: target, filters: [] }) },
    { id: "chart-2", kind: "chart", name: "Deals chart", definition: JSON.stringify({ dbKey: "crm:deals", filters: [] }) }
  );
  db.tables.dashboard_layouts.push({
    id: "dash-1",
    chart_ids: JSON.stringify(["chart-1", "chart-2"]),
    blocks: JSON.stringify([
      { id: "blk0", chartId: "chart-1", size: "medium" },
      { id: "blk1", chartId: "chart-2", size: "medium" },
    ]),
  });
  return { db, top, sub, target };
}

test("keep-data delete removes the tabs and leaves the database untouched", async () => {
  const { db, top, target } = await tabFixture();
  const out = await wt.deleteWorkspaceTab(db, "Entity 8", top.id, "Brendan Steele");
  assert.equal(out.dataDeleted, false);
  assert.deepEqual(out.deletedTargets, []);
  assert.equal(db.tables.workspace_tabs.length, 0);
  assert.ok(db.tables.seed_dbs.some((r) => r.key === target), "database kept");
  assert.ok(db.tables.seed_rows.some((r) => r.db_key === target), "records kept");
  assert.ok(db.tables.views.some((r) => r.db_key === target && r.type === "chart"), "chart view kept");
  assert.ok(db.tables.saved_searches.some((r) => r.id === "chart-1"), "saved chart kept");
});

test("delete-data removes the database, records, chart views, and saved charts", async () => {
  const { db, top, target } = await tabFixture();
  const out = await wt.deleteWorkspaceTab(db, "Entity 8", top.id, "Brendan Steele", { deleteData: true });
  assert.equal(out.dataDeleted, true);
  assert.deepEqual(out.deletedTargets, [target]);
  assert.equal(db.tables.workspace_tabs.length, 0, "tabs gone");
  assert.ok(!db.tables.seed_dbs.some((r) => r.key === target), "database gone");
  assert.ok(!db.tables.seed_rows.some((r) => r.db_key === target), "records gone");
  assert.ok(!db.tables.views.some((r) => r.db_key === target), "views gone, chart view included");
  assert.ok(!db.tables.active_views.some((r) => r.db_key === target), "active view gone");
  assert.ok(!db.tables.custom_cols.some((r) => r.db_key === target), "columns gone");
  assert.ok(!db.tables.custom_values.some((r) => r.db_key === target), "values gone");
  assert.ok(!db.tables.record_meta.some((r) => r.db_key === target), "record meta gone");
  assert.ok(!db.tables.column_access.some((r) => r.db_key === target), "column access gone");
  assert.ok(!db.tables.column_orders.some((r) => r.db_key === target), "column order gone");
  assert.deepEqual(db.tables.saved_searches.map((r) => r.id), ["chart-2"], "saved chart on the database gone");
  const layout = db.tables.dashboard_layouts[0];
  assert.deepEqual(JSON.parse(layout.chart_ids), ["chart-2"], "dashboard slot cleared");
  assert.deepEqual(JSON.parse(layout.blocks).map((b) => b.chartId), ["chart-2"]);
  assert.ok(db.tables.seed_rows.some((r) => r.db_key === "crm:deals"), "other databases untouched");
});

test("delete-data on a database tab itself removes its database", async () => {
  const db = fakeDb();
  const tab = await wt.createWorkspaceTab(db, {
    entity: "Entity 8", parentKey: "crm", kind: "database", label: "Vendor notes",
    icon: "table", target: "", config: {}, actor: "Brendan Steele",
  });
  db.tables.seed_rows.push({ db_key: tab.target, id: "r1", cells: '["r1","Note"]', position: 0 });
  const out = await wt.deleteWorkspaceTab(db, "Entity 8", tab.id, "Brendan Steele", { deleteData: true });
  assert.equal(out.dataDeleted, true);
  assert.ok(!db.tables.seed_dbs.some((r) => r.key === tab.target));
  assert.ok(!db.tables.seed_rows.some((r) => r.db_key === tab.target));
  assert.ok(!db.tables.views.some((r) => r.db_key === tab.target && r.type === "chart"));
});

test("saved chart definitions match their database at any depth", () => {
  assert.equal(savedSearchTargetsDb({ dbKey: "custom:checklists" }, "custom:checklists"), true);
  assert.equal(savedSearchTargetsDb({ chart: { dbKey: "custom:checklists" } }, "custom:checklists"), true);
  assert.equal(savedSearchTargetsDb({ dbKey: "crm:deals" }, "custom:checklists"), false);
});

test("client delete flow asks about sub-tab data and purges charts in memory", () => {
  const flow = slice("function customTabDescendants", "function renderCustomTabPage");
  assert.match(flow, /tabDatabaseTargets\(tab\)/);
  assert.match(flow, /What happens to the data\?/);
  assert.match(flow, /Delete the data too\. The database and its records are removed\. This cannot be undone\./);
  assert.match(flow, /delete SEED\[target\]/);
  assert.match(flow, /delete VIEW_STORE\[target\]/);
  assert.match(flow, /SAVED_SEARCHES = SAVED_SEARCHES\.filter/);
  assert.match(flow, /Tab and its database deleted\./);
  assert.match(flow, /Tab deleted\. Its data was kept\./);
});

test("copy rules: no em dashes in the changed flows, business names shown", () => {
  const changed = [
    slice("function createProcessTreeFlow", "function renderProcessTreesList"),
    slice("function confirmDeleteSeedRecord", "function confirmDeleteCrmRecord"),
    slice("function customTabDescendants", "function renderCustomTabPage"),
  ].join("\n");
  assert.ok(!changed.includes("—"), "no em dashes");
  assert.ok(!/it'?s not|not .{0,40}, it'?s/i.test(changed), "no contrast construction");
  assert.match(changed, /entityDisplayName/, "business names in copy");
});
