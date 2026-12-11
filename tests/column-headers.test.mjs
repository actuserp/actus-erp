// Column headers tests (Dec 11, 2026).
//
//   1. Notion-style headers: a small type icon + label, no type badge,
//      no caret button; clicking the title opens the column menu.
//   2. Drag a header to reorder; the order persists per database.
//   3. Per-column access: who can see / edit a column, enforced on the
//      client and on the server (reads strip hidden values, writes to a
//      read-only column answer 403, Admin keeps full access).
//
// Three layers, following the constraints / postgres-upserts pattern:
//   - No-database tests (always run): thHtml and the client access /
//     order helpers extracted from crm-app.js, the lib rules over a
//     fake ActusDb, and the signed-out 401 for the access route.
//   - Live Postgres tests (skipped with a clear note when no Postgres
//     is reachable): the access and order routes against a migrated
//     scratch database, with minimal fixture rows.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const crmAppSrc = fs.readFileSync(path.join(root, "src", "app", "erp", "crm-app.js"), "utf8");
const crmCss = fs.readFileSync(path.join(root, "src", "app", "erp", "crm.css"), "utf8");

const columnAccess = await import("../src/lib/column-access.ts");
const columnOrder = await import("../src/lib/column-order.ts");
const { canViewColumn, canEditColumn, setColumnAccess, getColumnAccess, hiddenColumnIds, firstNonEditableColumn, resolveActingUser, firstDeniedWriteColumn, restoreHiddenValues } = columnAccess;
const { applyColumnOrder, setColumnOrder, listColumnOrders } = columnOrder;

function sliceBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start !== -1, "could not find '" + startMarker + "' in crm-app.js");
  const end = src.indexOf(endMarker, start);
  assert.ok(end !== -1, "could not find '" + endMarker + "' after '" + startMarker + "' in crm-app.js");
  return src.slice(start, end);
}

function count(hay, needle) {
  return hay.split(needle).length - 1;
}

const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// --- 1. Notion-style headers -------------------------------------------------

function loadThHtml() {
  const src = sliceBetween(crmAppSrc, "function thHtml(col) {", "function dateCell(");
  const factory = new Function(
    "esc", "TYPE_LABELS", "colTypeIcon",
    src + "\nreturn { thHtml };"
  );
  return factory(esc, { title: "Title", status: "Status", date: "Date" }, (t) => '<svg data-icon="' + t + '"></svg>');
}

test("header: small type icon + label only, no type badge, no caret button", () => {
  const { thHtml } = loadThHtml();
  const out = thHtml({ id: "stage", lbl: "Stage", type: "status" });
  assert.ok(out.includes('class="th-type-ic"'), "header must carry the small type icon");
  assert.ok(out.includes("Stage"), "header must show the label");
  assert.ok(!out.includes('class="th-type"'), "header must not render the type badge");
  assert.ok(!out.includes(">Status<"), "header must not show the type name as text");
  assert.ok(!out.includes("col-menu-btn"), "header must not render a caret button");
  assert.ok(!out.includes("▾"), "header must not render a caret glyph");
});

test("header: the title itself opens the menu, and the header drags to reorder", () => {
  const { thHtml } = loadThHtml();
  const out = thHtml({ id: "stage", lbl: "Stage", type: "status" });
  assert.ok(out.includes('data-colmenu="stage"'), "the clickable title must carry data-colmenu");
  assert.ok(out.includes('role="button"'), "the title must be keyboard-focusable as a button");
  assert.ok(out.includes('tabindex="0"'), "the title must be keyboard-focusable");
  assert.ok(out.includes('draggable="true"'), "the header must be draggable");
  assert.ok(out.includes('data-col-drag="stage"'), "the header must carry its drag id");
});

test("header: every column type has a type icon", () => {
  const labels = new Function("return " + /var TYPE_LABELS = (\{[^\n]*\});/.exec(crmAppSrc)[1])();
  const icons = new Function("return " + /var TYPE_ICONS = (\{[^\n]*\});/.exec(crmAppSrc)[1])();
  for (const type of Object.keys(labels)) {
    assert.ok(typeof icons[type] === "string" && icons[type] !== "", "no icon for type " + type);
  }
});

test("header: only the generic table views use thHtml (the 30 custom pages keep their own headers)", () => {
  assert.equal(count(crmAppSrc, "thHtml("), 3, "thHtml must be defined once and called from the two generic table views");
  assert.ok(crmAppSrc.includes("thHtml({ id: c.id, lbl: c.label, type: c.type })"), "seed table view must use thHtml");
});

test("header CSS: the icon is small, the title shows a hover state, drag states exist", () => {
  assert.ok(crmCss.includes(".th-type-ic"), "missing .th-type-ic");
  assert.ok(crmCss.includes(".th-inner:hover"), "the clickable title needs a hover state");
  assert.ok(crmCss.includes("th.col-dragging"), "missing drag state");
  assert.ok(crmCss.includes("th.col-drop-target"), "missing drop-target state");
  assert.ok(!crmCss.includes(".col-menu-btn"), "the removed caret button must not keep CSS");
});

// --- 2. Column menu: title click, all items kept, Column access added ------

test("column menu: every existing item is kept and Column access is added (admin only)", () => {
  const menu = sliceBetween(crmAppSrc, "function columnMenuFlow(dbKey, colId, anchorEl) {", "function columnAccessFlow(");
  for (const item of ["cmRename", "cmFilter", "cmHide", "cmGroup", "cmBoard", "cmCal", "cmTimeline", "cmGallery", "cmMap", "cmDelete", "cmAccess"]) {
    assert.ok(menu.includes('data-pop="' + item + '"'), "menu is missing " + item);
  }
  assert.ok(menu.includes("Column access"), "menu must offer Column access");
  assert.ok(menu.includes("signedInIsAdmin()"), "Column access must be admin-only in the menu");
  assert.ok(menu.includes("Rename column") && menu.includes("Filter by this column") && menu.includes("Hide column") && menu.includes("Group by this column") && menu.includes("Delete column"), "menu labels must be unchanged");
});

test("column access modal: role/user pickers for view and edit, admin note, save persists", () => {
  const flow = sliceBetween(crmAppSrc, "function columnAccessFlow(dbKey, colId) {", "function deleteColumnFlow(");
  assert.ok(flow.includes("Who can see it"), "modal must offer a view list");
  assert.ok(flow.includes("Who can edit it"), "modal must offer an edit list");
  assert.ok(flow.includes("Admins always see and edit every column"), "modal must state the admin rule");
  assert.ok(flow.includes("api.setColumnAccess(dbKey, colId, next)"), "modal must save through the access route");
  assert.ok(flow.includes("The title column is always visible"), "modal must explain the title exemption");
});

// --- 3. Client access helpers ------------------------------------------------

function loadClientAccess() {
  const src = sliceBetween(crmAppSrc, "function colAccessRule(dbKey, colId) {", "function allRolesList() {");
  const factory = new Function(
    "COLUMN_ACCESS", "currentUserRole", "effectiveUserName", "schemaFor",
    src + "\nreturn { colAccessRule, colCanView, colCanEdit };"
  );
  const access = {
    "crm:deals": {
      value: { viewRoles: ["Manager"], viewUsers: [], editRoles: [], editUsers: [] },
      stage: { viewRoles: [], viewUsers: [], editRoles: ["Manager"], editUsers: [] },
      next: { viewRoles: [], viewUsers: ["Sam Viewer"], editRoles: [], editUsers: [] },
      name: { viewRoles: ["Manager"], viewUsers: [], editRoles: ["Manager"], editUsers: [] },
    },
  };
  const roles = { "Brendan Steele": "Admin", "Mara Manager": "Manager", "Sam Viewer": "Viewer" };
  let current = "Sam Viewer";
  const fns = factory(access, (name) => roles[name] || "", () => current, () => [{ id: "name" }, { id: "value" }, { id: "stage" }, { id: "next" }]);
  return { ...fns, setCurrent: (name) => { current = name; } };
}

test("client access: no rule means everyone; view and edit lists restrict", () => {
  const a = loadClientAccess();
  // Sam Viewer: value is Manager-only to view, stage is editable by Manager only, next is Sam-only to view.
  assert.equal(a.colCanView("crm:deals", "value"), false, "Viewer must not see a Manager-only column");
  assert.equal(a.colCanEdit("crm:deals", "value"), false, "hidden implies not editable");
  assert.equal(a.colCanView("crm:deals", "stage"), true, "an open view list still shows the column");
  assert.equal(a.colCanEdit("crm:deals", "stage"), false, "a Manager-only edit list must block a Viewer");
  assert.equal(a.colCanView("crm:deals", "next"), true, "a user allow-list must show the column to that user");
  assert.equal(a.colCanEdit("crm:deals", "next"), true, "an open edit list lets a viewer edit");
  assert.equal(a.colCanView("crm:deals", "company"), true, "no rule means visible");
  assert.equal(a.colCanEdit("crm:deals", "company"), true, "no rule means editable");
});

test("client access: Admin sees and edits everything; the title stays visible", () => {
  const a = loadClientAccess();
  a.setCurrent("Brendan Steele");
  assert.equal(a.colCanView("crm:deals", "value"), true, "Admin must see a restricted column");
  assert.equal(a.colCanEdit("crm:deals", "stage"), true, "Admin must edit a restricted column");
  a.setCurrent("Sam Viewer");
  assert.equal(a.colCanView("crm:deals", "name"), true, "the title column stays visible for everyone");
  assert.equal(a.colCanEdit("crm:deals", "name"), false, "the title edit list still applies");
  a.setCurrent("Mara Manager");
  assert.equal(a.colCanView("crm:deals", "value"), true, "a Manager sees a Manager-only column");
  assert.equal(a.colCanEdit("crm:deals", "stage"), true, "a Manager edits a Manager-only column");
});

test("client access: the table, drawer, filter, and view guards all consult it", () => {
  assert.ok(crmAppSrc.includes("colCanView(dbKey, c.id)") || crmAppSrc.includes("colCanView(dbKey, col.id)"), "visibleSchema must consult colCanView");
  assert.ok(crmAppSrc.includes("function visibleSchema(dbKey) {"), "visibleSchema must exist");
  const vis = sliceBetween(crmAppSrc, "function visibleSchema(dbKey) {", "function ensureViews(dbKey) {");
  assert.ok(vis.includes("colCanView"), "visibleSchema must filter by column access");
  assert.ok(crmAppSrc.includes("viewDriveCol("), "non-table views must check their driving column");
  assert.ok(crmAppSrc.includes("seedPanelFields") && crmAppSrc.includes("colCanEdit(dbKey, col.id)"), "the record panel must gate read-only columns");
  assert.ok(crmAppSrc.includes("choiceCellButton") && crmAppSrc.includes("if (!colCanEdit(dbKey, colId)) return inner;"), "choice cells must not open a picker for a read-only column");
});

// --- 4. Client column order ----------------------------------------------------

function loadOrderSchema() {
  const src = sliceBetween(crmAppSrc, "function orderSchema(dbKey, list) {", "function schemaFor(dbKey) {");
  const factory = new Function("COLUMN_ORDERS", src + "\nreturn { orderSchema };");
  return factory({ "crm:deals": ["value", "name", "stage"] });
}

test("client order: a stored order reorders, drops unknown ids, appends new columns", () => {
  const { orderSchema } = loadOrderSchema();
  const cols = [{ id: "name" }, { id: "stage" }, { id: "value" }, { id: "next" }];
  assert.deepEqual(orderSchema("crm:deals", cols).map((c) => c.id), ["value", "name", "stage", "next"]);
  assert.deepEqual(orderSchema("crm:contacts", cols).map((c) => c.id), ["name", "stage", "value", "next"], "no stored order means schema order");
});

test("client order: drag binding persists through the order route and skips the resize handle", () => {
  const drag = sliceBetween(crmAppSrc, "function bindTableColumnDrag(dbKey) {", "/* Drag a table column's right edge to resize it.");
  assert.ok(drag.includes("api.setColumnOrder(dbKey, ids)"), "a drop must persist the new order");
  assert.ok(drag.includes("COLUMN_ORDERS[dbKey] = ids"), "a drop must update the in-memory order");
  assert.ok(drag.includes('data-col-resize'), "a drag starting on the resize handle must not reorder");
  assert.ok(drag.includes("isPreviewing()"), "a preview must not reorder");
  assert.ok(crmAppSrc.includes("bindTableColumnDrag(currentDbKey())"), "CRM pages must bind the drag");
  assert.ok(crmAppSrc.includes("bindTableColumnDrag(dbKey)"), "seed pages must bind the drag");
});

// --- 5. Lib rules: fake ActusDb ----------------------------------------------

function accessDb(initialAccess = [], users = []) {
  const rows = initialAccess.map((r) => ({ ...r }));
  return {
    rows,
    prepare(sql) {
      if (sql.includes("SELECT 1 FROM column_access")) {
        return { all: async () => [{ "1": 1 }], get: async () => ({ "1": 1 }), run: async () => ({ changes: 0 }) };
      }
      if (sql.startsWith("SELECT db_key, col_id, view_roles, view_users, edit_roles, edit_users FROM column_access ORDER BY")) {
        return { all: async () => rows.slice(), get: async () => undefined, run: async () => ({ changes: 0 }) };
      }
      if (sql.startsWith("SELECT db_key, col_id, view_roles, view_users, edit_roles, edit_users FROM column_access WHERE")) {
        return {
          all: async () => [],
          get: async (dbKey, colId) => rows.find((r) => r.db_key === dbKey && r.col_id === colId),
          run: async () => ({ changes: 0 }),
        };
      }
      if (sql.startsWith("INSERT INTO column_access")) {
        return {
          all: async () => [],
          get: async () => undefined,
          run: async (dbKey, colId, viewRoles, viewUsers, editRoles, editUsers) => {
            const existing = rows.find((r) => r.db_key === dbKey && r.col_id === colId);
            const rec = { db_key: dbKey, col_id: colId, view_roles: viewRoles, view_users: viewUsers, edit_roles: editRoles, edit_users: editUsers };
            if (existing) Object.assign(existing, rec);
            else rows.push(rec);
            return { changes: 1 };
          },
        };
      }
      if (sql.startsWith("DELETE FROM column_access")) {
        return {
          all: async () => [],
          get: async () => undefined,
          run: async (dbKey, colId) => {
            const i = rows.findIndex((r) => r.db_key === dbKey && r.col_id === colId);
            if (i !== -1) rows.splice(i, 1);
            return { changes: 1 };
          },
        };
      }
      if (sql.includes("SELECT cols FROM seed_dbs")) {
        return {
          all: async () => [],
          get: async () => ({ cols: JSON.stringify([["User"], ["Role", "chip"], ["Last active", "date"], ["Status", "chip"], ["Cost rate", "money"], ["Email"]]) }),
          run: async () => ({ changes: 0 }),
        };
      }
      if (sql.includes("FROM seed_rows WHERE db_key")) {
        return {
          all: async () => users.map((u) => ({ id: u[0], cells: JSON.stringify(u) })),
          get: async () => undefined,
          run: async () => ({ changes: 0 }),
        };
      }
      if (sql.startsWith("SELECT col_id, type FROM custom_cols")) {
        return { all: async () => [], get: async () => undefined, run: async () => ({ changes: 0 }) };
      }
      if (sql.startsWith("SELECT options FROM custom_cols")) {
        return { all: async () => [], get: async () => undefined, run: async () => ({ changes: 0 }) };
      }
      throw new Error("unexpected SQL in fake db: " + sql);
    },
    exec: async () => {},
    query: async () => ({ rows: [], rowCount: 0 }),
  };
}

const ADMIN = { name: "Brendan Steele", role: "Admin", userId: "u1" };
const VIEWER = { name: "Sam Viewer", role: "Viewer", userId: "u2" };
const MANAGER = { name: "Mara Manager", role: "Manager", userId: "u3" };

test("lib rules: no rule is open; Admin bypasses every rule; lists restrict", () => {
  assert.equal(canViewColumn(null, VIEWER), true);
  assert.equal(canEditColumn(null, VIEWER), true);
  assert.equal(canViewColumn(null, null), true, "an unidentified caller is unrestricted");
  const rule = { dbKey: "crm:deals", colId: "value", viewRoles: ["Manager"], viewUsers: [], editRoles: ["Manager"], editUsers: [] };
  assert.equal(canViewColumn(rule, ADMIN), true, "Admin sees a restricted column");
  assert.equal(canEditColumn(rule, ADMIN), true, "Admin edits a restricted column");
  assert.equal(canViewColumn(rule, MANAGER), true);
  assert.equal(canEditColumn(rule, MANAGER), true);
  assert.equal(canViewColumn(rule, VIEWER), false);
  assert.equal(canEditColumn(rule, VIEWER), false);
  const editOnly = { ...rule, viewRoles: [], editRoles: ["Manager"] };
  assert.equal(canViewColumn(editOnly, VIEWER), true, "an open view list shows the column");
  assert.equal(canEditColumn(editOnly, VIEWER), false, "a Manager-only edit list blocks a Viewer");
  const userRule = { ...rule, viewRoles: [], viewUsers: ["Sam Viewer"], editRoles: [] };
  assert.equal(canViewColumn(userRule, VIEWER), true, "a user allow-list shows the column to that user");
  assert.equal(canEditColumn(userRule, VIEWER), true);
});

test("lib storage: set/get round-trips, and all-empty lists delete the row", async () => {
  const db = accessDb();
  const saved = await setColumnAccess(db, "crm:deals", "value", { viewRoles: ["Manager"], editRoles: ["Manager"] });
  assert.equal(saved?.viewRoles[0], "Manager");
  assert.equal(db.rows.length, 1);
  const got = await getColumnAccess(db, "crm:deals", "value");
  assert.equal(got?.editRoles[0], "Manager");
  assert.equal(await getColumnAccess(db, "crm:deals", "stage"), null, "no row means the default");
  const cleared = await setColumnAccess(db, "crm:deals", "value", { viewRoles: [], viewUsers: [], editRoles: [], editUsers: [] });
  assert.equal(cleared, null, "all-empty lists mean the default");
  assert.equal(db.rows.length, 0, "the row must be deleted, not stored empty");
});

test("lib storage: hiddenColumnIds and firstNonEditableColumn answer from the rows", async () => {
  const db = accessDb([
    { db_key: "crm:deals", col_id: "value", view_roles: '["Manager"]', view_users: "[]", edit_roles: "[]", edit_users: "[]" },
    { db_key: "crm:deals", col_id: "stage", view_roles: "[]", view_users: "[]", edit_roles: '["Manager"]', edit_users: "[]" },
  ]);
  assert.deepEqual(await hiddenColumnIds(db, "crm:deals", VIEWER), ["value"]);
  assert.deepEqual(await hiddenColumnIds(db, "crm:deals", ADMIN), [], "Admin hides nothing");
  assert.equal(await firstNonEditableColumn(db, "crm:deals", ["stage", "value"], VIEWER), "stage");
  assert.equal(await firstNonEditableColumn(db, "crm:deals", ["stage"], MANAGER), null);
});

test("lib identity: session wins, else the actor name resolves to its role, unknown is null", async () => {
  const users = [
    ["u1", "Brendan Steele", "Admin", "2026-12-05", "Active", 95, "actuserp@gmail.com"],
    ["u2", "Sam Viewer", "Viewer", "2026-12-05", "Active", 60, ""],
  ];
  const db = accessDb([], users);
  assert.deepEqual(await resolveActingUser(db, ADMIN, "Sam Viewer"), ADMIN, "a session beats the actor field");
  assert.deepEqual(await resolveActingUser(db, null, "Sam Viewer"), { name: "Sam Viewer", role: "Viewer", userId: "u2" });
  assert.deepEqual(await resolveActingUser(db, null, "Brendan Steele"), { name: "Brendan Steele", role: "Admin", userId: "u1" });
  assert.equal(await resolveActingUser(db, null, "Nobody Here"), null);
  assert.equal(await resolveActingUser(db, null, null), null);
});

test("lib writes: a changed read-only column is denied, an unchanged one is not; creates compare to the default", async () => {
  const db = accessDb([
    { db_key: "crm:deals", col_id: "value", view_roles: "[]", view_users: "[]", edit_roles: '["Manager"]', edit_users: "[]" },
    { db_key: "crm:deals", col_id: "stage", view_roles: "[]", view_users: "[]", edit_roles: '["Manager"]', edit_users: "[]" },
  ]);
  const before = { id: "d1", name: "Deal One", stage: "New lead", value: 5000 };
  const changedValue = { ...before, value: 6000 };
  assert.equal(await firstDeniedWriteColumn(db, "crm:deals", before, changedValue, VIEWER), "value");
  const changedStage = { ...before, name: "Deal Two" };
  assert.equal(await firstDeniedWriteColumn(db, "crm:deals", before, changedStage, VIEWER), null, "changing an editable column is fine");
  assert.equal(await firstDeniedWriteColumn(db, "crm:deals", before, changedValue, ADMIN), null, "Admin may change anything");
  // Creates: the default stage ("New lead") and default value (0) pass; a set value does not.
  const createdDefault = { id: "d2", name: "New", stage: "New lead", value: 0 };
  assert.equal(await firstDeniedWriteColumn(db, "crm:deals", null, createdDefault, VIEWER), null);
  const createdSet = { id: "d2", name: "New", stage: "New lead", value: 9000 };
  assert.equal(await firstDeniedWriteColumn(db, "crm:deals", null, createdSet, VIEWER), "value");
});

test("lib writes: restoreHiddenValues puts hidden values back before a full-record save", async () => {
  const db = accessDb([
    { db_key: "crm:deals", col_id: "value", view_roles: '["Manager"]', view_users: "[]", edit_roles: "[]", edit_users: "[]" },
  ]);
  const before = { id: "d1", name: "Deal One", value: 5000 };
  const stripped = { id: "d1", name: "Deal Two" };
  await restoreHiddenValues(db, "crm:deals", before, stripped, VIEWER);
  assert.equal(stripped.value, 5000, "the hidden value must survive a save from a stripped payload");
  assert.equal(stripped.name, "Deal Two", "the edited value still lands");
});

test("lib order: applyColumnOrder reorders, drops unknown ids, appends new columns", () => {
  const cols = [{ id: "a" }, { id: "b" }, { id: "c" }];
  assert.deepEqual(applyColumnOrder(cols, ["c", "a"]).map((c) => c.id), ["c", "a", "b"]);
  assert.deepEqual(applyColumnOrder(cols, ["c", "gone", "a"]).map((c) => c.id), ["c", "a", "b"], "unknown ids drop out");
  assert.deepEqual(applyColumnOrder(cols, undefined).map((c) => c.id), ["a", "b", "c"], "no order means schema order");
  assert.deepEqual(applyColumnOrder(cols, []).map((c) => c.id), ["a", "b", "c"]);
});

test("lib order: setColumnOrder stores the ids as JSON", async () => {
  const stored = {};
  const db = {
    prepare(sql) {
      if (sql.startsWith("INSERT INTO column_orders")) {
        return { all: async () => [], get: async () => undefined, run: async (dbKey, colIds) => { stored[dbKey] = colIds; return { changes: 1 }; } };
      }
      if (sql.startsWith("SELECT db_key, col_ids FROM column_orders")) {
        return { all: async () => Object.entries(stored).map(([db_key, col_ids]) => ({ db_key, col_ids })), get: async () => undefined, run: async () => ({ changes: 0 }) };
      }
      throw new Error("unexpected SQL in fake db: " + sql);
    },
    exec: async () => {},
    query: async () => ({ rows: [], rowCount: 0 }),
  };
  await setColumnOrder(db, "crm:deals", ["value", "name"]);
  assert.deepEqual(await listColumnOrders(db), { "crm:deals": ["value", "name"] });
});

// --- 6. Route gating: signed-out, no actor -----------------------------------

async function jsonBody(res) {
  return res.json().catch(() => null);
}

test("POST /api/columns/access is admin-gated: signed-out with no actor gets 401", async () => {
  const { POST } = await import("../src/app/api/columns/access/route.ts");
  const res = await POST(
    new Request("http://localhost/api/columns/access", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dbKey: "crm:deals", colId: "value", viewRoles: ["Manager"] }),
    })
  );
  assert.equal(res.status, 401);
  assert.equal((await jsonBody(res))?.error, "Not signed in");
});

test("POST /api/columns/access validates before touching the database", async () => {
  const { POST } = await import("../src/app/api/columns/access/route.ts");
  const res = await POST(
    new Request("http://localhost/api/columns/access", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dbKey: "crm:deals" }),
    })
  );
  assert.equal(res.status, 400);
});

test("GET /api/columns/access requires dbKey and colId", async () => {
  const { GET } = await import("../src/app/api/columns/access/route.ts");
  const res = await GET(new Request("http://localhost/api/columns/access"));
  assert.equal(res.status, 400);
});

// --- 7. Grouping still works ---------------------------------------------------

test("grouping: the column menu still groups, and the grouped table still repeats its header", () => {
  const menu = sliceBetween(crmAppSrc, "function columnMenuFlow(dbKey, colId, anchorEl) {", "function columnAccessFlow(");
  assert.ok(menu.includes("popHandlers.cmGroup"), "Group by must still be offered");
  assert.ok(menu.includes('GROUPABLE_TYPES.indexOf(col.type) !== -1'), "Group by must stay limited to groupable types");
  assert.ok(crmAppSrc.includes("function groupedTableBody("), "groupedTableBody must still exist");
  assert.ok(crmAppSrc.includes("groupedTableBody(currentDbKey(), av, rows,"), "the CRM table must still group");
});

// --- Live Postgres tests (skipped without Postgres) ---------------------------

import { applyMigrations, createScratchDb, findLivePostgres, scratchDbUrl } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
if (!live) {
  console.log(
    "column-headers: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; live enforcement tests skipped."
  );
}

const dbName = live ? await createScratchDb(admin, "actus_colheaders_test") : null;
let db = null;
let closeDb = null;

if (live) {
  const scratchUrl = scratchDbUrl(adminUrl, dbName);
  process.env.DATABASE_URL = scratchUrl;
  await applyMigrations(scratchUrl, (msg) => console.log("column-headers: " + msg));
  const dbMod = await import("../src/lib/db.ts");
  db = dbMod.getDb();
  closeDb = dbMod.closeDb;
}

test.after(async () => {
  if (!live) return;
  if (closeDb) await closeDb();
  if (process.env.ACTUS_COLHEADERS_TEST_KEEP_DB) {
    console.log(`Scratch database kept: ${dbName} on ${adminUrl}`);
  } else {
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  }
  await admin.end();
});

const liveTest = live ? test : test.skip;

async function seedLiveFixtures() {
  await db.prepare("INSERT INTO seed_dbs (key, module, sub_key, cols) VALUES (?, ?, ?, ?)").run(
    "users:users",
    "users",
    "users",
    JSON.stringify([["User"], ["Role", "chip"], ["Last active", "date"], ["Status", "chip"], ["Cost rate", "money"], ["Email"]])
  );
  const insertUser = await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)");
  await insertUser.run("users:users", "u1", JSON.stringify(["u1", "Brendan Steele", "Admin", "2026-12-05", "Active", 95, "actuserp@gmail.com"]), 0);
  await insertUser.run("users:users", "u2", JSON.stringify(["u2", "Sam Viewer", "Viewer", "2026-12-05", "Active", 60, ""]), 1);
  await db.prepare("INSERT INTO seed_dbs (key, module, sub_key, cols) VALUES (?, ?, ?, ?)").run(
    "test:colheaders",
    "test",
    "colheaders",
    JSON.stringify([["Title"], ["Secret", "text"], ["Amount", "money"]])
  );
  await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
    "test:colheaders",
    "r1",
    JSON.stringify(["r1", "Alpha", "s3cr3t", 42]),
    0
  );
  await db.prepare("INSERT INTO crm_records (db, id, data, position) VALUES (?, ?, ?, ?)").run(
    "deals",
    "d1",
    JSON.stringify({ id: "d1", name: "Deal One", company: "", contact: "", stage: "New lead", value: 5000, next: "2026-12-20", cover: "", owner: 0, entity: "Entity 1", location: "Fort Mill", department: "Sales", project: "" }),
    0
  );
}

liveTest("live: a column hidden from a Viewer is blanked by GET /api/seed-rows and kept for the Admin", async () => {
  await seedLiveFixtures();
  await setColumnAccess(db, "test:colheaders", "c1", { viewRoles: ["Admin"] });
  const { GET } = await import("../src/app/api/seed-rows/route.ts");
  const viewerRes = await GET(new Request("http://localhost/api/seed-rows?dbKey=test:colheaders&asUser=Sam%20Viewer"));
  assert.equal(viewerRes.status, 200, await viewerRes.text());
  const viewer = await viewerRes.json();
  assert.equal(viewer.rows[0][1], "Alpha", "the title stays visible");
  assert.equal(viewer.rows[0][2], "", "the hidden column value must be blanked for the Viewer");
  assert.equal(viewer.rows[0][3], 42, "other columns are untouched");
  const adminRes = await GET(new Request("http://localhost/api/seed-rows?dbKey=test:colheaders&asUser=Brendan%20Steele"));
  assert.equal((await adminRes.json()).rows[0][2], "s3cr3t", "the Admin still sees the value");
});

liveTest("live: a read-only column rejects a write via the API, an editable one does not", async () => {
  await setColumnAccess(db, "test:colheaders", "c2", { editRoles: ["Admin"] });
  const { POST } = await import("../src/app/api/seed-rows/cell/route.ts");
  const post = (actor, value) =>
    POST(
      new Request("http://localhost/api/seed-rows/cell", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dbKey: "test:colheaders", rowId: "r1", seedIdx: 2, value, actor }),
      })
    );
  const denied = await post("Sam Viewer", 99);
  assert.equal(denied.status, 403, await denied.text());
  assert.match((await denied.json()).error, /read-only/);
  const row = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get("test:colheaders", "r1");
  assert.equal(JSON.parse(row.cells)[3], 42, "the denied write must not land");
  const allowed = await post("Brendan Steele", 43);
  assert.equal(allowed.status, 200, await allowed.text());
  const row2 = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get("test:colheaders", "r1");
  assert.equal(JSON.parse(row2.cells)[3], 43, "the Admin write lands");
});

liveTest("live: a read-only CRM column rejects a batch write, and an untouched value survives", async () => {
  await setColumnAccess(db, "crm:deals", "value", { editRoles: ["Admin"] });
  const { POST } = await import("../src/app/api/records/batch/route.ts");
  const rec = { id: "d1", name: "Deal One", company: "", contact: "", stage: "New lead", value: 5000, next: "2026-12-20", cover: "", owner: 0, entity: "Entity 1", location: "Fort Mill", department: "Sales", project: "" };
  const denied = await POST(
    new Request("http://localhost/api/records/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ records: [{ db: "deals", rec: { ...rec, value: 6000 } }], actor: "Sam Viewer" }),
    })
  );
  assert.equal(denied.status, 403, await denied.text());
  const allowed = await POST(
    new Request("http://localhost/api/records/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ records: [{ db: "deals", rec: { ...rec, name: "Deal Two" } }], actor: "Sam Viewer" }),
    })
  );
  assert.equal(allowed.status, 200, await allowed.text());
  const row = await db.prepare("SELECT data FROM crm_records WHERE db = ? AND id = ?").get("deals", "d1");
  const stored = JSON.parse(row.data);
  assert.equal(stored.name, "Deal Two", "the editable change lands");
  assert.equal(stored.value, 5000, "the untouched read-only value survives");
});

liveTest("live: column access is admin-only over HTTP, and the order route validates", async () => {
  const { POST: accessPost, GET: accessGet } = await import("../src/app/api/columns/access/route.ts");
  const post = (body) =>
    accessPost(
      new Request("http://localhost/api/columns/access", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
    );
  const viewerDenied = await post({ dbKey: "test:colheaders", colId: "c1", viewRoles: ["Admin"], actor: "Sam Viewer" });
  assert.equal(viewerDenied.status, 403, await viewerDenied.text());
  const adminOk = await post({ dbKey: "test:colheaders", colId: "c1", viewRoles: ["Admin"], actor: "Brendan Steele" });
  assert.equal(adminOk.status, 200, await adminOk.text());
  const got = await accessGet(new Request("http://localhost/api/columns/access?dbKey=test:colheaders&colId=c1"));
  assert.deepEqual((await got.json()).rule?.viewRoles, ["Admin"]);

  const { POST: orderPost } = await import("../src/app/api/columns/order/route.ts");
  const order = (body) =>
    orderPost(
      new Request("http://localhost/api/columns/order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
    );
  const saved = await order({ dbKey: "test:colheaders", colIds: ["c2", "c0", "c1"] });
  assert.equal(saved.status, 200, await saved.text());
  assert.deepEqual(await listColumnOrders(db), { "test:colheaders": ["c2", "c0", "c1"] });
  const badId = await order({ dbKey: "test:colheaders", colIds: ["c2", "nope"] });
  assert.equal(badId.status, 400);
  const badDb = await order({ dbKey: "test:nope", colIds: ["c0"] });
  assert.equal(badDb.status, 404);
});

liveTest("live: GET /api/state strips a hidden CRM value for a Viewer and keeps it for the Admin", async () => {
  await setColumnAccess(db, "crm:deals", "value", { viewRoles: ["Admin"] });
  const { GET } = await import("../src/app/api/state/route.ts");
  const viewerRes = await GET(new Request("http://localhost/api/state?asUser=Sam%20Viewer"));
  assert.equal(viewerRes.status, 200, await viewerRes.text());
  const viewer = await viewerRes.json();
  assert.equal(viewer.dbs.deals.records[0].name, "Deal Two", "the record itself is still returned");
  assert.equal("value" in viewer.dbs.deals.records[0], false, "the hidden value must not be in the payload");
  const adminRes = await GET(new Request("http://localhost/api/state?asUser=Brendan%20Steele"));
  assert.equal((await adminRes.json()).dbs.deals.records[0].value, 5000, "the Admin still gets the value");
});
