// Add branch route (Dec 13, 2026; collect item 11, Dec 16): a
// workflow with no builder canvas had blocked steps. Creating one
// links the workflow and adds its branch to the one process tree;
// no route creates a second tree.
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
const css = fs.readFileSync(path.join(root, "src/app/erp/crm.css"), "utf8");
const cats = await import("../src/lib/process-categories.ts");

function slice(startMarker, endMarker) {
  const start = client.indexOf(startMarker);
  assert.notEqual(start, -1, "missing " + startMarker);
  const end = client.indexOf(endMarker, start);
  assert.notEqual(end, -1, "missing " + endMarker);
  return client.slice(start, end);
}

const CATEGORIES = [
  { name: "Demand", color: "#0072b2", meaning: "How customers get acquired" },
  { name: "Supply", color: "#d55e00", meaning: "How the work gets delivered after the sale" },
  { name: "Operations", color: "#009e73", meaning: "Internal work that supports both sides" },
];

function loadClient(overrides = {}) {
  const calls = { saveMap: [], seedRows: [], customValues: [], categories: [], opened: [], modal: null, toasts: [] };
  const fields = {
    mTreeName: { value: "New lead follow up", focus() {} },
    mTreeStep: { value: "Call the lead" },
    mTreeRole: { value: "Sales rep" },
    modalSave: { disabled: false },
  };
  const state = { activeEntity: "Entity 8", query: "" };
  const MAPS = overrides.MAPS || {
    "map-demo": { id: "map-demo", title: "Saved in Demo", seedKey: "pm-old", entity: "Entity 8", updatedAt: "2026-12-12", current: { nodes: [{ kind: "task" }], edges: [], steps: [{}] } },
    "map-other": { id: "map-other", title: "Saved elsewhere", seedKey: null, entity: "Entity 2", updatedAt: "", current: { nodes: [], edges: [], steps: [] } },
    pm1: { id: "pm1", title: "Lead to paid invoice", seedKey: "pm1", entity: "Entity 8", updatedAt: "", current: { nodes: [], edges: [], steps: [] } },
  };
  const SEED = overrides.SEED || {
    "workflows:process-maps": {
      cols: [["Process tree"], ["Steps"], ["Owner"], ["Updated", "date"], ["Entity"]],
      rows: [["pm1", "Lead to paid invoice", "14", "", "2026-12-02", "Entity 8"]],
    },
    "workflows:workflows": {
      cols: [["Workflow"], ["Trigger", "chip"], ["Runs"], ["Status", "chip"], ["Due", "date"], ["Role", "chip"], ["Entity"]],
      rows: [["wf9", "New lead follow up", "Form submitted", 0, "Active", "", "Sales rep", "Entity 8"]],
    },
    "users:roles-and-permissions": { cols: [], rows: [["r1", "Manager"], ["r2", "Sales rep"]] },
  };
  const api = {
    saveMap: async (map) => { calls.saveMap.push(JSON.parse(JSON.stringify(map))); return { ok: true }; },
    createSeedRowWith: async (dbKey, id, cells, customValues) => { calls.seedRows.push({ dbKey, id, cells, customValues }); return { ok: true }; },
    saveSeedCustomValue: async (dbKey, colId, rowId, value) => { calls.customValues.push({ dbKey, colId, rowId, value }); return { ok: true }; },
  };
  const code =
    slice("function entityTagOf(dbKey, row)", "function isEntityScopedDb") +
    slice("function mapEntity(mp)", "function workflowForMap") +
    slice("function userMapCount()", "function mapStepCost") +
    "return { mapSelectOptions, userMapCount, userMapRows, processTreeRoleOptions, createTreeCategoryPickerHtml, createProcessTreeFlow };";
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
    (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;"),
    (v) => String(v ?? ""),
    (tag) => ({ "Entity 8": "Demo Company", "Entity 2": "Business Process Improvement Consultant" }[tag] || tag),
    (id) => (MAPS[id] ? MAPS[id].title : "Process tree"),
    (graph) => (graph ? graph.nodes.filter((n) => n.kind === "task").length : 0),
    (mod, key, id) => {
      const sd = SEED[mod + ":" + key];
      return sd ? sd.rows.find((r) => r[0] === id) || null : null;
    },
    () => true,
    (msg) => calls.toasts.push(msg),
    (title, sub, body, saveLabel, onSave) => { calls.modal = { title, sub, body, saveLabel, onSave }; },
    () => {},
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
    (dbKey, rowId, value) => calls.categories.push({ dbKey, rowId, value }),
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
    (dbKey, sd) => sd.rows.filter((r) => (String(r[5] || "Entity 8")) === "Entity 8"),
    (n) => "$" + n,
    (mapId) => {
      const hit = calls.customValues.filter((v) => v.dbKey === "workflows:workflows" && v.colId === "map" && v.value === mapId).pop();
      return hit ? { id: hit.rowId } : null;
    },
    () => 0
  );
  return { fns, calls, MAPS, SEED, state };
}

test("picker lists saved trees for the active business and keeps the current link visible", () => {
  const { fns } = loadClient();
  const opts = fns.mapSelectOptions("map-other");
  assert.match(opts, /Lead to paid invoice/);
  assert.match(opts, /Saved in Demo/);
  assert.match(opts, /Saved elsewhere \(Business Process Improvement Consultant\)" selected|selected>Sav|value="map-other" selected/);
  assert.equal((opts.match(/value="pm1"/g) || []).length, 1, "seed row and saved tree dedupe");
  const unlinked = fns.mapSelectOptions("");
  assert.doesNotMatch(unlinked, /Saved elsewhere/, "other business trees stay out of the picker");
});

test("list rows carry saved trees the list database missed, scoped to the business", () => {
  const { fns } = loadClient();
  const listed = [["pm1", "Lead to paid invoice", "14", "", "2026-12-02", "Entity 8"]];
  const rows = fns.userMapRows(listed);
  assert.deepEqual(rows.map((r) => r[0]), ["map-demo"]);
  assert.equal(rows[0][5], "Entity 8");
  assert.equal(fns.userMapCount(), 1);
});

test("category picker carries Demand, Supply, and Operations with their colors", () => {
  const { fns } = loadClient();
  const html = fns.createTreeCategoryPickerHtml("Supply");
  for (const c of CATEGORIES) {
    assert.ok(html.includes(c.name), c.name);
    assert.ok(html.includes(c.color), c.color);
    assert.ok(html.includes(c.meaning), c.meaning);
  }
  assert.match(html, /value="Supply" checked/);
  assert.match(css, /\.tree-cat-option:has\(input:checked\)/);
});

test("role options come from roles and workflow roles for the business", () => {
  const { fns } = loadClient();
  assert.deepEqual(fns.processTreeRoleOptions("Entity 8"), ["Manager", "Sales rep"]);
});

test("creating from a workflow links the first step, adds the branch, and lands on the workflow", async () => {
  const { fns, calls, SEED } = loadClient();
  fns.createProcessTreeFlow({
    workflowId: "wf9",
    workflowName: "New lead follow up",
    name: "New lead follow up",
    role: "Sales rep",
    entity: "Entity 8",
    category: "Demand",
  });
  assert.equal(calls.modal.title, "Create builder canvas");
  assert.match(calls.modal.sub, /Demo Company/);
  assert.match(calls.modal.body, /mTreeName/);
  assert.match(calls.modal.body, /#0072b2/);
  assert.match(calls.modal.body, /#d55e00/);
  assert.match(calls.modal.body, /#009e73/);
  calls.modal.onSave();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(calls.saveMap.length, 2, "canvas save plus the one process tree spine save");
  const map = calls.saveMap[0];
  const spine = calls.saveMap[1];
  assert.equal(spine.seedKey, "actus:process-tree", "spine is the one tree");
  assert.ok(spine.current.nodes.some((n) => n.kind === "branch" && n.workflowId === "wf9"),
    "branch node links the workflow");
  assert.equal(map.title, "New lead follow up");
  assert.equal(map.entity, "Entity 8");
  assert.equal(map.current.steps.length, 1);
  assert.equal(map.current.steps[0].title, "Call the lead");
  assert.equal(map.current.steps[0].role, "Sales rep");
  const taskNode = map.current.nodes.find((n) => n.kind === "task");
  assert.equal(taskNode.stepId, map.current.steps[0].id, "step linked to its node");
  assert.equal(taskNode.title, "Call the lead");
  assert.ok(map.current.edges.some((e) => e.from === "n-start" && e.to === taskNode.id));
  assert.ok(map.current.edges.some((e) => e.from === taskNode.id && e.to === "n-end"));

  assert.equal(calls.seedRows.length, 0, "no new tree list row: one tree only");

  assert.ok(
    calls.customValues.some((v) => v.dbKey === "workflows:workflows" && v.colId === "map" && v.rowId === "wf9" && v.value === map.id),
    "workflow links to its builder canvas"
  );
  assert.deepEqual(calls.opened, ["wf9"], "lands on the workflow builder");
});

test("workflow builder and tree wire the add-branch route, with copy rules held", () => {
  assert.ok(client.includes('id="wfCreateTree"'), "create canvas button in the branch section");
  assert.ok(client.includes('id="wfCreateTree2"'), "create button in the blocked steps state");
  assert.ok(client.includes("createProcessTreeFlow({})"), "add branch route");
  assert.ok(!client.includes("openMap(null)"), "no unnamed unsaved tree route");
  assert.ok(client.includes('if (dbKey === "workflows:process-maps") { renderProcessTreesPage(); return; }'), "the one process tree renders its custom page, never the generic table");
  assert.ok(client.includes("function renderProcessTreesList()"), "fallback kept for a missing list database");
  assert.ok(!client.includes('id="newSeedBtn">+ New record'), "no giant New record button anywhere");
  const flow = slice("function createProcessTreeFlow", "function renderProcessTreesList");
  assert.ok(!flow.includes("—"), "no em dashes in create copy");
  assert.ok(!/it'?s not|not .{0,40}, it'?s/i.test(flow), "no contrast construction in create copy");
  assert.ok(flow.includes("entityDisplayName"), "business names in copy");
});

test("canonical process database columns match the seed data", () => {
  const seed = JSON.parse(fs.readFileSync(path.join(root, "seed-data/seed.json"), "utf8"));
  for (const dbKey of cats.CATEGORY_DB_KEYS) {
    assert.deepEqual(cats.PROCESS_DB_COLS[dbKey], seed[dbKey].cols, dbKey);
  }
});

test("ensure restores a missing process trees database shell, then stays idempotent", async () => {
  const seedDbs = new Map([["workflows:workflows", true]]);
  const customCols = new Set();
  const db = {
    prepare(sql) {
      return {
        async get(...args) {
          if (sql.includes("FROM seed_dbs")) return seedDbs.has(args[0]) ? { key: args[0] } : undefined;
          if (sql.includes("FROM custom_cols") && sql.includes("col_id")) {
            return customCols.has(args[0] + ":" + args[1]) ? { col_id: args[1] } : undefined;
          }
          if (sql.includes("MAX(position)")) return { m: -1 };
          return undefined;
        },
        async run(...args) {
          if (sql.includes("INSERT INTO seed_dbs")) seedDbs.set(args[0], args[3]);
          if (sql.includes("INSERT INTO custom_cols")) customCols.add(args[0] + ":" + args[1]);
          return {};
        },
      };
    },
  };
  const first = await cats.ensureProcessCategoryColumns(db);
  assert.equal(first.columnsAdded, 2);
  assert.ok(seedDbs.has("workflows:process-maps"), "process trees database restored");
  assert.deepEqual(JSON.parse(seedDbs.get("workflows:process-maps")), cats.PROCESS_DB_COLS["workflows:process-maps"]);
  const second = await cats.ensureProcessCategoryColumns(db);
  assert.deepEqual(second, { columnsAdded: 0, valuesBackfilled: 0 });
});
