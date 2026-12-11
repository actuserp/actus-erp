// Table grouping tests (Dec 11, 2026): the grouped table renders
// Notion-style, and the column menu offers "Group by this column".
//
//   1. Group head shows just the value as a pill (or a person chip),
//      never "ColumnLabel: Value (count)".
//   2. The column-header row repeats inside every group, and there is
//      no single top <thead> when grouped.
//   3. Each group ends with its own "+ New …" row, labelled for the
//      database (e.g. "+ New issue") and carrying data-group-new.
//   4. Collapsing still works per group via GROUP_COLLAPSED.
//   5. The column menu groups the current table view by that column
//      for groupable types only (Select, Multi-select, Status, Person).
//
// The behavioural checks run the real groupHeadLabel + groupedTableBody
// extracted from crm-app.js (the my-day-reorder pattern) with stubbed
// surroundings; the wiring checks are source assertions.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const crmAppSrc = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
const crmCss = fs.readFileSync(path.join(root, "src/app/erp/crm.css"), "utf8");

function sliceBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start !== -1, "could not find '" + startMarker + "' in crm-app.js");
  const end = src.indexOf(endMarker, start);
  assert.ok(end !== -1, "could not find '" + endMarker + "' after '" + startMarker + "' in crm-app.js");
  return src.slice(start, end);
}

function loadGrouping() {
  const groupValuesSrc = sliceBetween(crmAppSrc, "function groupValuesFor(value, col) {", "var STATUS_PALETTE");
  const headLabelSrc = sliceBetween(crmAppSrc, "function groupHeadLabel(gCol, g) {", "function groupedTableBody(");
  const bodySrc = sliceBetween(crmAppSrc, "function groupedTableBody(", "/* ================= Table view");
  const chipCalls = [];
  const personCalls = [];
  const collapsed = {};
  const cols = {
    priority: { id: "priority", label: "Priority", type: "select", options: [{ label: "High" }, { label: "Low" }] },
    owner: { id: "owner", label: "Owner", type: "person" },
    tags: { id: "tags", label: "Tags", type: "tags" },
  };
  const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const factory = new Function(
    "GROUP_COLLAPSED", "colById", "esc", "chipFor", "optColor", "personChip", "tagList",
    groupValuesSrc + "\n" + headLabelSrc + "\n" + bodySrc + "\nreturn { groupedTableBody, groupHeadLabel };"
  );
  const fns = factory(
    collapsed,
    (dbKey, colId) => cols[colId] || null,
    esc,
    (db, value, colorOverride) => { chipCalls.push({ value, colorOverride }); return '<span class="chip">' + esc(value) + "</span>"; },
    (options, label) => "COLOR:" + label,
    (name) => { personCalls.push(name); return '<span class="person">' + esc(name) + "</span>"; },
    (value) => String(value == null ? "" : value).split(",").map((t) => t.trim()).filter(Boolean)
  );
  return { ...fns, chipCalls, personCalls, collapsed, cols };
}

function count(hay, needle) { return hay.split(needle).length - 1; }

const HEAD = "<th>Priority</th><th>Title</th>";
const VIEW = { id: "v1", groupBy: "priority" };
function valueFn(r) { return r.priority; }
function rowHtml(r) { return '<tr><td>' + r.priority + "</td><td>" + r.title + "</td></tr>"; }

test("group head is just the value as a pill, with a repeated header and a new row per group", () => {
  const g = loadGrouping();
  const items = [
    { priority: "High", title: "Crash on save" },
    { priority: "Low", title: "Typo in help" },
    { priority: "High", title: "Slow board" },
  ];
  const out = g.groupedTableBody("bpic:issue-tracking", VIEW, items, valueFn, rowHtml, 4, HEAD, "issue");
  assert.ok(out, "grouped body should render");
  // Two groups, each with head + column header + rows + new row.
  assert.equal(count(out, 'class="group-head"'), 2);
  assert.equal(count(out, 'class="group-colhead"'), 2);
  assert.equal(count(out, HEAD), 2, "the column header repeats inside every group");
  assert.equal(count(out, 'class="group-new"'), 2);
  assert.equal(count(out, "+ New issue"), 2);
  assert.ok(out.includes('data-group-new="High"'), "High group new row carries its value");
  assert.ok(out.includes('data-group-new="Low"'), "Low group new row carries its value");
  // The head is the pill, not "Priority: High (2)".
  assert.ok(!out.includes("Priority:"), "group head must not repeat the column label");
  assert.ok(!out.includes("group-count"), "group head must not show the count");
  assert.ok(out.includes('<span class="chip">High</span>'), "High renders as a pill");
  assert.ok(out.includes('<span class="chip">Low</span>'), "Low renders as a pill");
  assert.deepEqual(g.chipCalls.map((c) => c.value), ["High", "Low"]);
  assert.equal(g.chipCalls[0].colorOverride, "COLOR:High", "the pill keeps the option colour");
  // Rows land under the right group: both High rows sit between the High
  // head and the Low head.
  const highHead = out.indexOf('data-group-toggle="bpic:issue-tracking:v1:High"');
  const lowHead = out.indexOf('data-group-toggle="bpic:issue-tracking:v1:Low"');
  assert.ok(highHead !== -1 && lowHead !== -1 && highHead < lowHead);
  const highSection = out.slice(highHead, lowHead);
  assert.ok(highSection.includes("Crash on save") && highSection.includes("Slow board"));
  assert.ok(!highSection.includes("Typo in help"));
});

test("a collapsed group shows only its head row; other groups are untouched", () => {
  const g = loadGrouping();
  g.collapsed["bpic:issue-tracking:v1:High"] = true;
  const items = [
    { priority: "High", title: "Crash on save" },
    { priority: "Low", title: "Typo in help" },
  ];
  const out = g.groupedTableBody("bpic:issue-tracking", VIEW, items, valueFn, rowHtml, 4, HEAD, "issue");
  const highHead = out.indexOf('data-group-toggle="bpic:issue-tracking:v1:High"');
  const lowHead = out.indexOf('data-group-toggle="bpic:issue-tracking:v1:Low"');
  const highSection = out.slice(highHead, lowHead);
  assert.ok(highSection.includes("▸"), "collapsed group shows the closed caret");
  assert.ok(!highSection.includes("Crash on save"), "collapsed group hides its rows");
  assert.ok(!highSection.includes("group-colhead"), "collapsed group hides its header row");
  assert.ok(!highSection.includes("group-new"), "collapsed group hides its new row");
  assert.equal(count(out, 'class="group-colhead"'), 1, "only the open group keeps its header");
  assert.equal(count(out, 'class="group-new"'), 1, "only the open group keeps its new row");
  assert.ok(out.includes("Typo in help"), "the open group still renders");
});

test("(No value) group gets plain text, not a pill; a multi-tag record appears under each tag", () => {
  const g = loadGrouping();
  const items = [{ priority: "", title: "Untriaged" }];
  const out = g.groupedTableBody("bpic:issue-tracking", VIEW, items, valueFn, rowHtml, 4, HEAD, "issue");
  assert.ok(out.includes('<span class="rel-empty">No value</span>'), "no-value group shows plain text");
  assert.equal(g.chipCalls.length, 0, "no pill is rendered for the no-value group");
  assert.ok(out.includes('data-group-new="(No value)"'), "the no-value group still gets a new row");

  const t = loadGrouping();
  const tagView = { id: "v2", groupBy: "tags" };
  const tagOut = t.groupedTableBody("projects:tasks", tagView,
    [{ tags: "frontend, urgent", title: "Fix button" }],
    (r) => r.tags, rowHtml, 4, HEAD, "task");
  assert.ok(tagOut.includes('data-group-toggle="projects:tasks:v2:frontend"'));
  assert.ok(tagOut.includes('data-group-toggle="projects:tasks:v2:urgent"'));
  assert.equal(count(tagOut, "Fix button"), 2, "one record with two tags renders under both");
});

test("no groups or no group column returns null, as before", () => {
  const g = loadGrouping();
  assert.equal(g.groupedTableBody("bpic:issue-tracking", VIEW, [], valueFn, rowHtml, 4, HEAD, "issue"), null);
  assert.equal(g.groupedTableBody("bpic:issue-tracking", { id: "v9", groupBy: "missing" }, [{ priority: "High" }], valueFn, rowHtml, 4, HEAD, "issue"), null);
});

test("groupHeadLabel uses a person chip for Person columns", () => {
  const g = loadGrouping();
  const label = g.groupHeadLabel(g.cols.owner, "Brendan Steele");
  assert.ok(label.includes('<span class="person">Brendan Steele</span>'));
  assert.deepEqual(g.personCalls, ["Brendan Steele"]);
  assert.equal(g.chipCalls.length, 0);
});

test("column menu offers Group by this column for groupable types only", () => {
  assert.ok(crmAppSrc.includes('data-pop="cmGroup">Group by this column</button>'), "menu item present");
  assert.ok(crmAppSrc.includes("popHandlers.cmGroup = function ()"), "cmGroup handler present");
  assert.ok(crmAppSrc.includes("av.groupBy = colId;"), "cmGroup groups the current table view in place");
  assert.ok(crmAppSrc.includes("api.updateView(dbKey, av.id, { groupBy: colId })"), "cmGroup persists the grouping");
  assert.ok(crmAppSrc.includes("createView(dbKey, \"table\", colId, null, { groupBy: colId })"), "non-table views get a new grouped table view");
  const menu = crmAppSrc.slice(crmAppSrc.indexOf("function columnMenuFlow"), crmAppSrc.indexOf("function deleteColumnFlow"));
  assert.ok(menu.includes('(GROUPABLE_TYPES.indexOf(col.type) !== -1 ? \'<button type="button" class="pop-item" data-pop="cmGroup">Group by this column</button>\' : "")'), "the item is gated on GROUPABLE_TYPES");
  assert.ok(crmAppSrc.includes('var GROUPABLE_TYPES = ["status", "select", "tags", "person"]'), "groupable types are Status, Select, Multi-select (tags), Person");
});

test("grouped tables omit the top thead and pass the header cells in", () => {
  assert.ok(crmAppSrc.includes('groupedTableBody(currentDbKey(), av, rows, function (r, col) { return recordValueForCol(currentDbKey(), r, col); }, rowHtml, cols.length + 2, head, newRecordLabel(currentDbKey()))'), "CRM table passes head + label");
  assert.ok(crmAppSrc.includes('groupedTableBody(dbKey, av, rows, function (row, col) { return seedValueForCol(row, col); }, rowHtml, schema.length + 2, head, newRecordLabel(dbKey))'), "seed table passes head + label");
  assert.ok(crmAppSrc.includes('(grouped !== null ? "" : "<thead><tr>" + head + "</tr></thead>")'), "the top header is omitted when grouped");
  assert.ok(!crmAppSrc.includes('esc(gCol.label) + ": <strong>"'), "the old 'Label: Value (count)' head is gone");
  assert.ok(crmAppSrc.includes("function newRecordLabel(dbKey)"), "per-database new-row label helper exists");
});

test("per-group new rows are bound and create the record in that group", () => {
  assert.ok(crmAppSrc.includes('document.querySelectorAll("[data-group-new]")'), "group-new buttons are bound");
  assert.ok(crmAppSrc.includes("addGroupedRecord(dbKey, el.getAttribute(\"data-group-new\"))"), "click routes to addGroupedRecord");
  assert.ok(crmAppSrc.includes("function addGroupedRecord(dbKey, groupValue)"), "addGroupedRecord exists");
  assert.ok(crmAppSrc.includes("addRecord({ colId: gCol.id, value: groupValue })"), "CRM preset passes the group value");
  assert.ok(crmAppSrc.includes("addSeedRecord(dbKey, { colId: gCol.id, value: groupValue })"), "seed preset passes the group value");
  assert.ok(crmAppSrc.includes("function addSeedRecord(dbKey, preset)"), "addSeedRecord takes a preset");
  assert.ok(crmAppSrc.includes("function addRecord(preset)"), "addRecord takes a preset");
  assert.ok(crmAppSrc.includes("persistCellValue(dbKey, gCol, res.id, preset.value)"), "seed preset is written to memory and the server");
});

test("grouped-table CSS: repeated headers scroll with the group, new-row button styled, mobile hides the repeat", () => {
  assert.ok(crmCss.includes(".group-colhead th { position: static; }"), "repeated header is not sticky");
  assert.ok(crmCss.includes(".group-new-btn"), "new-row button has a style");
  assert.ok(crmCss.includes("table.db tr.group-colhead { display: none; }"), "mobile hides the repeated header like the top header");
  assert.ok(crmCss.includes("table.db tr.group-new td::before { display: none; }"), "mobile new row has no stacked-card label line");
});
