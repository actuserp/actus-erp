// Collect items 10 and 11 (Dec 16, 2026): one process tree per
// business, Current state only.
//
// - Alternate designs are archived out of Actus by the Doctor
//   consolidation, named in the preview, never deleted silently,
//   and never present in UI copy or API responses.
// - The many existing trees consolidate as branches/workflows under
//   the one tree, preserving steps, costs, and owners. A second
//   preview is empty and applying again changes nothing.
// - The builder lives in Workflows; clicking a branch opens its
//   workflow. Executable workflow features keep working on the
//   Current state.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);
const tree = await import("../src/lib/process-tree.ts");
const exec = await import("../src/lib/process-execution.ts");
const mapsLib = await import("../src/lib/maps.ts");
const stateLib = await import("../src/lib/state.ts");

const client = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
const css = fs.readFileSync(path.join(root, "src/app/erp/crm.css"), "utf8");

function graphWithSteps(count, role = "Office") {
  const steps = Array.from({ length: count }, (_, i) => ({
    id: "s" + i, title: "Step " + (i + 1), role, assigneeKind: "person",
    minutesPerRun: 60, reworkMinutesPerRun: 0, waitMinutesPerRun: 0,
    hourlyRate: 50, timesPerMonth: 10, verified: true,
  }));
  return {
    nodes: [
      { id: "n-start", kind: "start", title: "Start" },
      ...steps.map((s, i) => ({ id: "n" + i, kind: "task", title: s.title, stepId: s.id })),
      { id: "n-end", kind: "end", title: "End" },
    ],
    edges: [],
    steps,
  };
}

// Fifteen existing trees like the seeded install: two carry legacy
// alternate designs, four already have workflows, owners sit on the
// list rows.
function fixtureInput() {
  const titles = [
    "Lead to paid invoice", "Job delivery", "New hire onboarding", "Returns handling",
    "Quote to cash", "Supplier onboarding", "Warranty claim flow", "Month end close",
    "Client onboarding", "Review requests", "Stock count", "Invoice reminders",
    "Estimate follow up", "Crew scheduling", "Payroll run",
  ];
  const maps = titles.map((title, i) => ({
    id: "pm" + (i + 1),
    title,
    seedKey: "pm" + (i + 1),
    entity: "Entity 1",
    current: graphWithSteps((i % 4) + 1, i % 2 ? "Field lead" : "Office"),
    legacyDesigns: i === 0
      ? [{ key: "afterA", graph: graphWithSteps(1) }, { key: "afterB", graph: graphWithSteps(2) }]
      : i === 1
        ? [{ key: "afterC", graph: graphWithSteps(3) }]
        : [],
  }));
  return {
    maps,
    treeRows: titles.map((title, i) => ({
      id: "pm" + (i + 1), title, steps: (i % 4) + 1,
      owner: i % 2 ? "Ron Burgundy" : "Veronica Corningstone", entity: "Entity 1",
    })),
    workflowRows: [1, 2, 3, 4].map((n) => ({
      id: "wf" + n, title: titles[n - 1], role: "Staff", entity: "Entity 1",
    })),
    categories: { pm1: "Demand", pm2: "Supply", pm3: "Operations" },
    workflowMapLinks: { wf1: "pm1", wf2: "pm2", wf3: "pm3", wf4: "pm4" },
    legacyVersions: [
      { id: "pv-old", entity: "Entity 1", mapId: "pm1", designKey: "afterA", graph: graphWithSteps(1) },
    ],
    legacyChoices: [
      { entity: "Entity 1", mapId: "pm2", designKey: "afterC", note: "Picked in the diagnostic" },
    ],
    archivedKeys: new Set(),
  };
}

test("consolidation: fifteen trees become branches of one tree, steps and costs preserved", () => {
  const input = fixtureInput();
  const plan = tree.planProcessTreeConsolidation(input);
  assert.equal(plan.changed, true);
  assert.equal(plan.spines.length, 1, "exactly one spine is created");
  assert.equal(plan.spines[0].entity, "Entity 1");
  const branches = plan.spines[0].graph.nodes.filter((n) => n.kind === "branch");
  assert.equal(branches.length, 15, "every existing tree is a branch");
  const categories = plan.spines[0].graph.nodes.filter((n) => n.kind === "category").map((n) => n.title);
  assert.deepEqual(categories, ["Demand", "Supply", "Operations"]);
  const expectedSteps = input.maps.reduce((sum, m) => sum + m.current.steps.length, 0);
  const expectedCost = input.maps.reduce(
    (sum, m) => sum + m.current.steps.reduce((s, step) => s + exec.stepMonthlyCost(step), 0), 0
  );
  assert.equal(plan.totals["Entity 1"].branches, 15);
  assert.equal(plan.totals["Entity 1"].steps, expectedSteps, "step count preserved");
  assert.equal(plan.totals["Entity 1"].costPerMonth, expectedCost, "cost rollup preserved");
  // Owners ride onto the branch nodes; roles stay on the steps.
  assert.ok(branches.some((b) => b.owner === "Veronica Corningstone"));
  assert.ok(branches.every((b) => b.workflowId), "every branch opens a workflow");
  assert.equal(plan.workflowInserts.length, 11, "trees without a workflow get one created");
  // Named in the preview, with no alternate-design labels in the copy.
  assert.ok(plan.items.some((i) => i.includes("one process tree for Entity 1")));
  assert.ok(plan.items.some((i) => i.includes('"Lead to paid invoice" as a Demand branch')));
  assert.ok(!plan.items.join(" ").match(/Future [ABC]/), "preview copy carries no alternate-design labels");
});

test("consolidation: alternate designs are archived and named, never deleted silently", () => {
  const plan = tree.planProcessTreeConsolidation(fixtureInput());
  const keys = plan.archives.map((a) => a.mapId + "|" + a.designKey).sort();
  assert.deepEqual(keys, ["pm1|afterA", "pm1|afterB", "pm1|version:pv-old", "pm2|afterC", "pm2|choice"]);
  assert.deepEqual(plan.clearLegacyColumns.sort(), ["pm1", "pm2"]);
  assert.ok(plan.items.some((i) => i.includes('Archive the legacy alternate design A of "Lead to paid invoice"')));
  assert.ok(plan.items.some((i) => i.includes("existing runs keep working")));
  assert.deepEqual(plan.deleteChoices, [{ entity: "Entity 1", mapId: "pm2" }]);
  // The archived graph is the whole design, preserved verbatim.
  const archived = plan.archives.find((a) => a.designKey === "afterB");
  assert.equal(JSON.parse(archived.graphJson).steps.length, 2);
});

// Minimal in-memory DB for the consolidation SQL shapes.
function fakeDb(input) {
  const tables = {
    process_maps: input.maps.map((m) => ({
      id: m.id, title: m.title, seed_key: m.seedKey, entity: m.entity,
      current_json: JSON.stringify(m.current),
      after_a_json: m.legacyDesigns.find((d) => d.key === "afterA") ? JSON.stringify(m.legacyDesigns.find((d) => d.key === "afterA").graph) : null,
      after_b_json: m.legacyDesigns.find((d) => d.key === "afterB") ? JSON.stringify(m.legacyDesigns.find((d) => d.key === "afterB").graph) : null,
      after_c_json: m.legacyDesigns.find((d) => d.key === "afterC") ? JSON.stringify(m.legacyDesigns.find((d) => d.key === "afterC").graph) : null,
      updated_at: "2026-12-01", revision: 3,
    })),
    seed_rows: [
      ...input.treeRows.map((r, i) => ({
        db_key: "workflows:process-maps", id: r.id, position: i,
        cells: JSON.stringify([r.id, r.title, String(r.steps), r.owner, "2026-12-01", r.entity]),
      })),
      ...input.workflowRows.map((r, i) => ({
        db_key: "workflows:workflows", id: r.id, position: i,
        cells: JSON.stringify([r.id, r.title, "Manual", 0, "Active", "", r.role, r.entity]),
      })),
    ],
    seed_dbs: [{
      key: "workflows:workflows",
      cols: JSON.stringify([["Workflow"], ["Trigger", "chip"], ["Runs"], ["Status", "chip"], ["Due", "date"], ["Role", "chip"], ["Entity"]]),
    }],
    custom_values: [
      ...Object.entries(input.categories).map(([row_id, value]) => ({
        db_key: "workflows:process-maps", col_id: "category", row_id, value: JSON.stringify(value),
      })),
      ...Object.entries(input.workflowMapLinks).map(([row_id, value]) => ({
        db_key: "workflows:workflows", col_id: "map", row_id, value: JSON.stringify(value),
      })),
    ],
    process_design_archive: [],
    process_versions: input.legacyVersions.map((v) => ({
      id: v.id, entity: v.entity, map_id: v.mapId, phase: v.designKey,
      graph_json: JSON.stringify(v.graph),
    })),
    process_design_choices: input.legacyChoices.map((c) => ({
      entity: c.entity, map_id: c.mapId, chosen_phase: c.designKey, note: c.note,
    })),
    record_meta: [],
  };
  const db = {
    tables,
    async exec(sql) {
      if (/CREATE TABLE IF NOT EXISTS process_design_archive/.test(sql)) return;
      throw new Error("fakeDb exec: " + sql);
    },
    prepare(sql) {
      const q = sql.replace(/\s+/g, " ").trim();
      return {
        async get(...args) { return (await this.all(...args))[0]; },
        async all(...args) {
          if (q.startsWith("SELECT id, title, seed_key, current_json, after_a_json")) return tables.process_maps;
          if (q.startsWith("SELECT revision FROM process_maps")) return [{ revision: 3 }];
          if (q.startsWith("SELECT id, cells FROM seed_rows")) {
            return tables.seed_rows.filter((r) => r.db_key === args[0])
              .sort((a, b) => a.position - b.position)
              .map((r) => ({ id: r.id, cells: r.cells }));
          }
          if (q.startsWith("SELECT db_key, col_id, row_id, value FROM custom_values")) return tables.custom_values;
          if (q.startsWith("SELECT entity, map_id, design_key FROM process_design_archive")) return tables.process_design_archive;
          if (q.startsWith("SELECT id, entity, map_id, phase, graph_json FROM process_versions")) {
            return tables.process_versions.filter((r) => r.phase !== "current");
          }
          if (q.startsWith("SELECT entity, map_id, chosen_phase, note FROM process_design_choices")) {
            return tables.process_design_choices.filter((r) => r.chosen_phase !== "current");
          }
          if (q.startsWith("SELECT cols FROM seed_dbs")) return tables.seed_dbs.filter((r) => r.key === args[0]);
          if (q.startsWith("SELECT id FROM seed_rows")) {
            return tables.seed_rows.filter((r) => r.db_key === "workflows:workflows" && r.id === args[0]).map((r) => ({ id: r.id }));
          }
          if (q.startsWith("SELECT COALESCE(MAX(position)")) {
            const rows = tables.seed_rows.filter((r) => r.db_key === "workflows:workflows");
            return [{ m: rows.reduce((mx, r) => Math.max(mx, r.position), -1) }];
          }
          throw new Error("fakeDb all: " + q);
        },
        async run(...args) {
          if (q.startsWith("INSERT INTO process_design_archive")) {
            const [id, entity, map_id, map_title, design_key, graph_json, archived_at] = args;
            if (!tables.process_design_archive.some((r) => r.entity === entity && r.map_id === map_id && r.design_key === design_key)) {
              tables.process_design_archive.push({ id, entity, map_id, map_title, design_key, graph_json, archived_at });
            }
            return;
          }
          if (q.startsWith("UPDATE process_maps SET after_a_json = NULL")) {
            const row = tables.process_maps.find((r) => r.id === args[0]);
            if (row) { row.after_a_json = null; row.after_b_json = null; row.after_c_json = null; }
            return;
          }
          if (q.startsWith("DELETE FROM process_design_choices")) {
            tables.process_design_choices = tables.process_design_choices
              .filter((r) => !(r.entity === args[0] && r.map_id === args[1]));
            return;
          }
          if (q.startsWith("INSERT INTO seed_rows")) {
            const [id, cells, position] = args;
            tables.seed_rows.push({ db_key: "workflows:workflows", id, cells, position });
            return;
          }
          if (q.startsWith("INSERT INTO record_meta")) { tables.record_meta.push(args); return; }
          if (q.startsWith("INSERT INTO custom_values")) {
            const col_id = q.includes("'category'") ? "category" : "map";
            const [row_id, value] = args;
            const existing = tables.custom_values.find(
              (r) => r.db_key === "workflows:workflows" && r.col_id === col_id && r.row_id === row_id
            );
            if (existing) { if (q.includes("DO UPDATE")) existing.value = value; }
            else tables.custom_values.push({ db_key: "workflows:workflows", col_id, row_id, value });
            return;
          }
          if (q.startsWith("INSERT INTO process_maps")) {
            const [id, title, seed_key, current_json, updated_at, entity] = args;
            if (!tables.process_maps.some((r) => r.id === id)) {
              tables.process_maps.push({
                id, title, seed_key, current_json, entity, updated_at,
                after_a_json: null, after_b_json: null, after_c_json: null, revision: 1,
              });
            }
            return;
          }
          if (q.startsWith("UPDATE process_maps SET current_json")) {
            const [current_json, updated_at, id] = args;
            const row = tables.process_maps.find((r) => r.id === id);
            if (row) { row.current_json = current_json; row.updated_at = updated_at; row.revision += 1; }
            return;
          }
          throw new Error("fakeDb run: " + q);
        },
      };
    },
  };
  return db;
}

test("doctor consolidation applies once: second preview empty, current graphs untouched", async () => {
  const input = fixtureInput();
  const db = fakeDb(input);
  const before = new Map(db.tables.process_maps.map((r) => [r.id, r.current_json]));

  const plan = await tree.planProcessTreeConsolidationFromDb(db);
  assert.equal(plan.changed, true);
  assert.ok(plan.items.length >= 15, "preview names the consolidation");
  await tree.applyProcessTreeConsolidation(db, plan, { actor: "Test", today: "2026-12-16" });

  const spines = db.tables.process_maps.filter((r) => r.seed_key === tree.PROCESS_TREE_SEED_KEY);
  assert.equal(spines.length, 1, "single tree invariant in storage");
  for (const [id, json] of before) {
    assert.equal(db.tables.process_maps.find((r) => r.id === id).current_json, json,
      "Current state graph untouched for " + id);
  }
  assert.equal(db.tables.process_design_archive.length, 5, "alternate designs archived");
  const pm1 = db.tables.process_maps.find((r) => r.id === "pm1");
  assert.equal(pm1.after_a_json, null, "live alternate columns cleared after archiving");
  assert.equal(db.tables.process_versions.length, 1, "published legacy version row kept for its runs");
  assert.equal(db.tables.process_design_choices.length, 0, "legacy choice archived and cleared");
  const workflows = db.tables.seed_rows.filter((r) => r.db_key === "workflows:workflows");
  assert.equal(workflows.length, 15, "every branch has a workflow record");

  const second = await tree.planProcessTreeConsolidationFromDb(db);
  assert.equal(second.changed, false, "second preview is empty");
  assert.deepEqual(second.items, []);
  await tree.applyProcessTreeConsolidation(db, second, { actor: "Test" });
  assert.equal(db.tables.process_maps.filter((r) => r.seed_key === tree.PROCESS_TREE_SEED_KEY).length, 1);
});

test("a branch the user removed stays removed across consolidation", async () => {
  const db = fakeDb(fixtureInput());
  const plan = await tree.planProcessTreeConsolidationFromDb(db);
  await tree.applyProcessTreeConsolidation(db, plan, { today: "2026-12-16" });
  const spine = db.tables.process_maps.find((r) => r.seed_key === tree.PROCESS_TREE_SEED_KEY);
  const graph = JSON.parse(spine.current_json);
  graph.nodes = graph.nodes.filter((n) => n.branchKey !== "pm5");
  graph.edges = graph.edges.filter((e) => !e.to.includes("pm5"));
  graph.removedBranchKeys = ["pm5"];
  spine.current_json = JSON.stringify(graph);
  const again = await tree.planProcessTreeConsolidationFromDb(db);
  assert.equal(again.changed, false, "removed branch is not re-added");
  assert.ok(!again.items.join(" ").includes("Quote to cash"));
});

test("API surface is Current state only", async () => {
  assert.deepEqual(exec.PHASES, ["current"]);
  assert.equal(exec.PHASE_LABELS.current, "Current state");
  const summary = exec.compareDesigns({ current: graphWithSteps(2) });
  assert.equal(summary.length, 1);
  assert.equal(summary[0].label, "Current state");
  assert.ok(!JSON.stringify(summary).match(/Future|after[ABC]/));

  // Publishing an alternate design is refused before any write.
  await assert.rejects(
    () => exec.publishVersion({}, "Entity 1", "pm1", "afterA", graphWithSteps(1), "Ada"),
    /Current state only/
  );
  await assert.rejects(
    () => exec.recordDesignChoice({}, "Entity 1", "pm1", "afterB", "Ada"),
    /Current state only/
  );

  // loadMaps never sends alternate designs to the client.
  const db = {
    prepare(sql) {
      assert.ok(!/after_[abc]_json/.test(sql), "loadMaps does not even read alternate columns");
      return {
        async all() {
          return [{
            id: "pm1", title: "Lead to paid invoice", seed_key: "pm1",
            current_json: JSON.stringify(graphWithSteps(1)),
            updated_at: "2026-12-01", entity: "Entity 1", revision: 2,
          }];
        },
      };
    },
  };
  const loaded = await stateLib.loadMaps(db, ["Entity 1"]);
  assert.ok(!("afterA" in loaded.pm1) && !("afterB" in loaded.pm1) && !("afterC" in loaded.pm1));
  assert.ok(!JSON.stringify(loaded).match(/Future [ABC]/));
});

test("saving a canvas never writes or clears legacy alternate columns", async () => {
  const statements = [];
  const db = {
    async exec() {},
    prepare(sql) {
      statements.push(sql.replace(/\s+/g, " "));
      return {
        async all() { return [{ revision: 1 }]; },
        async get() { return { entity: "Entity 1", revision: 1 }; },
        async run() { return {}; },
      };
    },
  };
  await mapsLib.saveMap(db, {
    id: "pm1", title: "Lead to paid invoice", seedKey: "pm1",
    current: graphWithSteps(1), entity: "Entity 1", revision: 1,
  }, ["Entity 1"]);
  const update = statements.find((s) => s.startsWith("UPDATE process_maps"));
  assert.ok(update && !/after_[abc]_json/.test(update),
    "update leaves legacy columns for the Doctor archive, not a silent wipe");
});

test("UI: one tree page, branch opens workflow, builder under Workflows, no alternate labels", () => {
  assert.ok(!/Future [ABC]/.test(client), "no alternate-design labels in the client");
  assert.ok(!client.includes("tree-card"), "no tree cards");
  assert.ok(!client.includes("data-phase"), "no design state tabs");
  assert.ok(!client.includes("Compare designs"), "no design comparison");
  assert.ok(client.includes("function renderProcessTreesPage()"), "tree page exists");
  assert.ok(client.includes('class="ptree"'), "single visual tree renders");
  assert.ok(client.includes("Demand") && client.includes("Supply") && client.includes("Operations"));
  assert.ok(client.includes("Total cost:"), "cost rollup on the tree");
  assert.ok(client.includes("data-branch-open"), "branch nodes are clickable");
  assert.ok(client.includes("function openBranchWorkflow(branch)"), "branch click opens its workflow");
  assert.ok(client.includes("openWorkflow(branch.workflowId)"));
  assert.ok(client.includes("+ Add branch"), "add branch route");
  assert.ok(client.includes("data-branch-remove"), "remove branch route");
  assert.ok(client.includes('"#/workflows/workflows/canvas/" + state.mapId'),
    "builder canvas routes under Workflows");
  assert.ok(client.includes('parts[2] === "canvas"'), "builder canvas route parses");
  assert.ok(!client.includes("Open builder canvas"), "the workflow page is the builder, no open button");
  assert.ok(client.includes("Publish Current state version"));
  assert.ok(client.includes("Current state only"), "Current state copy present");
  assert.ok(css.includes(".ptree-branches"), "tree layout styles ship");
  const subpages = JSON.parse(fs.readFileSync(path.join(root, "seed-data/subpages.json"), "utf8"));
  const entry = subpages.workflows.find((s) => s.key === "process-maps");
  assert.equal(entry.label, "Process tree", "sidebar names the one tree");
});

test("migration ships the legacy design archive", () => {
  const sql = fs.readFileSync(
    path.join(root, "supabase/migrations/0034_one_process_tree.sql"), "utf8"
  );
  assert.match(sql, /CREATE TABLE IF NOT EXISTS process_design_archive/);
  assert.match(sql, /UNIQUE \(entity, map_id, design_key\)/);
});
