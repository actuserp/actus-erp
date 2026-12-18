// Custom tabs polish and fix batch (Dec 13, 2026).
//
// Visual icon picker with emoji, plus the seven defects from the
// live workflow test: single-tab toggle enabling a whole module,
// custom database tab 404 on reload, silent rail reorder, hidden
// search result not opening, dashboard widget editing the shared
// chart, kept custom database with no delete, and starter restore
// not reproducing the seeded starter set.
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
const css = fs.readFileSync(path.join(root, "src/app/erp/crm.css"), "utf8");
const route = fs.readFileSync(path.join(root, "src/app/api/workspace-tabs/route.ts"), "utf8");

test("icon storage: named icons and emoji accepted, junk falls back", () => {
  assert.equal(wt.cleanTabIcon("star"), "star");
  assert.equal(wt.cleanTabIcon("emoji:\u{1F680}"), "emoji:\u{1F680}");
  assert.equal(wt.cleanTabIcon("emoji:\u{2764}\uFE0F"), "emoji:\u{2764}\uFE0F");
  assert.equal(wt.cleanTabIcon("emoji:<script>"), "table");
  assert.equal(wt.cleanTabIcon("emoji:hello"), "table");
  assert.equal(wt.cleanTabIcon("not-an-icon"), "table");
  assert.equal(wt.cleanTabIcon(""), "table");
});

test("visual icon picker: filter, grid, tooltips, selected state, emoji", () => {
  assert.match(crm, /function iconPickerHtml\(selected\)/);
  assert.match(crm, /Filter icons and emoji/);
  assert.match(crm, /icon-grid/);
  assert.match(crm, /data-icon-value/);
  assert.match(crm, /aria-pressed/);
  assert.match(crm, /TAB_EMOJI_CHOICES/);
  assert.match(crm, /function bindIconPicker\(root, onSelect\)/);
  assert.match(crm, /ArrowRight/);
  // Used in add and edit flows; the word-only select is gone.
  assert.equal((crm.match(/iconPickerHtml\(/g) || []).length >= 3, true);
  assert.doesNotMatch(crm, /<select id="mTabIcon">/);
  // Sidebar renders emoji at rail size.
  assert.match(crm, /name\.indexOf\("emoji:"\) === 0/);
  assert.match(css, /\.icon-picker \{/);
  assert.match(css, /\.icon-pick\.selected/);
  assert.match(css, /\.emoji-icon/);
});

test("defect 1: single tab toggle never writes a whole-module On", () => {
  assert.doesNotMatch(crm, /setSidebarTabVisible\("module:" \+ key\.split\(":"\)\[0\], true\)/);
  assert.match(crm, /sidebarTabExplicit\(modKey\) === false\) \{[\s\S]{0,600}setSidebarTabVisible\(modKey, null\)/);
  assert.match(crm, /var value = on === null \? "" :/);
});

test("defect 2: custom database tab hash resolves after reload", () => {
  assert.match(crm, /if \(ct\) return "#\/custom\/" \+ ct\.id;/);
  assert.match(crm, /customTabById\(parts\[1\]\) \|\| customTabForDbKey\("custom:" \+ parts\[1\]\)/);
  assert.match(crm, /ctab\.kind === "database" \|\| ctab\.kind === "link"/);
});

test("defect 3: rail reorder interleaves with built-in modules", () => {
  assert.match(crm, /function railItems\(\)/);
  assert.match(crm, /function moveRailCustomTab\(tab, dir\)/);
  assert.match(crm, /already at the top of the rail/);
  assert.match(crm, /Dropping a custom rail tab on a built-in module/);
  assert.match(route, /position: typeof body\.position === "number"/);
});

test("defect 4: hidden tab opens from search click and Enter", () => {
  assert.match(crm, /state\.hiddenPageKey = "crm:" \+ r\.db;/);
  assert.match(crm, /state\.hiddenPageKey !== state\.module \+ ":" \+ \(state\.sub \|\| state\.db\)/);
  assert.match(crm, /e\.key === "Enter"\) \{ e\.preventDefault\(\); e\.stopPropagation\(\);/);
  // Hidden non-database pages open too, not only seeded databases.
  assert.match(crm, /state\.hiddenPageKey === state\.module \+ ":" \+ state\.sub/);
});

test("defect 5: dashboard widget edit copies a shared chart", () => {
  assert.match(crm, /Copy on write: a saved chart can sit on several/);
  assert.match(crm, /if \(refs > 1\)/);
  assert.match(crm, /saved as a copy for this dashboard\. The shared chart is unchanged\./);
  assert.match(crm, /Editing a chart that also sits on another dashboard saves a copy/);
});

test("defect 6: kept custom database deletable from All databases", () => {
  assert.match(crm, /var isCustomDb = r\.mod === "custom" \|\| !rawSub\(r\.mod, r\.key\);/);
  assert.doesNotMatch(crm, /var isUserDb =/);
  assert.match(crm, /A kept custom database whose tab was deleted/);
  // Confirm dialog names the record count.
  assert.match(crm, /function confirmDeleteDatabase\(dbKey, label\)/);
  assert.match(crm, /record" \+ \(count === 1 \? "" : "s"\)/);
});

test("defect 7: starter restore clears explicit picks", () => {
  assert.match(crm, /Use starter workspace restores the seeded starter set/);
  assert.match(crm, /api\.saveSeedCell\(SIDEBAR_CUSTOM_DB, row\[0\], cols\.visible, ""\)/);
  assert.match(crm, /My Day counts as a tab even though it opens from My Tasks/);
});

test("friction: dashboard selection and account sub-page persist", () => {
  assert.match(crm, /actus-dash-" \+ state\.activeEntity/);
  assert.match(crm, /actus-account-tab/);
});

test("add tab waits for a name and confirmation, setup lives on the page", () => {
  const flow = crm.slice(crm.indexOf("function addTabFlow("), crm.indexOf("var TAB_TEMPLATE_COLS"));
  assert.match(flow, /openModal\([\s\S]*mTabName[\s\S]*"Create", function \(\)[\s\S]*if \(!label\)[\s\S]*return false;[\s\S]*api\.workspaceTab\(body\)/);
  assert.match(flow, /label: label/);
  assert.doesNotMatch(flow, /Untitled tab/);
  assert.match(crm, /config: \{ setup: true/);
  assert.doesNotMatch(crm, /mTabKind/);
  assert.match(crm, /function tabSetupPanelHtml\(tab\)/);
  assert.match(crm, /Empty database/);
  assert.match(crm, /Empty page/);
  assert.match(crm, /Report or dashboard/);
  assert.match(crm, /Link existing data source/);
  assert.match(crm, /Search choices and existing data sources/);
  assert.match(crm, /Existing data sources/);
  assert.match(crm, /Task tracker/);
  assert.match(crm, /Content calendar/);
  assert.match(crm, /Sales pipeline chart/);
  assert.match(crm, /Operations dashboard/);
  assert.match(crm, /Keep as a page/);
  assert.match(crm, /setup-card-preview/);
  assert.match(css, /\.tab-setup \{/);
  assert.match(route, /action === "configure"/);
});

test("configure turns an untitled tab into each kind in place", async () => {
  const tabs = new Map();
  const seedDbs = new Set();
  const db = {
    exec: async () => {},
    prepare(sql) {
      return {
        get: async (...a) => {
          if (sql.includes("MAX(position)")) return { m: -1 };
          if (sql.includes("FROM workspace_tabs")) {
            const row = tabs.get(a[0]);
            return row && row.entity === a[1] ? row : undefined;
          }
          if (sql.includes("FROM seed_dbs")) return seedDbs.has(a[0]) ? { key: a[0] } : undefined;
          return undefined;
        },
        all: async () => [],
        run: async (...a) => {
          if (sql.startsWith("INSERT INTO workspace_tabs")) {
            tabs.set(a[0], { id: a[0], entity: a[1], parent_key: a[2], kind: a[3], label: a[4], icon: a[5], target: a[6], config: a[7], position: a[8], visible: a[9] });
          } else if (sql.startsWith("INSERT INTO seed_dbs")) seedDbs.add(a[0]);
          else if (sql.startsWith("UPDATE workspace_tabs")) {
            const row = tabs.get(a[5]);
            Object.assign(row, { kind: a[0], label: a[1], icon: a[2], target: a[3], config: a[4] });
          }
          return { changes: 1 };
        },
      };
    },
  };
  const created = await wt.createWorkspaceTab(db, {
    entity: "Demo Company", parentKey: "", kind: "page", label: "Untitled tab", icon: "table",
    config: { setup: true, blocks: [{ type: "text", text: "" }] }, actor: "Tester",
  });
  assert.equal(created.config.setup, true);
  // Abandon then keep as page: setup clears, tab stays usable.
  const kept = await wt.configureWorkspaceTab(db, "Demo Company", created.id, { kind: "page", label: "Notes" }, "Tester");
  assert.equal(kept.kind, "page");
  assert.equal(kept.config.setup, undefined);
  // Template database in place, entity scoped.
  const tpl = await wt.configureWorkspaceTab(db, "Demo Company", created.id, { kind: "database", template: "task-tracker", label: "Tasks" }, "Tester");
  assert.equal(tpl.kind, "database");
  assert.equal(tpl.target, "custom:tasks");
  assert.equal(seedDbs.has("custom:tasks"), true);
  // Report and link targets validate.
  const rep = await wt.configureWorkspaceTab(db, "Demo Company", created.id, { kind: "report", target: "dashboard:db5" }, "Tester");
  assert.equal(rep.target, "dashboard:db5");
  const link = await wt.configureWorkspaceTab(db, "Demo Company", created.id, { kind: "link", target: "crm:deals" }, "Tester");
  assert.equal(link.target, "crm:deals");
  await assert.rejects(wt.configureWorkspaceTab(db, "Other Entity", created.id, { kind: "page" }, "Tester"));
  await assert.rejects(wt.configureWorkspaceTab(db, "Demo Company", created.id, { kind: "database", template: "bogus" }, "Tester"));
});

test("rail active state reflects the current page only", () => {
  // Meetings microphone entry: active only on the Meetings module
  // page itself, never on Account or Add or hide tabs.
  assert.match(crm, /item\("meetings", "mic", "Meetings", "[^"]*", !state\.page && state\.module === "meetings"\)/);
  assert.match(crm, /item\("library", "layers", "Library", "Widget Library", false\)/);
  // Add or hide tabs highlights on the customization sub-page;
  // the account button highlights on the account sub-page.
  assert.match(crm, /state\.page === "account" && ACCOUNT_TAB === "customization"/);
  assert.match(crm, /state\.page === "account" && ACCOUNT_TAB !== "customization"/);
  // Custom tab pages highlight their own rail tab.
  assert.match(crm, /state\.selected === t\.id \|\| state\.customTabId === t\.id/);
});

test("entity labels show the business name without entity numbers", () => {
  assert.match(crm, /function entityDisplayName\(tag, fallback\)/);
  assert.match(crm, /var label = cur \? cur\.legalName : entityDisplayName\(state\.activeEntity\);/);
  assert.doesNotMatch(crm, /entity-opt-tag/);
  assert.doesNotMatch(crm, /esc\(state\.activeEntity\)/);
  assert.doesNotMatch(crm, /cur\.tag \+ " · " \+ cur\.legalName/);
  assert.doesNotMatch(crm, /esc\(e\.tag \+ " · " \+ e\.legalName\)/);
  // Internal tag values stay in data attributes and APIs.
  assert.match(crm, /data-entity-pick="' \+ esc\(e\.tag\)/);
});

test("no Entity N pattern in user-facing strings", () => {
  assert.doesNotMatch(crm, /(page|database) belongs to Entity \d/);
  assert.doesNotMatch(crm, /Workspace for ' \+ esc\(state\.activeEntity\)/);
  assert.doesNotMatch(crm, /Your tabs in ' \+ esc\(state\.activeEntity\)/);
  assert.match(crm, /Workspace for ' \+ esc\(entityDisplayName\(state\.activeEntity\)\)/);
  assert.match(crm, /Your tabs in ' \+ esc\(entityDisplayName\(state\.activeEntity\)\)/);
  assert.match(crm, /For ' \+ esc\(name\) \+ ' in ' \+ esc\(entLabel\)/);
  // Entity tag chips render the business name.
  assert.match(crm, /if \(\/\^Entity \\d\+\$\/\.test\(String\(value \|\| ""\)\)\) value = entityDisplayName/);
  // Grep gate: any remaining "Entity N" literal must be internal
  // data, a comparison, a default, or a comment, never copy.
  const internal = /entity:|return "Entity|=== "Entity|!== "Entity|\|\| "Entity|\? "Entity|: "Entity|options: \[|tag: "Entity|def: "Entity|company\.entity|rec\.entity|profitCompanyEntity|e\.g\.|deleted tag|var original|hard-coding|recurAcctCodeIdForEntity|entryCells|primitive:|recurPostInvoiceJe|entityDisplayName\(|^\s*\*|^\s*\/\*/;
  const offenders = crm.split("\n").filter((line) => /"Entity \d/.test(line) && !internal.test(line));
  assert.deepEqual(offenders, []);
  // Wider gate (Dec 13, 2026): copy strings name the business, even
  // when the tag sits mid-sentence where the quoted gate above missed
  // it ("BPIC lives in Entity 2", "Invoices for Entity 5 only"). The
  // internal tag argument of entityDisplayName is data, so it is
  // stripped before the check. Comments stay exempt.
  const copyOffenders = crm.split("\n").filter((line) => {
    const stripped = line.replace(/entityDisplayName\("Entity \d+"[^)]*\)/g, "entityDisplayName(TAG)");
    if (!/Entity \d/.test(stripped)) return false;
    if (/^\s*(\*|\/\*|\/\/)/.test(stripped)) return false;
    return /(<p|<h2|result-note|placeholder-box|toast\(|openModal\(|m-sub|section-title)/.test(stripped);
  });
  assert.deepEqual(copyOffenders, []);
  // Record data surfaces: plain text Entity columns, group heads,
  // board and gallery cards, bank feed rows, dashboards, the
  // entity-access note, and the settings demo list all read as the
  // business name. Stored tags stay in values and data attributes.
  assert.match(crm, /function entityValueLabel\(value\)/);
  assert.match(crm, /function entitySelectHtml\(attr, label, current, multiple\)/);
  assert.match(crm, /if \(isEntityColumnLabel\(col\[0\]\)\) return clampText\(entityValueLabel\(cell\)\);/);
  assert.match(crm, /return esc\(entityValueLabel\(g\)\);/);
  assert.match(crm, /entityValueLabel\(seedValueForCol\(row, c\)\)/);
  assert.match(crm, /entityDisplayName\(t\.entity\)/);
  assert.match(crm, /entityDisplayName\(layout\.entity\)/);
  assert.match(crm, /Businesses you can open:/);
  assert.doesNotMatch(crm, /r\[1\] \+ " · " \+ r\[2\]/);
  assert.doesNotMatch(crm, /orphanTags\.join/);
  assert.doesNotMatch(crm, /esc\(acc\.allowed\.join/);
  // Sample channel ids carry the business name, never the tag.
  const channels = fs.readFileSync(path.join(root, "src/lib/team-channels.ts"), "utf8");
  assert.match(channels, /slugifyChannelName\(info\.legalName/);
  assert.doesNotMatch(channels, /slugifyChannelName\(entity\)/);
});

test("entity display helpers read tags as business names", () => {
  const start = crm.indexOf("function entityDisplayName(tag, fallback)");
  const end = crm.indexOf("function resolveActiveEntity()");
  assert.ok(start !== -1 && end > start, "helpers present");
  const entityList = () => [
    { tag: "Entity 1", legalName: "Demo Company" },
    { tag: "Entity 8", legalName: "Harbor and Thyme" },
  ];
  const esc = (v) => String(v);
  const helpers = new Function(
    "entityList",
    "esc",
    crm.slice(start, end) + "\nreturn { entityDisplayName, entityValueLabel, entityDisplayText, entitySelectHtml };"
  )(entityList, esc);
  assert.equal(helpers.entityDisplayName("Entity 8"), "Harbor and Thyme");
  assert.equal(helpers.entityDisplayName("Entity 3"), "Another business");
  assert.equal(helpers.entityValueLabel("Entity 1"), "Demo Company");
  assert.equal(helpers.entityValueLabel("Entity 1, Entity 8"), "Demo Company, Harbor and Thyme");
  assert.equal(helpers.entityValueLabel("Fort Mill"), "Fort Mill");
  assert.equal(helpers.entityDisplayText("Trees in Entity 8 stay put."), "Trees in Harbor and Thyme stay put.");
  const select = helpers.entitySelectHtml('data-seed-f="4"', "Entity", "Entity 8", false);
  assert.match(select, /value="Entity 8" selected>Harbor and Thyme</);
  assert.doesNotMatch(select, />Entity \d</);
});
