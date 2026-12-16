// Evening sweep fix batch (Dec 13, 2026): regression tests for the
// 12 defects in actus-bug-sweep-2026-12-13-evening.md.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const app = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
const css = fs.readFileSync(path.join(root, "src/app/erp/crm.css"), "utf8");
const subpages = JSON.parse(fs.readFileSync(path.join(root, "seed-data/subpages.json"), "utf8"));
const seed = JSON.parse(fs.readFileSync(path.join(root, "seed-data/seed.json"), "utf8"));
const wt = await import("../src/lib/workspace-tabs.ts");
const audit = await import("../src/lib/audit-view.ts");
const repair = await import("../src/lib/data-repair.ts");

const slugify = (label) => label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const derivedKey = (sub) => sub.db || sub.key || slugify(sub.label || "");

function extractFn(src, name) {
  const start = src.indexOf("      function " + name + "(");
  assert.ok(start !== -1, "missing function " + name);
  const next = src.indexOf("\n      function ", start + 10);
  assert.ok(next !== -1, "unterminated function " + name);
  return src.slice(start, next);
}

test("defect 3: every starter sub-tab resolves to a real subpage key", () => {
  for (const [moduleId, keys] of Object.entries(wt.STARTER_SUBS)) {
    const derived = new Set((subpages[moduleId] || []).map(derivedKey));
    for (const key of keys) assert.ok(derived.has(key), `${moduleId}:${key} has no matching subpage`);
  }
  const constraints = subpages.reporting.find((s) => s.label === "Constraints");
  assert.equal(constraints.key, "constraint-finder");
  assert.match(app, /reporting:constraints/); // stored-pick alias
});

test("defects 1 and 2: channels overview count and pane freshness wiring", () => {
  assert.match(app, /overviewCount/);
  assert.match(app, /CH\.messagesChannelId/);
  assert.match(app, /CH\.refreshQueued/);
  assert.match(app, /Loading messages/);
  assert.doesNotMatch(app, /overviewCount: CH\.unread/);
});

test("defects 4 and 5: module switch is a bulk action, single-tab stays single", () => {
  assert.match(app, /turning (the )?module on shows all|shows all its tabs|all tabs/i);
  assert.match(app, /explicit Off for every other|every other currently-off|other.*sub-tab/i);
});

test("defect 6: new records stamp the signed-in user, never Ron Burgundy", () => {
  assert.doesNotMatch(app, /createdBy: "Ron Burgundy"/);
  assert.doesNotMatch(app, /lastEditedBy: "Ron Burgundy"/);
  assert.match(app, /function stampMeta\(/);
  assert.match(app, /stampMeta[\s\S]{0,400}currentUserName\(\)/);
  assert.doesNotMatch(app, /Sample record from the seeded data\./);
});

test("defect 7: audit viewer shows business names, filters by name or tag", async () => {
  const entities = [
    ["ent8", "Entity 8", "Demo Company"],
    ["ent5", "Entity 5", "Murphy Bed Plans"],
  ];
  const trail = [
    ["a1", 'Edited "Sidebar settings for Entity 8" in Settings · Entity 8', "Sidebar settings for Entity 8", "Brendan Steele", "2026-12-13", ""],
    ["a2", 'Created "Page" in Website · Entity 5', "Page", "Brendan Steele", "2026-12-13", ""],
    ["a3", 'Edited "Thing" in Settings · Entity 99', "Thing", "Brendan Steele", "2026-12-13", ""],
  ];
  const db = {
    prepare(sql) {
      return {
        async all(...args) {
          if (sql.includes("users:entities")) return entities.map((cells) => ({ cells: JSON.stringify(cells) }));
          if (sql.includes("users:users")) return [];
          if (args[0] === "users:audit-trail" || sql.includes("audit")) {
            return trail.map((cells, i) => ({ id: cells[0], cells: JSON.stringify(cells), position: i }));
          }
          return [];
        },
        async get() { return undefined; },
      };
    },
  };
  const all = await audit.listAuditEntries(db, {}, 50, 0);
  assert.equal(all.total, 3);
  const byId = Object.fromEntries(all.entries.map((e) => [e.id, e]));
  assert.equal(byId.a1.entity, "Demo Company");
  assert.equal(byId.a1.entityTag, "Entity 8");
  assert.doesNotMatch(byId.a1.change, /Entity \d+/);
  assert.doesNotMatch(byId.a1.record, /Entity \d+/);
  assert.equal(byId.a2.entity, "Murphy Bed Plans");
  assert.equal(byId.a3.entity, "Another business");
  assert.equal((await audit.listAuditEntries(db, { entity: "Demo Company" }, 50, 0)).total, 1);
  assert.equal((await audit.listAuditEntries(db, { entity: "Entity 8" }, 50, 0)).total, 1);
  const options = await audit.auditFilterOptions(db);
  assert.ok(options.entities.includes("Demo Company"));
  assert.ok(!options.entities.some((e) => /^Entity \d+$/.test(e)));
});

test("defects 8 and 9: seedRowVisible scopes must-scope tables and journal lines", () => {
  const SEED = {
    "users:entities": { cols: [["Entity"], ["Legal name"], ["Tax ID"], ["Currency"], ["Fiscal year end"], ["Invoice prefix"], ["Bank accounts"], ["Status"]],
      rows: [["ent8", "Entity 8", "Demo Company", "", "USD", "", "", "", "Demo"], ["ent2", "Entity 2", "Business Process Improvement Consultant", "", "USD", "", "", "", "Active"]] },
    "website:pages": { cols: [["Page"]], rows: [["w1", "Murphy bed plans"]] },
    "website:templates": { cols: [["Template"]], rows: [["t1", "Landing"]] },
    "databases:verticals": { cols: [["Vertical"]], rows: [["v1", "Trades"]] },
    "integrations:stripe-settings": { cols: [["Setting"]], rows: [["s1", "Key"]] },
    "reporting:dashboards": { cols: [["Dashboard"]], rows: [["d1", "Overview"]] },
    "accounting:journal-entries": { cols: [["Entry"], ["Entity", "chip"]], rows: [["je1", "JE-1", "Entity 8"], ["je2", "JE-2", "Entity 2"]] },
    "accounting:journal-lines": { cols: [["Line"], ["Entry"]], rows: [["jl1", "Line 1", "je1"], ["jl2", "Line 2", "je2"], ["jl3", "Line 3", "missing"]] },
  };
  const state = { activeEntity: "Entity 2" };
  const body =
    extractFn(app, "entityList") + extractFn(app, "entityTagOf") +
    extractFn(app, "demoHomeTag") + extractFn(app, "seedRowVisible") +
    "\nreturn { seedRowVisible, demoHomeTag };";
  const factory = new Function("SEED", "state", "canAccessEntity", body);
  const { seedRowVisible, demoHomeTag } = factory(SEED, state, () => true);
  assert.equal(demoHomeTag(), "Entity 8");
  // Non-Demo: must-scope untagged rows hidden, shared reference visible.
  assert.equal(seedRowVisible("website:pages", SEED["website:pages"].rows[0]), false);
  assert.equal(seedRowVisible("integrations:stripe-settings", SEED["integrations:stripe-settings"].rows[0]), false);
  assert.equal(seedRowVisible("reporting:dashboards", SEED["reporting:dashboards"].rows[0]), false);
  assert.equal(seedRowVisible("website:templates", SEED["website:templates"].rows[0]), true);
  assert.equal(seedRowVisible("databases:verticals", SEED["databases:verticals"].rows[0]), true);
  // Journal lines follow their entry.
  assert.equal(seedRowVisible("accounting:journal-lines", SEED["accounting:journal-lines"].rows[0]), false);
  assert.equal(seedRowVisible("accounting:journal-lines", SEED["accounting:journal-lines"].rows[1]), true);
  assert.equal(seedRowVisible("accounting:journal-lines", SEED["accounting:journal-lines"].rows[2]), false);
  state.activeEntity = "Entity 8";
  assert.equal(seedRowVisible("website:pages", SEED["website:pages"].rows[0]), true);
  assert.equal(seedRowVisible("accounting:journal-lines", SEED["accounting:journal-lines"].rows[0]), true);
  assert.equal(seedRowVisible("accounting:journal-lines", SEED["accounting:journal-lines"].rows[1]), false);
  assert.equal(seedRowVisible("accounting:journal-lines", SEED["accounting:journal-lines"].rows[2]), true);
});

test("defect 8: dashboards and saved searches are Demo-home when untagged", () => {
  const state = { activeEntity: "Entity 2" };
  const DASH_LAYOUTS = [{ id: "a", entity: null }, { id: "b", entity: "Entity 2" }, { id: "c", entity: "Entity 1" }];
  const SAVED_SEARCHES = [
    { id: "s1", kind: "chart", entity: null },
    { id: "s2", kind: "chart", entity: "Entity 2" },
    { id: "s3", kind: "report", entity: "Entity 8" },
  ];
  const entityList = () => [{ tag: "Entity 8", status: "Demo" }, { tag: "Entity 2", status: "Active" }];
  const body =
    extractFn(app, "demoHomeTag") + extractFn(app, "belongsToActiveEntity") +
    extractFn(app, "visibleDashboards") + extractFn(app, "visibleSavedSearches") +
    "\nreturn { visibleDashboards, visibleSavedSearches };";
  const { visibleDashboards, visibleSavedSearches } = new Function(
    "state", "DASH_LAYOUTS", "SAVED_SEARCHES", "entityList", body
  )(state, DASH_LAYOUTS, SAVED_SEARCHES, entityList);
  assert.deepEqual(visibleDashboards().map((d) => d.id), ["b"]);
  assert.deepEqual(visibleSavedSearches("chart").map((s) => s.id), ["s2"]);
  state.activeEntity = "Entity 8";
  assert.deepEqual(visibleDashboards().map((d) => d.id), ["a", "c"]);
  assert.deepEqual(visibleSavedSearches("chart").map((s) => s.id), ["s1"]);
  assert.deepEqual(visibleSavedSearches("report").map((s) => s.id), ["s3"]);
});

test("defect 8: seed shape carries Entity on the newly scoped tables", () => {
  for (const key of [
    "reporting:dashboards", "reporting:reports", "integrations:stripe-settings",
    "integrations:wire-settings", "website:seo-settings", "website:menus",
    "website:post-seo", "website:field-groups", "databases:custom-fields-and-forms",
    "website:ai-change-log", "website:mcp-tokens", "reporting:ai-insights",
  ]) {
    const table = seed[key];
    assert.ok(table, key + " exists");
    const idx = table.cols.findIndex((c) => c[0] === "Entity");
    assert.ok(idx >= 0, key + " has an Entity column");
    for (const row of table.rows) assert.equal(row[idx + 1], "Entity 1", key + " row tagged");
  }
  assert.ok(fs.existsSync(path.join(root, "supabase/migrations/0019_saved_search_entity.sql")));
});

test("defect 8: repair plan upgrades old-shape tables and retags Murphy website rows", () => {
  const bundle = repair.readRepairSeedBundle(path.join(root, "seed-data"));
  const tables = new Map();
  const put = (key, cols, rows) => tables.set(key, { cols, rows: new Map(rows.map((r) => [r[0], r])) });
  put("users:entities",
    [["Entity"], ["Legal name"], ["Tax ID"], ["Currency"], ["Fiscal year end"], ["Invoice prefix"], ["Bank accounts"], ["Status"]],
    [["ent2", "Entity 2", "Business Process Improvement Consultant", "", "USD", "", "", "", "Active"],
     ["ent5", "Entity 5", "Murphy Bed Plans", "", "USD", "", "", "", "Active"],
     ["ent8", "Entity 8", "Demo Company", "", "USD", "", "", "", "Demo"]]);
  // Old-shape website table: seed columns minus Entity, one Murphy row.
  const pagesSeed = bundle.seed["website:pages"];
  const oldCols = pagesSeed.cols.filter((c) => c[0] !== "Entity");
  const murphy = pagesSeed.rows.find((r) => /murphy/i.test(JSON.stringify(r))) || pagesSeed.rows[0];
  const oldRow = [murphy[0]];
  pagesSeed.cols.forEach((c, i) => { if (c[0] !== "Entity") oldRow.push(murphy[i + 1]); });
  put("website:pages", oldCols, [oldRow]);
  const plan = repair.planSweepRepair(tables, new Map(), bundle);
  assert.ok(plan.colUpdates.some((u) => u.dbKey === "website:pages"), "website:pages columns upgraded");
  const entityIdx = pagesSeed.cols.findIndex((c) => c[0] === "Entity");
  const updated = plan.updates.find((u) => u.dbKey === "website:pages" && u.id === murphy[0]);
  assert.ok(updated, "existing website row retagged, not deleted");
  assert.equal(updated.cells[entityIdx + 1], /murphy/i.test(JSON.stringify(murphy)) ? "Entity 5" : "Entity 8");
  assert.ok(!plan.deletes.some((d) => d.dbKey === "website:pages"), "no website rows deleted");
});

test("defects 10 and 12: channel polish wiring", () => {
  assert.match(app, /Type the channel name here/);
  assert.match(app, /It will show as #/);
  assert.match(app, /lowercase/i);
  assert.match(app, /membersFlow\(/);
  assert.match(app, /No records yet\./);
  assert.match(app, /Marketing\/advertising/);
  assert.doesNotMatch(app, /"marketing\/advertising"/);
  assert.match(css, /\.toast \{[^}]*z-index: 1000/);
  // Library opens the Widget Library (collect item, Dec 15 2026),
  // not the SOP library under Processes.
  assert.match(app, /key === "library"[\s\S]{0,500}window\.location\.href = "\/widgets\?entity="/);
  assert.match(app, /el\.innerHTML = ""; \/\* clear the Loading placeholder/);
});

test("defect 12: mention highlight is boundary aware", () => {
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const CH = { team: [{ name: "Veronica Corningstone" }] };
  const body = extractFn(app, "chBodyHtml") + "\nreturn chBodyHtml;";
  const chBodyHtml = new Function("esc", "CH", body)(esc, CH);
  assert.match(chBodyHtml("hi @Veronica Corningstone the plan"), /ch-mention/);
  assert.doesNotMatch(chBodyHtml("hi @Veronica Corningstonethe plan"), /ch-mention/);
});

test("defect 11: website editor has an Actus block reorder panel", () => {
  const editor = fs.readFileSync(path.join(root, "src/components/website/WebsiteEditor.tsx"), "utf8");
  assert.match(editor, /moveBlock/);
  assert.match(editor, /Move up/);
  assert.match(editor, /Move down/);
  assert.match(editor, /Blocks in order/);
});
