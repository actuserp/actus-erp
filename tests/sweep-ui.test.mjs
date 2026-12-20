import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const app = readFileSync(new URL("../src/app/erp/crm-app.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../src/app/erp/crm.css", import.meta.url), "utf8");

test("sweep UI: today refreshes and entity choice persists", () => {
  assert.match(app, /function refreshToday\(\)/);
  assert.match(app, /actus-entity-choice/);
});

test("sweep UI: empty tables keep headers and sort is discoverable", () => {
  assert.match(app, /No records in \' \+ esc\(entityDisplayName\(state\.activeEntity\)\) \+ \' yet\./);
  assert.match(app, /seedSortSel/);
  assert.match(app, /Sort: default order/);
});

test("sweep UI: column creation confirms and relation target is chosen", () => {
  assert.match(app, /Nothing is added until you confirm/);
  assert.match(app, /Choose a database/);
  assert.doesNotMatch(app, /if \(selectedType !== "relation"\) commitAddColumn/);
});

test("sweep UI: marketing label is exact and audit trail is read only", () => {
  assert.match(app, /m\.label = "Marketing\/advertising"/);
  assert.match(app, /dbKey === "users:audit-trail"\) return false/);
});

test("sweep UI: wide tables scroll instead of clipping", () => {
  assert.match(css, /table\.db \{[^}]*width: max-content/);
  assert.match(css, /\.report-table \{ width: max-content; min-width: 100%; \}/);
});
