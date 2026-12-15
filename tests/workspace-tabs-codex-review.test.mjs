// Codex automated review of PR #3, verified against main 0603f59.
// All four findings were still present there. Each test names the
// finding it guards.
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
const crm = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");

/* Pull one top-level function out of the client bundle by brace
   balance so the test runs the shipped code, not a copy. */
function extractFn(name) {
  const start = crm.indexOf("function " + name + "(");
  assert.notEqual(start, -1, name + " exists");
  let depth = 0;
  for (let i = crm.indexOf("{", start); i < crm.length; i++) {
    if (crm[i] === "{") depth += 1;
    if (crm[i] === "}") {
      depth -= 1;
      if (depth === 0) return crm.slice(start, i + 1);
    }
  }
  throw new Error("unbalanced " + name);
}

function fakeDb() {
  const tabs = new Map();
  const views = [];
  const seedDbs = new Set();
  const db = {
    exec: async () => {},
    prepare(sql) {
      return {
        get: async (...a) => {
          if (sql.includes("MAX(position)")) {
            let m = -1;
            tabs.forEach((t) => { if (t.entity === a[0] && t.parent_key === a[1]) m = Math.max(m, t.position); });
            return { m };
          }
          if (sql.includes("FROM workspace_tabs")) {
            const row = tabs.get(a[0]);
            return row && row.entity === a[1] ? row : undefined;
          }
          if (sql.includes("FROM seed_dbs")) return seedDbs.has(a[0]) ? { key: a[0] } : undefined;
          return undefined;
        },
        all: async () => [...tabs.values()],
        run: async (...a) => {
          if (sql.startsWith("INSERT INTO workspace_tabs")) {
            tabs.set(a[0], { id: a[0], entity: a[1], parent_key: a[2], kind: a[3], label: a[4], icon: a[5], target: a[6], config: a[7], position: a[8], visible: 1 });
          } else if (sql.startsWith("INSERT INTO seed_dbs")) seedDbs.add(a[0]);
          else if (sql.startsWith("INSERT INTO views")) {
            views.push({ dbKey: a[0], id: a[1], name: a[2], type: a[3], groupBy: a[4], dateBy: a[5], addressBy: a[6] });
          } else if (sql.startsWith("UPDATE workspace_tabs SET label")) {
            const row = tabs.get(a[6]);
            Object.assign(row, { label: a[0], icon: a[1], visible: a[2], config: a[3], position: a[4], parent_key: a[5] });
          } else if (sql.startsWith("UPDATE workspace_tabs")) {
            const row = tabs.get(a[5]);
            if (row) Object.assign(row, { kind: a[0], label: a[1], icon: a[2], target: a[3], config: a[4] });
          }
          return { changes: 1 };
        },
      };
    },
  };
  return { db, tabs, views, seedDbs };
}

test("finding 1: tab position persists through update and reload", async () => {
  const { db, tabs } = fakeDb();
  const tab = await wt.createWorkspaceTab(db, {
    entity: "Demo Company", parentKey: "", kind: "page", label: "Notes", icon: "doc", actor: "Tester",
  });
  const moved = await wt.updateWorkspaceTab(db, "Demo Company", tab.id, { position: 5000 }, "Tester");
  assert.equal(moved.position, 5000);
  // The stored row is what a reload reads.
  assert.equal(tabs.get(tab.id).position, 5000);
  const listed = await wt.listWorkspaceTabs(db);
  assert.equal(listed.find((t) => t.id === tab.id).position, 5000);
  // A fresh rail tab starts in the bottom zone, never near the top.
  assert.ok(tab.position >= 900000, "fresh rail tab appends at the bottom");
});

test("finding 2: rail positions mean one place, second and past first stick", () => {
  const railCustomKey = new Function(extractFn("railCustomKey") + "; return railCustomKey;")();
  const railPositionsForOrder = new Function(extractFn("railPositionsForOrder") + "; return railPositionsForOrder;")();
  const M = (id) => ({ kind: "module", id });
  const C = (id) => ({ kind: "custom", id });
  // Reload simulation: modules at index times 10000, customs read
  // back through railCustomKey, merged sort must equal the order
  // the user left.
  function reloadOrder(items) {
    const positions = railPositionsForOrder(items);
    let ci = 0;
    const keyed = items.map((it, i) => {
      if (it.kind === "module") return { id: it.id, key: items.slice(0, i).filter((x) => x.kind === "module").length * 10000 };
      const pos = positions[ci];
      ci += 1;
      assert.ok(!(pos >= 0 && pos < 1000), "no position in the legacy bottom range: " + pos);
      return { id: it.id, key: railCustomKey({ position: pos }) };
    });
    return keyed.sort((a, b) => a.key - b.key).map((x) => x.id);
  }
  // Second position in the rail.
  assert.deepEqual(reloadOrder([M("crm"), C("tab"), M("projects"), M("processes")]),
    ["crm", "tab", "projects", "processes"]);
  // Past the first module, at the very top.
  assert.deepEqual(reloadOrder([C("tab"), M("crm"), M("projects")]),
    ["tab", "crm", "projects"]);
  // Bottom, and several customs sharing one gap.
  assert.deepEqual(reloadOrder([M("crm"), M("projects"), C("a"), C("b")]),
    ["crm", "projects", "a", "b"]);
  assert.deepEqual(reloadOrder([M("crm"), C("a"), C("b"), C("c"), M("projects")]),
    ["crm", "a", "b", "c", "projects"]);
  assert.deepEqual(reloadOrder([C("a"), C("b"), M("crm")]), ["a", "b", "crm"]);
});

test("finding 2: move up into second place saves that order", () => {
  let saved = null;
  const items = [
    { kind: "module", id: "crm" },
    { kind: "module", id: "projects" },
    { kind: "custom", id: "tab", tab: { id: "tab" } },
  ];
  const move = new Function("railItems", "saveRailOrder", "toast",
    extractFn("moveRailCustomTab") + "; return moveRailCustomTab;")(
    () => items.slice(), (order) => { saved = order.map((x) => x.id); }, () => {});
  assert.equal(move({ id: "tab" }, -1), true);
  assert.deepEqual(saved, ["crm", "tab", "projects"]);
});

test("finding 3: Staff keeps database creation in assigned modules", () => {
  const assigned = ["crm", "projects", "workflows", "meetings", "databases"];
  const canEditDb = new Function(
    "isPreviewing", "currentUserRole", "effectiveUserName", "customTabForDbKey",
    "rawSub", "roleCanEdit", "canChangeTabs",
    extractFn("canEditDb") + "; return canEditDb;")(
    () => false,
    () => "Staff",
    () => "Sam Staff",
    () => null,
    (mod, key) => (key === "tasks" || key === "process-maps" ? { db: key } : null),
    (role, key) => role === "Staff" && assigned.indexOf(String(key).split(":")[0]) !== -1,
    () => false // Staff cannot change tabs
  );
  // Bare module keys drive the + New database button.
  assert.equal(canEditDb("projects"), true);
  assert.equal(canEditDb("workflows"), true);
  assert.equal(canEditDb("crm"), true);
  assert.equal(canEditDb("sales"), false);
  // Kept custom databases still need a workspace editor.
  assert.equal(canEditDb("custom:kept-db"), false);
  // Seeded databases keep the role matrix answer.
  assert.equal(canEditDb("projects:tasks"), true);
});

test("finding 4: template calendars bind to the template date column", async () => {
  for (const [name, dateCol] of [["task-tracker", "c3"], ["content-calendar", "c3"]]) {
    const views = wt.tabDatabaseViews(wt.TAB_TEMPLATES[name].cols);
    const cal = views.find((v) => v.type === "calendar");
    assert.equal(cal.dateBy, dateCol, name + " calendar reads its date column");
    // A dated record shows on its date through that binding.
    const row = ["Ship it", "Open", "Sam", "2026-12-20", "High", "Demo Company"];
    assert.equal(row[Number(cal.dateBy.slice(1))], "2026-12-20");
  }
  // Blank database keeps its own bindings.
  const blank = wt.tabDatabaseViews(wt.TAB_DATABASE_COLS);
  assert.equal(blank.find((v) => v.type === "calendar").dateBy, "c2");
  assert.equal(blank.find((v) => v.type === "map").addressBy, "c3");
  // Inventory map binds to Location, contacts has no date to bind.
  const inv = wt.tabDatabaseViews(wt.TAB_TEMPLATES.inventory.cols);
  assert.equal(inv.find((v) => v.type === "map").addressBy, "c3");
  const contacts = wt.tabDatabaseViews(wt.TAB_TEMPLATES.contacts.cols);
  assert.equal(contacts.find((v) => v.type === "calendar").dateBy, null);

  // Server insert path: configuring a template stores c3.
  const { db, views } = fakeDb();
  const tab = await wt.createWorkspaceTab(db, {
    entity: "Demo Company", parentKey: "", kind: "page", label: "Untitled tab", icon: "table",
    config: { setup: true, blocks: [{ type: "text", text: "" }] }, actor: "Tester",
  });
  await wt.configureWorkspaceTab(db, "Demo Company", tab.id,
    { kind: "database", template: "content-calendar", label: "Content" }, "Tester");
  assert.equal(views.find((v) => v.type === "calendar").dateBy, "c3");

  // Client VIEW_STORE init derives the same bindings.
  const tabTemplateViews = new Function(extractFn("tabTemplateViews") + "; return tabTemplateViews;")();
  const clientViews = tabTemplateViews([["Title"], ["Status", "chip"], ["Owner", "person"], ["Due", "date"], ["Priority", "chip"], ["Entity", "chip"]]);
  assert.equal(clientViews.find((v) => v.type === "calendar").dateBy, "c3");
  assert.match(crm, /VIEW_STORE\[res\.tab\.target\] = tabTemplateViews\(SEED\[res\.tab\.target\]\.cols\);/);
});
