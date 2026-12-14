// Emoji picker + residual fix batch (Dec 14, 2026).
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
const wt = await import("../src/lib/workspace-tabs.ts");
const admin = await import("../src/lib/website/admin.ts");

test("fire emoji and friends persist as emoji:<glyph>", () => {
  assert.equal(wt.cleanTabIcon("emoji:\u{1F525}"), "emoji:\u{1F525}");
  assert.equal(wt.cleanTabIcon("emoji:\u{1F680}"), "emoji:\u{1F680}");
  assert.equal(wt.cleanTabIcon("emoji:\u{2764}\uFE0F"), "emoji:\u{2764}\uFE0F");
  assert.equal(wt.cleanTabIcon("grid"), "grid");
  assert.equal(wt.cleanTabIcon("star"), "star");
});

test("picker is scoped: no fixed ids, modal and inline cannot collide", () => {
  assert.doesNotMatch(app, /id=\\?"mTabIcon/);
  assert.match(app, /data-icon-picker/);
  assert.match(app, /function bindIconPicker\(root, onSelect\)/);
  assert.match(app, /bindIconPicker\(\$\("modalBody"\)/);
  assert.match(app, /bindIconPicker\(\$\("pageInner"\)/);
  assert.match(app, /iconPickerValue\(\$\("modalBody"\)\)/);
  // Save on select plus explicit save, keyboard selection, ring.
  assert.match(app, /function saveTabIcon\(tab, value\)/);
  assert.match(app, /e\.key === "Enter" \|\| e\.key === " "/);
  assert.match(app, /classList\.toggle\("selected", sel\)/);
  assert.match(app, /aria-pressed/);
});

test("entity numbers never render: slug form and linked-record fallback", () => {
  assert.ok(app.includes("entity[-_ ]"));
  assert.match(app, /function relFallbackName[\s\S]{0,400}entityDisplayName\("Entity " \+ n\)/);
  const constraintsPage = fs.readFileSync(path.join(root, "src/app/constraints/page.tsx"), "utf8");
  assert.match(constraintsPage, /entityName/);
  assert.doesNotMatch(constraintsPage, /in \$\{analysis\.entity\}/);
});

test("shared catalogs are labeled shared with every business", () => {
  assert.match(app, /SHARED_CATALOG_DBKEYS/);
  assert.match(app, /"databases:verticals": true/);
  assert.match(app, /"website:templates": true/);
  assert.match(app, /"users:audit-trail": true/);
  assert.match(app, /Shared with every business/);
});

test("Entity cell preserved when a writer rebuilds a row short", async () => {
  const cols = [["Group"], ["Post type"], ["Fields"], ["Entity", "chip"]];
  const db = {
    prepare(sql) {
      return {
        async get() {
          if (sql.includes("seed_dbs")) return { cols: JSON.stringify(cols) };
          return undefined;
        },
        async all() { return []; },
        async run() {},
      };
    },
  };
  const existing = ["wc-fg-1", "Hero", "page", "[]", "Entity 8"];
  const rebuilt = ["wc-fg-1", "Hero 2", "page", "[]"];
  const out = await admin.withPreservedEntityCell(db, "website:field-groups", rebuilt, existing);
  assert.equal(out[4], "Entity 8");
  assert.equal(out[1], "Hero 2");
  const explicit = await admin.withPreservedEntityCell(db, "website:field-groups", [...rebuilt, "Entity 5"], existing);
  assert.equal(explicit[4], "Entity 5");
  const fresh = await admin.withPreservedEntityCell(db, "website:mcp-tokens", ["t1", "Claude"], null);
  assert.equal(fresh.length, 5);
});

test("token and AI log writers carry the entity", () => {
  const website = fs.readFileSync(path.join(root, "src/lib/website.ts"), "utf8");
  assert.match(website, /withPreservedEntityCell/);
  assert.match(website, /auth\.entity \?\? ""/);
  assert.match(website, /entity: String\(row\.cells\[6\]/);
});

test("rename Fire Tab and back persists (fixture, not live data)", async () => {
  const row = {
    id: "tab-fire", entity: "Entity 8", parent_key: "", kind: "page",
    label: "Fire Tab", icon: "emoji:\u{1F525}", target: "",
    config: JSON.stringify({ blocks: [] }), position: 900000, visible: 1,
  };
  const db = {
    prepare(sql) {
      return {
        async get() { return sql.includes("workspace_tabs") ? { ...row } : undefined; },
        async all() { return []; },
        async run(...args) {
          if (sql.startsWith("UPDATE workspace_tabs")) { row.label = args[0]; row.icon = args[1]; }
        },
      };
    },
    async exec() {},
  };
  let tab = await wt.updateWorkspaceTab(db, "Entity 8", "tab-fire", { label: "Flame Tab" }, "Brendan Steele");
  assert.equal(tab.label, "Flame Tab");
  assert.equal(row.label, "Flame Tab");
  assert.equal(row.icon, "emoji:\u{1F525}");
  tab = await wt.updateWorkspaceTab(db, "Entity 8", "tab-fire", { label: "Fire Tab" }, "Brendan Steele");
  assert.equal(tab.label, "Fire Tab");
  assert.equal(row.label, "Fire Tab");
  // Inline rename, setup rename, modal rename, container copy.
  assert.match(app, /function saveTabRename\(tab, name\)/);
  assert.match(app, /customTabRenameBtn/);
  assert.match(app, /setupName\.addEventListener\("change"/);
  assert.match(app, /Main tab, a container for its sub-tabs/);
});

test("add-a-tab rail button is a plain plus with Add a tab tooltip", () => {
  assert.match(app, /railAddTabBtn" title="Add a tab" aria-label="Add a tab"/);
  assert.match(app, /smallIcon\("plus"\)/);
  const icons = JSON.parse(fs.readFileSync(path.join(root, "seed-data/icons.json"), "utf8"));
  assert.match(icons.plus, /M12 5v14M5 12h14/);
});

test("duplicate tab setup without records, color dot persists", async () => {
  assert.equal(wt.cleanTabColor("red"), "red");
  assert.equal(wt.cleanTabColor("chartreuse"), "");
  const tabs = new Map([
    ["tab-fire", { id: "tab-fire", entity: "Entity 8", parent_key: "", kind: "page", label: "Fire Tab", icon: "emoji:\u{1F525}", target: "", config: JSON.stringify({ blocks: [{ type: "heading", text: "Hi" }], color: "red" }), position: 900000, visible: 1 }],
    ["tab-sub", { id: "tab-sub", entity: "Entity 8", parent_key: "tab-fire", kind: "link", label: "Deals link", icon: "star", target: "crm:deals", config: "{}", position: 0, visible: 1 }],
  ]);
  const db = {
    prepare(sql) {
      return {
        async get(...args) {
          if (sql.includes("MAX(position)")) return { m: 900000 };
          if (sql.includes("workspace_tabs")) return tabs.get(args[0]) ? { ...tabs.get(args[0]) } : undefined;
          return undefined;
        },
        async all(...args) {
          if (sql.includes("parent_key = ?")) return [...tabs.values()].filter((t) => t.parent_key === args[0]).map((t) => ({ id: t.id }));
          return [];
        },
        async run(...args) {
          if (sql.startsWith("INSERT INTO workspace_tabs")) {
            tabs.set(args[0], { id: args[0], entity: args[1], parent_key: args[2], kind: args[3], label: args[4], icon: args[5], target: args[6], config: args[7], position: args[8], visible: 1 });
          }
        },
      };
    },
    async exec() {},
  };
  const out = await wt.duplicateWorkspaceTab(db, "Entity 8", "tab-fire", "Brendan Steele");
  assert.equal(out.tab.label, "Fire Tab copy");
  assert.equal(out.tab.icon, "emoji:\u{1F525}");
  assert.equal(out.tab.config.color, "red");
  assert.equal(out.tabs.length, 2);
  assert.equal(out.tabs[1].label, "Deals link");
  assert.equal(out.tabs[1].parentKey, out.tab.id);
  // Color update merges, keeps blocks.
  const upd = await wt.updateWorkspaceTab(db, "Entity 8", out.tab.id, { config: { color: "blue" } }, "Brendan Steele");
  assert.equal(upd.config.color, "blue");
  assert.equal(upd.config.blocks[0].text, "Hi");
  assert.match(app, /mTabDuplicateBtn/);
  assert.match(app, /data-tab-color/);
  assert.match(app, /tabColorDot/);
  assert.match(app, /Deleting this main tab also deletes its/);
  assert.match(app, /Keep the data\. The tab goes away/);
  assert.match(app, /Delete the data too/);
});

test("lock toggle prevents rename, delete, icon, color until unlocked", async () => {
  const row = { id: "tab-fire", entity: "Entity 8", parent_key: "", kind: "page", label: "Fire Tab", icon: "emoji:\u{1F525}", target: "", config: JSON.stringify({ blocks: [], locked: true }), position: 900000, visible: 1 };
  const db = {
    prepare(sql) {
      return {
        async get() { return sql.includes("workspace_tabs") ? { ...row } : undefined; },
        async all() { return []; },
        async run(...args) { if (sql.startsWith("UPDATE workspace_tabs")) { row.label = args[0]; row.icon = args[1]; row.config = args[4]; } },
      };
    },
    async exec() {},
  };
  await assert.rejects(() => wt.updateWorkspaceTab(db, "Entity 8", "tab-fire", { label: "Nope" }, "Brendan Steele"), /locked/);
  await assert.rejects(() => wt.updateWorkspaceTab(db, "Entity 8", "tab-fire", { icon: "star" }, "Brendan Steele"), /locked/);
  await assert.rejects(() => wt.updateWorkspaceTab(db, "Entity 8", "tab-fire", { config: { color: "red" } }, "Brendan Steele"), /locked/);
  await assert.rejects(() => wt.deleteWorkspaceTab(db, "Entity 8", "tab-fire", "Brendan Steele"), /locked/);
  const unlocked = await wt.updateWorkspaceTab(db, "Entity 8", "tab-fire", { config: { locked: false } }, "Brendan Steele");
  assert.equal(unlocked.config.locked, undefined);
  const renamed = await wt.updateWorkspaceTab(db, "Entity 8", "tab-fire", { label: "Flame Tab" }, "Brendan Steele");
  assert.equal(renamed.label, "Flame Tab");
  assert.match(app, /customTabLockBtn/);
  assert.match(app, /Lock this tab so it cannot be renamed, deleted, or restyled/);
  // No pin, move-business, description, recent, or collapse-all controls.
  assert.doesNotMatch(app, /Collapse all/);
});
