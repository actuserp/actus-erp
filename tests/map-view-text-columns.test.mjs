// Map view from a text column (Dec 11, 2026): a map view plots
// addresses by geocoding the address text through Nominatim, so a
// Text column holding addresses works as well as a Place column.
// Before this fix the address-column lists only accepted Place
// columns, so a user who added a "Home Address" column (which the
// add-column dialog defaults to type "text") was never offered a map
// view at all.
//
// The behavioural check runs the real mapAddressCols helper extracted
// from crm-app.js against synthetic schemas; the wiring checks are
// source assertions on the add-view flow, the new-view flow, the map
// settings flow, and the column menu.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const crmAppSrc = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");

function sliceBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start !== -1, "could not find '" + startMarker + "' in crm-app.js");
  const end = src.indexOf(endMarker, start);
  assert.ok(end !== -1, "could not find '" + endMarker + "' after '" + startMarker + "' in crm-app.js");
  return src.slice(start, end);
}

// Extract the real mapAddressCols helper and run it. It is a plain
// function of a schema (an array of { id, label, type }).
const helperSrc = sliceBetween(
  crmAppSrc,
  "function mapAddressCols(schema) {",
  "function addViewFlow"
);
const mapAddressCols = new Function(helperSrc + "\nreturn mapAddressCols;")();

const fakeSchema = [
  { id: "c1", label: "Name", type: "text" },
  { id: "c2", label: "Home Address", type: "text" },
  { id: "c3", label: "Office", type: "place" },
  { id: "c4", label: "Hired", type: "date" },
  { id: "c5", label: "Role", type: "select" },
  { id: "c6", label: "Photo", type: "file" },
  { id: "c7", label: "Cost rate", type: "number" },
];

test("mapAddressCols returns Place and Text columns", () => {
  const cols = mapAddressCols(fakeSchema);
  // "Name" is a text column too, so it is included: any text column
  // can hold an address. Date, Select, File, and Number are excluded.
  assert.deepEqual(cols.map((c) => c.label), ["Name", "Home Address", "Office"]);
});

test("mapAddressCols returns Text columns when there is no Place column", () => {
  const cols = mapAddressCols(fakeSchema.filter((c) => c.type !== "place"));
  assert.deepEqual(cols.map((c) => c.label), ["Name", "Home Address"]);
});

test("mapAddressCols returns nothing when there is no Place or Text column", () => {
  const cols = mapAddressCols(fakeSchema.filter((c) => c.type === "date" || c.type === "select"));
  assert.deepEqual(cols, []);
});

test("the Users-style schema with a text Home Address yields a map column", () => {
  // Mirrors the live Users table: the user added "Home Address" as a
  // text column (the add-column default), so it must be selectable.
  const usersSchema = [
    { id: "u1", label: "User", type: "text" },
    { id: "u2", label: "Role", type: "select" },
    { id: "u3", label: "Email", type: "text" },
    { id: "u4", label: "Home Address", type: "text" },
  ];
  const cols = mapAddressCols(usersSchema);
  assert.ok(cols.some((c) => c.label === "Home Address"), "Home Address (text) must be a map address column");
});

test("add-view flow gates the map on Place or Text columns", () => {
  assert.ok(crmAppSrc.includes("var hasMapCol = mapAddressCols(schema).length > 0;"), "addViewFlow should use mapAddressCols");
  assert.ok(crmAppSrc.includes("Add a Place or Text column first to get a map."), "add-view note should say Place or Text");
  assert.ok(!crmAppSrc.includes("Add a Place column first to get a map."), "no place-only map message should remain");
});

test("new-view flow lists Place or Text columns for the map address", () => {
  assert.ok(crmAppSrc.includes("var addrCols = mapAddressCols(schema);"), "newViewFlow should use mapAddressCols");
  assert.ok(crmAppSrc.includes("Add a Place or Text column first."), "new-view Done guard should say Place or Text");
});

test("map settings lists Place or Text columns", () => {
  assert.ok(crmAppSrc.includes("var addrCols = mapAddressCols(schemaFor(dbKey));"), "mapSettingsFlow should use mapAddressCols");
  assert.ok(crmAppSrc.includes("Pick which Place or Text column supplies the addresses to plot."), "map settings should say Place or Text");
});

test("column menu offers a map view from a Text column", () => {
  assert.ok(
    crmAppSrc.includes('if (col.type === "place" || col.type === "text") html += \'<div class="pop-sep"></div><button type="button" class="pop-item" data-pop="cmMap">\''),
    "column menu should offer Create map view for place and text columns"
  );
});

test("add-column dialog says Place and Text columns can become map views", () => {
  assert.ok(crmAppSrc.includes("Place and Text columns can become map views."), "add-column dialog should mention Text columns");
});
