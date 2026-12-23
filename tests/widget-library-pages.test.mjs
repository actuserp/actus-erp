// Dec 23, 2026 batch: Widget Library sub-tabs are separate
// pages, core modules (CRM etc.) are listed and searchable in
// Browse with plain module/widget/tab wording, and the two
// PR #73 Codex findings stay fixed.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const page = fs.readFileSync(path.join(root, "src/app/widgets/page.tsx"), "utf8");
const app = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
const nav = await import("../src/lib/nav-rules.js");

test("each Widget Library sub-tab is its own page, not an anchor jump", () => {
  assert.deepEqual(nav.WIDGET_LIBRARY_SECTIONS.map((s) => s.view),
    ["browse", "my", "create", "private", "shared"]);
  assert.equal(nav.widgetLibraryView("?view=create"), "create");
  assert.equal(nav.widgetLibraryView("?view=nope"), "browse");
  assert.equal(nav.widgetLibraryView(""), "browse");
  assert.ok(!app.includes("data-widget-anchor"));
  assert.match(app, /data-widget-view/);
  assert.match(app, /&view=" \+ encodeURIComponent\(wview\.getAttribute\("data-widget-view"\)\)/);
  for (const v of ["browse", "my", "create", "private", "shared"]) {
    assert.ok(page.includes(`view === "${v}"`), v);
  }
  // No section heading renders outside its view wrapper.
  assert.ok(page.indexOf('view === "browse"') < page.indexOf('id="widget-browse"'));
  assert.ok(page.indexOf('view === "my"') < page.indexOf('id="widget-my"'));
});

test("core modules like CRM are in Browse, labelled as modules not widgets", () => {
  for (const name of ["CRM", "Accounting", "Processes", "Marketing/advertising", "Website"]) {
    assert.ok(page.includes(`name: "${name}"`), name);
  }
  assert.match(page, /Core module/);
  assert.match(page, /Built-in tab\. Nothing to install\./);
  assert.match(page, /href: "\/erp#\/crm\/deals"/);
  assert.match(page, /visibleCore/);
  // Plain wording for the three kinds of thing.
  for (const label of ["Core modules", "Widgets", "Tabs",
    "The built-in tabs of Actus, like CRM and Accounting",
    "Small add-on tabs you add from this library"]) {
    assert.ok(page.includes(label), label);
  }
});

test("PR73: opening another workflow warns before discarding a dirty draft", () => {
  const open = app.slice(app.indexOf("function openWorkflow(id)"));
  const guard = open.slice(0, open.indexOf("closePanel();"));
  assert.match(guard, /MB && MB\.dirty && targetMapId !== MB\.map\.id/);
  assert.match(guard, /Discard unsaved builder changes\?/);
  assert.match(guard, /MB = null; openWorkflow\(id\)/);
});

test("PR73: step list refreshes with embedded builder redraws, trigger untouched", () => {
  assert.match(app, /id="wfStepsSection"/);
  assert.match(app, /function refreshWorkflowSteps\(\)/);
  assert.match(app, /if \(MAP_BUILDER_CONTEXT === "workflow" && !skipStepsRefresh\) refreshWorkflowSteps\(\);/);
  const refresh = app.slice(app.indexOf("function refreshWorkflowSteps()"));
  const body = refresh.slice(0, refresh.indexOf("\n      }"));
  assert.ok(!body.includes("wfTriggerSection"), "trigger form is never rebuilt");
  assert.match(body, /bindWorkflowSteps/);
});
