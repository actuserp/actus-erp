import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const css = fs.readFileSync(new URL("../src/app/erp/crm.css", import.meta.url), "utf8");
const app = fs.readFileSync(new URL("../src/app/erp/crm-app.js", import.meta.url), "utf8");
test("table scroll contained, toolbar/page never scroll x", () => {
  assert.match(css, /\.page \{[^}]*overflow-x: hidden;/s);
  assert.match(css, /\.table-wrap \{[^}]*overflow: auto;[^}]*max-width: 100%;[^}]*scrollbar-gutter: stable;/s);
  assert.match(css, /\.toolbar \{[^}]*max-width: 100%;/s);
});
test("sticky header and frozen first column opaque", () => {
  assert.match(css, /table\.db th \{[^}]*position: sticky; top: 0; z-index: 12;/s);
  assert.match(css, /table\.db td:first-child \{ position: sticky; left: 0; z-index: 11;/);
  assert.match(css, /table\.db th:first-child \{ left: 0; z-index: 14;/);
  assert.match(css, /border-collapse: separate; border-spacing: 0;/);
});
test("rows capped, empty state visible in pane", () => {
  assert.match(css, /table\.db td \{[^}]*max-width: 280px;/s);
  assert.match(css, /-webkit-line-clamp: 3/);
  assert.match(css, /\.empty-state \{[^}]*position: sticky; left: 12px; width: min\(640px/s);
});
test("modal save re-enabled on open and close (Codex P1)", () => {
  assert.match(app, /\$\("modalSave"\)\.disabled = false; \$\("modalSave"\)\.textContent/);
  assert.match(app, /function closeModal\(\) \{[^}]*sb\.disabled = false;/s);
});
