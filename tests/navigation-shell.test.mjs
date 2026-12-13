// Navigation and shell tests (Dec 11, 2026, Batch 3).
//
//   1. Visibility beyond Constraints: AI, Usage, Backups, Audit log,
//      and System health are governed items, with the same rules as
//      Constraints (no row means visible, user row wins over role
//      row), enforced by the data routes and the Usage page itself.
//   2. The standalone shell: all eight standalone pages render it,
//      with the workspace modules, the tools, and the account links.
//   3. The account menu: Backups, Audit log, System health, and
//      Visibility settings, hidden per the visibility map.
//   4. The toast: bottom-right, dismissible on click.
//   5. Tables: the Edit/Delete column pins to the right edge on
//      wide tables; module overviews have a title.
//   6. The unreachable, reached: BPIC/MBP show only while their home
//      entity is active, have no rail buttons (the top-bar entity
//      switcher is the only way to change the entity), and open in
//      the home entity when reached by hash route; Meetings has its
//      own sidebar button; BPIC, Research, and MBP have
//      Customization toggles.
//
// No-database tests (always run): the visibility rules over a fake
// ActusDb, and source assertions pinning the wiring in place. The
// live Postgres round-trip for the new items rides on the existing
// constraints.test.mjs coverage of the page_visibility table.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const visibility = await import("../src/lib/visibility.ts");
const { GOVERNED_ITEMS, isGovernedItem, isItemVisible, setItemVisibility, listItemVisibility } = visibility;

const shellSrc = fs.readFileSync(path.join(root, "src/components/StandaloneShell.tsx"), "utf8");
const shellCss = fs.readFileSync(path.join(root, "src/components/StandaloneShell.module.css"), "utf8");
const crmAppSrc = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
const crmCss = fs.readFileSync(path.join(root, "src/app/erp/crm.css"), "utf8");
const crmAppTsx = fs.readFileSync(path.join(root, "src/app/erp/CrmApp.tsx"), "utf8");
const modulesJson = JSON.parse(fs.readFileSync(path.join(root, "seed-data/modules.json"), "utf8"));
const visibilityRouteSrc = fs.readFileSync(path.join(root, "src/app/api/visibility/route.ts"), "utf8");
const usagePageSrc = fs.readFileSync(path.join(root, "src/app/usage/page.tsx"), "utf8");
const smokeSrc = fs.readFileSync(path.join(root, "scripts/check-smoke.mjs"), "utf8");

const STANDALONE_PAGES = [
  { file: "src/app/ai/page.tsx", active: "ai" },
  { file: "src/app/constraints/page.tsx", active: "constraints" },
  { file: "src/app/usage/page.tsx", active: "usage" },
  { file: "src/app/backup/page.tsx", active: "backup" },
  { file: "src/app/audit/page.tsx", active: "audit" },
  { file: "src/app/health/page.tsx", active: "health" },
  { file: "src/app/settings/visibility/page.tsx", active: "visibility" },
  { file: "src/app/onboarding/page.tsx", active: "onboarding" },
];

// --- Visibility rules: fake ActusDb ------------------------------------------
// Minimal in-memory ActusDb for the visibility table: prepare() matches
// the SQL the lib sends and answers from an array of rows.
function visibilityDb(initial = []) {
  const rows = initial.map((r) => ({ ...r }));
  return {
    rows,
    prepare(sql) {
      if (sql.includes("SELECT 1 FROM page_visibility")) {
        return { all: async () => [{ "1": 1 }], get: async () => ({ "1": 1 }), run: async () => ({ changes: 0 }) };
      }
      if (sql.startsWith("SELECT item_key, subject_type, subject_id, visible FROM page_visibility")) {
        return {
          all: async (...params) => rows.filter((r) => r.entity_id === params[0] && r.item_key === params[1]),
          get: async () => undefined,
          run: async () => ({ changes: 0 }),
        };
      }
      if (sql.startsWith("INSERT INTO page_visibility")) {
        return {
          all: async () => [],
          get: async () => undefined,
          run: async (...params) => {
            const [entity_id, item_key, subject_type, subject_id, visible] = params;
            const existing = rows.find(
              (r) =>
                r.entity_id === entity_id &&
                r.item_key === item_key &&
                r.subject_type === subject_type &&
                r.subject_id === subject_id
            );
            if (existing) existing.visible = visible;
            else rows.push({ entity_id, item_key, subject_type, subject_id, visible });
            return { changes: 1 };
          },
        };
      }
      throw new Error("unexpected SQL in fake db: " + sql);
    },
    exec: async () => {},
    query: async () => ({ rows: [], rowCount: 0 }),
  };
}

test("visibility: six pages are governed, in order", () => {
  assert.deepEqual(
    GOVERNED_ITEMS.map((g) => g.key),
    ["constraints", "ai", "usage", "backup", "audit", "health"]
  );
  for (const g of GOVERNED_ITEMS) {
    assert.ok(g.label.length > 0, `${g.key} has no label`);
    assert.ok(g.description.length > 0, `${g.key} has no description`);
  }
});

test("visibility: the settings page itself is never governed", () => {
  assert.equal(isGovernedItem("visibility"), false);
  assert.equal(isGovernedItem("settings/visibility"), false);
});

test("visibility: no row means visible for every new item", async () => {
  const db = visibilityDb();
  for (const key of ["ai", "usage", "backup", "audit", "health"]) {
    assert.equal(await isItemVisible(db, "Entity 1", key, "Viewer", "u6"), true, key);
    assert.equal(await isItemVisible(db, "Entity 1", key, "Staff", "u3"), true, key);
  }
});

test("visibility: a role row hides AI for that role only", async () => {
  const db = visibilityDb([
    { entity_id: "Entity 1", item_key: "ai", subject_type: "role", subject_id: "Viewer", visible: 0 },
  ]);
  assert.equal(await isItemVisible(db, "Entity 1", "ai", "Viewer", "u6"), false);
  assert.equal(await isItemVisible(db, "Entity 1", "ai", "Staff", "u3"), true);
});

test("visibility: an explicit user row wins over the role row for Backups", async () => {
  const db = visibilityDb([
    { entity_id: "Entity 1", item_key: "backup", subject_type: "role", subject_id: "Viewer", visible: 0 },
    { entity_id: "Entity 1", item_key: "backup", subject_type: "user", subject_id: "u6", visible: 1 },
  ]);
  assert.equal(await isItemVisible(db, "Entity 1", "backup", "Viewer", "u6"), true);
  assert.equal(await isItemVisible(db, "Entity 1", "backup", "Viewer", "u9"), false);
});

test("visibility: setItemVisibility upserts a new item and lists back", async () => {
  const db = visibilityDb();
  await setItemVisibility(db, "Entity 1", "health", "role", "Viewer", false, "Demo Admin");
  assert.equal(await isItemVisible(db, "Entity 1", "health", "Viewer", "u6"), false);
  await setItemVisibility(db, "Entity 1", "health", "role", "Viewer", true, "Demo Admin");
  assert.equal(await isItemVisible(db, "Entity 1", "health", "Viewer", "u6"), true);
  const rows = await listItemVisibility(db, "Entity 1", "health");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].visible, true);
});

// --- The standalone shell ----------------------------------------------------

test("shell: every standalone page renders it with its own active key", () => {
  for (const p of STANDALONE_PAGES) {
    const src = fs.readFileSync(path.join(root, p.file), "utf8");
    assert.ok(src.includes('from "@/components/StandaloneShell"'), `${p.file} does not import the shell`);
    assert.ok(src.includes(`<StandaloneShell active="${p.active}">`), `${p.file} does not set active="${p.active}"`);
    assert.ok(src.includes("</StandaloneShell>"), `${p.file} does not close the shell`);
    // The old per-page cross-link row is gone: the shell is the nav now.
    assert.ok(!src.includes('href="/erp">Back to the app'), `${p.file} still has the old cross-link row`);
  }
});

test("shell: the module list mirrors seed-data/modules.json", () => {
  const block = shellSrc.slice(shellSrc.indexOf("const MODULES"), shellSrc.indexOf("];", shellSrc.indexOf("const MODULES")));
  const pairs = [...block.matchAll(/\{\s*id:\s*"([^"]+)",\s*label:\s*"([^"]+)"\s*\}/g)].map((m) => ({
    id: m[1],
    label: m[2],
  }));
  assert.deepEqual(
    pairs.map((p) => p.id),
    modulesJson.map((m) => m.id)
  );
  assert.deepEqual(
    pairs.map((p) => p.label),
    modulesJson.map((m) => m.label)
  );
});

test("shell: the tools and account sections link every standalone page", () => {
  for (const href of ["/ai", "/constraints", "/usage", "/backup", "/audit", "/health", "/settings/visibility"]) {
    assert.ok(shellSrc.includes(`href: "${href}"`), `shell has no tool link to ${href}`);
  }
  for (const href of ["/erp#/account", "/erp#/settings", "/erp#/help", "/erp#/whats-new"]) {
    assert.ok(shellSrc.includes(`href: "${href}"`), `shell has no account link to ${href}`);
  }
  assert.ok(shellSrc.includes('href="/erp"'), "shell has no Back to the app link");
  assert.ok(shellSrc.includes("/erp#/${m.id}"), "shell module links do not deep-link into /erp by hash");
});

test("shell: governed tool links hide on the batch visibility answer", () => {
  assert.ok(
    shellSrc.includes('fetch("/api/visibility?items=ai,usage,backup,audit,health,constraints")'),
    "shell does not fetch the batch visibility answer"
  );
  assert.ok(shellSrc.includes("TOOLS.filter((t) => !t.governed || !hidden[t.key])"), "shell does not hide hidden tools");
});

test("shell: the sidebar is a sticky rail on desktop and a top strip on mobile", () => {
  assert.ok(shellCss.includes("position: sticky"), "shell sidebar is not sticky");
  assert.ok(shellCss.includes("height: 100vh"), "shell sidebar does not fill the viewport height");
  assert.ok(shellCss.includes("@media (max-width: 760px)"), "shell has no mobile layout");
  assert.ok(shellCss.includes("flex-direction: column"), "shell does not stack on mobile");
});

// --- The visibility API: batch mode ------------------------------------------

test("source: the visibility API answers several pages at once", () => {
  assert.ok(visibilityRouteSrc.includes('url.searchParams.get("items")'), "no items param handling");
  assert.ok(visibilityRouteSrc.includes("return authJson({ items: out })"), "no batch answer shape");
  assert.ok(visibilityRouteSrc.includes('error: "Unknown page: " + k'), "unknown batch keys are not refused");
});

// --- The data routes enforce the setting -------------------------------------

test("source: every governed page's data route refuses a hidden caller", () => {
  const checks = [
    ["src/app/api/health/route.ts", "health", "System health is not visible for your role."],
    ["src/app/api/backup/route.ts", "backup", "Backups are not visible for your role."],
    ["src/app/api/backup/restore/route.ts", "backup", "Backups are not visible for your role."],
    ["src/app/api/audit/route.ts", "audit", "The audit log is not visible for your role."],
    ["src/app/api/ai/chat/route.ts", "ai", "AI is not visible for your role."],
    ["src/app/api/ai/skills/route.ts", "ai", "AI is not visible for your role."],
    ["src/app/api/ai/tasks/route.ts", "ai", "AI is not visible for your role."],
    ["src/app/api/ai/keys/route.ts", "ai", "AI is not visible for your role."],
    ["src/app/api/ai/settings/route.ts", "ai", "AI is not visible for your role."],
  ];
  for (const [file, key, message] of checks) {
    const src = fs.readFileSync(path.join(root, file), "utf8");
    assert.ok(src.includes("isItemVisible"), `${file} does not check visibility`);
    assert.ok(src.includes(`"${key}"`), `${file} does not govern ${key}`);
    assert.ok(src.includes(message), `${file} does not answer with the hidden message`);
  }
});

test("source: the Usage page enforces its own setting (it has no data route)", () => {
  assert.ok(usagePageSrc.includes("getSessionUserFromHeaders"), "usage page does not read the session");
  assert.ok(usagePageSrc.includes('isItemVisible(getDb(), session.defaultEntity, "usage"'), "usage page does not check visibility");
  assert.ok(usagePageSrc.includes("Usage is not visible for your role."), "usage page has no hidden note");
});

// --- The account menu ----------------------------------------------------------

test("source: the account menu lists Backups, Audit log, System health, and Visibility settings", () => {
  for (const handler of ["acctBackup", "acctAudit", "acctHealth", "acctVisibility"]) {
    assert.ok(crmAppSrc.includes(`popHandlers.${handler} = function`), `account menu has no ${handler} handler`);
  }
  for (const label of ["Backups", "Audit log", "System health", "Visibility settings"]) {
    assert.ok(crmAppSrc.includes(`>${label}</button>`), `account menu has no ${label} item`);
  }
  assert.ok(crmAppSrc.includes('window.location.href = "/backup"'), "Backups does not navigate to /backup");
  assert.ok(crmAppSrc.includes('window.location.href = "/audit"'), "Audit log does not navigate to /audit");
  assert.ok(crmAppSrc.includes('window.location.href = "/health"'), "System health does not navigate to /health");
  assert.ok(
    crmAppSrc.includes('window.location.href = "/settings/visibility"'),
    "Visibility settings does not navigate to /settings/visibility"
  );
});

test("source: the account menu hides governed pages from the visibility map", () => {
  assert.ok(
    crmAppSrc.includes('fetch("/api/visibility?items=ai,usage,backup,audit,health,constraints")'),
    "the app does not fetch the batch visibility answer"
  );
  assert.ok(crmAppSrc.includes("var STANDALONE_VISIBLE = { ai: true"), "no STANDALONE_VISIBLE map");
  for (const key of ["usage", "ai", "constraints", "backup", "audit", "health"]) {
    assert.ok(
      crmAppSrc.includes(`STANDALONE_VISIBLE.${key} ? '<button type="button" class="pop-item"`),
      `account menu does not gate ${key} on the visibility map`
    );
  }
});

// --- The toast -----------------------------------------------------------------

test("source: the toast is bottom-right and dismisses on click", () => {
  assert.ok(crmAppSrc.includes("function hideToast()"), "no hideToast");
  assert.ok(crmAppSrc.includes('var m = $("toastText")'), "toast does not write into the toastText span");
  assert.ok(crmAppSrc.includes('toastEl.addEventListener("click", hideToast)'), "toast has no click-to-dismiss binding");
  assert.ok(crmAppTsx.includes('id="toastText"'), "toast has no toastText span");
  assert.ok(crmAppTsx.includes('id="toastClose"'), "toast has no close button");
  assert.ok(crmCss.includes("right: 18px; bottom: 18px"), "toast is not bottom-right");
  assert.ok(!crmCss.includes("left: 50%; bottom: 22px"), "toast is still bottom-center");
  assert.ok(crmCss.includes(".toast.show { opacity: 1; transform: translateY(0); pointer-events: auto; }"), "shown toast does not take clicks");
});

// --- Tables and module overviews -----------------------------------------------

test("source: the Edit/Delete column has its own width and never covers data columns (Dec 12 sweep)", () => {
  assert.ok(crmCss.includes("@media (min-width: 761px)"), "no desktop-only table rule");
  assert.ok(
    crmCss.includes("table.db th.th-add, table.db td.row-actions { width: 118px; min-width: 118px; }"),
    "row-actions column has no reserved width"
  );
  assert.ok(
    !crmCss.includes("td.row-actions { position: sticky"),
    "row-actions overlay still covers the last data column"
  );
  assert.ok(crmCss.includes(".table-footer > span { min-width: 0;"), "table footer spans cannot shrink");
});

test("source: module overviews open with a title, not the counts strip", () => {
  const fn = crmAppSrc.slice(crmAppSrc.indexOf("function renderModuleOverview()"));
  const body = fn.slice(0, fn.indexOf("function seedVisibleRows"));
  assert.ok(body.includes('<div class="page-head">'), "overview has no page-head");
  assert.ok(body.includes("<h1>' + esc(m.label) + '</h1>"), "overview title is not the module label");
  assert.ok(body.includes('<p class="page-sub">'), "overview has no module description");
});

// --- The unreachable, reached ----------------------------------------------------

test("source: BPIC and MBP show only while their home entity is active, and have no rail buttons", () => {
  assert.ok(
    crmAppSrc.includes('if (m.id === "bpic" || m.id === "research") return state.activeEntity === "Entity 2" && researchModuleEnabled("bpic");'),
    "BPIC does not require the active entity"
  );
  assert.ok(
    crmAppSrc.includes('if (m.id === "mbp") return state.activeEntity === "Entity 5" && researchModuleEnabled("mbp");'),
    "MBP does not require the active entity"
  );
  assert.ok(!crmAppSrc.includes('data-module="bpic"'), "BPIC rail button still rendered");
  assert.ok(!crmAppSrc.includes('data-module="mbp"'), "MBP rail button still rendered");
  assert.ok(crmAppSrc.includes("function ensureWorkspaceEntity(moduleId)"), "no workspace-entity switch");
  assert.ok(
    crmAppSrc.includes("if (!state.page) ensureWorkspaceEntity(state.module);"),
    "renderPage switches entity even with a utility page open (stale module would snap the entity back)"
  );
  assert.ok(crmAppSrc.includes("ensureWorkspaceEntity(id);"), "rail tap does not switch to the workspace entity");
  assert.ok(
    crmAppSrc.includes("var home = workspaceEntityFor(state.module);"),
    "picking another entity from a workspace page has no way out (the render would snap back)"
  );
});

test("source: Meetings has its own sidebar button", () => {
  assert.ok(
    crmAppSrc.includes('sidebarTabVisible("side:meetings") && researchModuleEnabled("m97")'),
    "no Meetings sidebar button gated on the Meetings module"
  );
  assert.ok(crmAppSrc.includes('item("meetings", "mic", "Meetings"'), "Meetings button not rendered");
  assert.ok(crmAppSrc.includes('if (key === "meetings")'), "Meetings button has no click handler");
});

test("source: BPIC, Research, and MBP have Customization toggles, and Meetings is in the sidebar bottom", () => {
  assert.ok(
    crmAppSrc.includes('["bpic", "research", "mbp"].forEach(function (mid)'),
    "customization list has no virtual groups"
  );
  assert.ok(crmAppSrc.includes('{ key: "side:meetings", label: "Meetings" }'), "customization bottom has no Meetings");
});

// --- Smoke ----------------------------------------------------------------------

test("source: the smoke run checks the sidebar on every standalone page", () => {
  assert.ok(smokeSrc.includes('"/onboarding"'), "smoke does not render /onboarding");
  assert.ok(smokeSrc.includes("shows the sidebar"), "smoke does not assert the sidebar");
  assert.ok(smokeSrc.includes('text.includes("Back to the app")'), "smoke does not look for the sidebar");
  assert.ok(smokeSrc.includes("/api/visibility?items=ai,usage,backup,audit,health,constraints"), "smoke does not gate the batch endpoint");
});

// --- Company setup entry points (Dec 13, 2026) ---------------------------------
// Regression: a signed-in admin could not find onboarding. Search for
// onboarding, setup, or resume returned nothing, and the account menu,
// Account page, and Help had no entry. Only Settings had the button.

test("source: global search finds Resume company setup and the waitlist for admins", () => {
  const fn = crmAppSrc.slice(crmAppSrc.indexOf("function topSearchResults(q)"));
  const body = fn.slice(0, fn.indexOf("function renderTopSearch()"));
  assert.ok(body.includes("canOpenAdminStandalone()"), "search entries are not admin gated");
  assert.ok(
    body.includes('["onboarding", "company setup", "resume setup", "setup"]'),
    "search does not match onboarding, setup, or resume"
  );
  assert.ok(body.includes('title: "Resume company setup"'), "search has no Resume company setup result");
  assert.ok(body.includes("Running setup again never wipes your data."), "search result lacks the never-wipes copy");
  assert.ok(body.includes('kind: "waitlist"'), "search has no waitlist result");
  assert.ok(crmAppSrc.includes('window.location.href = "/onboarding"'), "search result does not open /onboarding");
  assert.ok(crmAppSrc.includes('window.location.href = "/waitlist"'), "search result does not open /waitlist");
});

test("source: the account menu, Account page, and Help link to company setup and the waitlist", () => {
  const menu = crmAppSrc.slice(crmAppSrc.indexOf("function openAccountMenu(anchorEl)"));
  const menuBody = menu.slice(0, menu.indexOf("function renderSubSidebar()"));
  assert.ok(menuBody.includes('data-pop="acctOnboarding">Resume company setup</button>'), "account menu has no setup entry");
  assert.ok(menuBody.includes('data-pop="acctWaitlist">Waitlist</button>'), "account menu has no waitlist entry");
  assert.ok(menuBody.includes("canOpenAdminStandalone()"), "account menu entries are not admin gated");
  assert.ok(crmAppSrc.includes('id="acctOnboardingBtn">Resume company setup</button>'), "Account page has no setup entry");
  assert.ok(crmAppSrc.includes('<a class="btn" href="/onboarding">Resume company setup</a>'), "Help has no setup entry");
  assert.ok(crmAppSrc.includes('<a class="btn" href="/waitlist">Open the waitlist</a>'), "Help has no waitlist entry");
  // The standalone shell keeps its Company setup and Waitlist links.
  assert.ok(shellSrc.includes('label: "Company setup", href: "/onboarding"'), "shell lost the Company setup link");
  assert.ok(shellSrc.includes('label: "Waitlist", href: "/waitlist"'), "shell lost the Waitlist link");
});
