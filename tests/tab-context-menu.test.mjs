// Tab right-click menu (Dec 15, 2026 screenshots): right click on
// a tab showed the Chrome menu; Brendan wants the Notion-style
// custom menu on main tabs, sub-tabs, custom tabs, and pages.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const app = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
const css = fs.readFileSync(path.join(root, "src/app/erp/crm.css"), "utf8");
const tabsLib = fs.readFileSync(path.join(root, "src/lib/workspace-tabs.ts"), "utf8");
const sw = fs.readFileSync(path.join(root, "public/actus-sw.js"), "utf8");
const tabsRoute = fs.readFileSync(path.join(root, "src/app/api/workspace-tabs/route.ts"), "utf8");

test("contextmenu opens the custom menu on every sidebar tab kind", () => {
  assert.match(app, /document\.addEventListener\("contextmenu"/);
  assert.match(app, /e\.preventDefault\(\);\s*\n\s*openTabContextMenu/);
  for (const selector of ["data-custom-tab", "data-db", "data-sub", "data-module", "data-side"]) {
    assert.match(app, new RegExp(`closest\\("\\[${selector}\\]"\\)`), selector);
  }
});

test("menu carries the full Notion-style item list", () => {
  for (const label of [
    "Pin to my layout",
    "Available offline",
    "Copy link",
    "Duplicate",
    "Rename",
    "Move to",
    "Move to Trash",
    "Turn into",
    "Database",
    "Board",
    "Calendar",
    "Chart",
    "Map",
    "Page",
    "Open in new tab",
    "Open in new window",
    "Open in side peek",
    "Last edited by",
  ]) {
    assert.ok(app.includes(label), label);
  }
  assert.match(app, /ctx-head/, "page header");
  assert.match(css, /\.tab-context-menu/, "menu styled");
  assert.match(css, /\.side-peek/, "side peek styled");
});

test("shortcuts, escape, outside click, and arrow keys work", () => {
  assert.match(app, /"Ctrl\+D"/);
  assert.match(app, /"Ctrl\+Shift\+R"/);
  assert.match(app, /"Ctrl\+Shift\+P"/);
  assert.match(app, /key === "d" && !e\.shiftKey/);
  assert.match(app, /key === "r" && e\.shiftKey/);
  assert.match(app, /key === "p" && e\.shiftKey/);
  assert.match(app, /e\.key === "Escape"\) \{ closeTabContextMenu\(\); closeSidePeek\(\);/);
  assert.match(app, /tabContextMenuEl && !tabContextMenuEl\.contains\(e\.target\)/);
  assert.match(app, /ArrowDown/);
  assert.match(app, /ArrowUp/);
});

test("locked tabs disable rename duplicate move turn and trash", () => {
  assert.match(app, /item\("duplicate", "Duplicate", "Ctrl\+D", locked\)/);
  assert.match(app, /item\("rename", "Rename", "Ctrl\+Shift\+R", locked\)/);
  assert.match(app, /item\("move", "Move to", "Ctrl\+Shift\+P", locked\)/);
  assert.match(app, /item\("trash", "Move to Trash", "", locked, true\)/);
  assert.match(tabsLib, /patch\.parentKey === undefined/, "server locked guard covers move");
});

test("favorites section and truthful offline cache", () => {
  assert.match(app, /favoritesHtml\(group\)\) \+ \(group === "channels"/, "favorites in second sidebar");
  assert.match(app, />My layout<\/div>/);
  assert.match(app, /caches\.open\("actus-offline-pages"\)/, "Cache API stores the page");
  assert.match(app, /cache\.delete\(url\)/, "toggle off removes the cache entry");
  assert.match(app, /Cached in this browser/, "menu says where and when it cached");
  assert.match(tabsLib, /config\.favorite === true/);
  assert.match(tabsLib, /config\.offline === true/);
  assert.match(tabsLib, /config\.defaultView/);
});

test("move to validates destination on the server", () => {
  assert.match(tabsRoute, /parentKey: typeof body\.parentKey/);
  assert.match(tabsLib, /A tab cannot move under itself/);
  assert.match(tabsLib, /A tab cannot move under its own sub-tab/);
  assert.match(tabsLib, /parent_key = \?/, "parent persisted");
  assert.match(tabsLib, /createdBy: r\.created_by/);
  assert.match(tabsLib, /updatedAt:/);
});

test("offline cache is served by the service worker and inserts stay valid", () => {
  assert.match(app, /serviceWorker\.register\("\/actus-sw\.js"\)/);
  assert.match(sw, /actus-offline-pages/);
  assert.match(sw, /cache\.match/);
  assert.doesNotMatch(tabsLib, /created_by, updated_at, created_by/);
  assert.match(tabsLib, /parent_key = \?, updated_at = now\(\) WHERE id = \? AND entity = \?/);
});
