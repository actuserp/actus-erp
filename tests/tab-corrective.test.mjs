// Tab corrective batch (Dec 14, 2026): setup panel crash, lock
// visibility, duplicate database sharing, orphan cleanup, copy.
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
const repair = fs.readFileSync(path.join(root, "src/lib/data-repair.ts"), "utf8");

test("setup panel renders color buttons through the shared helper", () => {
  assert.doesNotMatch(crm, /colorBtns/);
  const setup = crm.slice(crm.indexOf("function tabSetupPanelHtml"), crm.indexOf("function tabTemplateViews"));
  assert.match(setup, /tabColorBtnsHtml\(tab\)/);
  assert.match(crm, /function tabColorBtnsHtml\(tab\)/);
  assert.match(crm, /bindTabColorBtns\(\$\("pageInner"\), tab\)/);
  assert.match(crm, /bindTabColorBtns\(\$\("modalBody"\), tab\)/);
});

test("lock toggle at top of main tab page and sidebar header", () => {
  assert.match(crm, /tabLockBtnHtml\(tab, "customTabLockBtn"\)/);
  assert.match(crm, /tabLockBtnHtml\(customParent, "sidebarTabLockBtn"\)/);
  assert.match(crm, /function toggleTabLock\(tab\)/);
  assert.match(crm, /aria-pressed/);
});

test("duplicate refresh seeds the fresh database locally", () => {
  assert.match(crm, /SEED\[t\.target\] = \{ cols:/);
  assert.match(crm, /rows: \[\] \}/);
  assert.match(crm, /WORKSPACE_TABS = WORKSPACE_TABS\.filter/);
});

test("delete dialog copy when there is no data choice", () => {
  assert.match(crm, /This tab holds no database, so there is no data to keep or delete/);
  assert.match(crm, /targets\.length \? "Tab deleted\. Its data was kept\." : "Tab deleted\."/);
});

test("hidden custom databases stay listed in All databases with delete", () => {
  assert.match(crm, /var isOrphanCustom = parts\[0\] === "custom"/);
  assert.match(crm, /data-db-del/);
});

test("repair never deletes a kept database, preview or explicit (Batch E)", () => {
  assert.match(repair, /keptDatabases/);
  assert.match(repair, /const emptyTestOrphans: string\[\] = \[\];/);
  assert.ok(!/if \(!dryRun && emptyTestOrphans\.length\)/.test(repair), "no explicit-repair deletion of kept databases");
  assert.match(repair, /Restore as tab/);
});

function fakeDb() {
  const tabs = [];
  const seedDbs = new Map();
  return {
    tabs, seedDbs,
    exec: async () => {},
    query: async () => ({ rows: [], rowCount: 0 }),
    prepare(sql) {
      return {
        run: async (...p) => {
          if (sql.startsWith("INSERT INTO seed_dbs")) { seedDbs.set(p[0], { key: p[0], module: p[1], sub_key: p[2], cols: p[3] }); return { changes: 1 }; }
          if (sql.startsWith("INSERT INTO workspace_tabs")) {
            tabs.push({ id: p[0], entity: p[1], parent_key: p[2], kind: p[3], label: p[4], icon: p[5], target: p[6], config: p[7], position: p[8], visible: 1 });
            return { changes: 1 };
          }
          if (sql.startsWith("DELETE FROM workspace_tabs WHERE id")) {
            const i = tabs.findIndex((x) => x.id === p[0] && x.entity === p[1]);
            if (i >= 0) tabs.splice(i, 1);
            return { changes: i >= 0 ? 1 : 0 };
          }
          return { changes: 0 };
        },
        all: async (...p) => {
          if (sql.includes("WHERE target = ?")) return tabs.filter((t) => t.target === p[0]).map((t) => ({ id: t.id }));
          if (sql.includes("WHERE parent_key = ?")) return tabs.filter((t) => t.parent_key === p[0] && t.entity === p[1]);
          return [];
        },
        get: async (...p) => {
          if (sql.startsWith("SELECT cols FROM seed_dbs")) return seedDbs.get(p[0]);
          if (sql.includes("FROM seed_dbs WHERE key")) return seedDbs.get(p[0]);
          if (sql.includes("MAX(position)")) return { m: -1 };
          if (sql.startsWith("SELECT parent_key")) return tabs.find((x) => x.id === p[0] && x.entity === p[1]);
          if (sql.startsWith("SELECT id, entity")) return tabs.find((x) => x.id === p[0] && x.entity === p[1]);
          return undefined;
        },
      };
    },
  };
}

test("Fire Tab shape: duplicate gets a fresh empty database, never shared", async () => {
  const db = fakeDb();
  const cols = [["Title"], ["Heat", "chip"], ["Entity", "chip"]];
  db.seedDbs.set("custom:fire-tab", { key: "custom:fire-tab", module: "custom", sub_key: "fire-tab", cols: JSON.stringify(cols) });
  db.tabs.push({ id: "fire1", entity: "Entity 8", parent_key: "", kind: "link", label: "Fire Tab", icon: "emoji:\u{1F525}", target: "custom:fire-tab", config: JSON.stringify({ color: "red" }), position: 900000, visible: 1 });
  const { tab } = await wt.duplicateWorkspaceTab(db, "Entity 8", "fire1", "Brendan Steele");
  assert.equal(tab.kind, "database");
  assert.notEqual(tab.target, "custom:fire-tab");
  assert.deepEqual(JSON.parse(db.seedDbs.get(tab.target).cols), cols);
  // Delete-data on the copy removes only the copy database path:
  // shared-target guard keeps the original out of deletedTargets.
  const out = await wt.deleteWorkspaceTab(db, "Entity 8", tab.id, "Brendan Steele", { deleteData: true });
  assert.deepEqual(out.deletedTargets, [tab.target]);
  assert.ok(db.tabs.some((t) => t.id === "fire1"));
});

test("legacy shared duplicate: delete-data never touches the original", async () => {
  const db = fakeDb();
  db.seedDbs.set("custom:fire-tab", { key: "custom:fire-tab", module: "custom", sub_key: "fire-tab", cols: "[]" });
  db.tabs.push(
    { id: "orig", entity: "Entity 8", parent_key: "", kind: "database", label: "Fire Tab", icon: "table", target: "custom:fire-tab", config: "{}", position: 1, visible: 1 },
    { id: "copy", entity: "Entity 8", parent_key: "", kind: "database", label: "Fire Tab copy", icon: "table", target: "custom:fire-tab", config: "{}", position: 2, visible: 1 }
  );
  const out = await wt.deleteWorkspaceTab(db, "Entity 8", "copy", "Brendan Steele", { deleteData: true });
  assert.deepEqual(out.deletedTargets, []);
  assert.equal(out.dataDeleted, false);
  assert.ok(db.seedDbs.has("custom:fire-tab"));
  assert.ok(db.tabs.some((t) => t.id === "orig"));
});

test("locked tab blocks rename, icon, color, delete; unlock works", async () => {
  const db = fakeDb();
  db.tabs.push({ id: "lock1", entity: "Entity 8", parent_key: "", kind: "page", label: "Locked", icon: "table", target: "", config: JSON.stringify({ locked: true, blocks: [] }), position: 1, visible: 1 });
  await assert.rejects(wt.updateWorkspaceTab(db, "Entity 8", "lock1", { label: "New" }, "B"), /locked/);
  await assert.rejects(wt.updateWorkspaceTab(db, "Entity 8", "lock1", { icon: "star" }, "B"), /locked/);
  await assert.rejects(wt.updateWorkspaceTab(db, "Entity 8", "lock1", { config: { color: "red" } }, "B"), /locked/);
  await assert.rejects(wt.deleteWorkspaceTab(db, "Entity 8", "lock1", "B"), /locked/);
  const unlocked = await wt.updateWorkspaceTab(db, "Entity 8", "lock1", { config: { locked: false } }, "B");
  assert.equal(unlocked.config.locked, undefined);
});
