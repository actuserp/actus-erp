// Website builder layout (Dec 15, 2026 screenshots): too many
// scrollbars on a small screen. WordPress backend layout: one page
// scroll, collapsible components drawer, fluid canvas, Post / Block
// settings tabs, sticky top bar, bottom meta boxes.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const css = fs.readFileSync(path.join(root, "src/components/website/website-editor.css"), "utf8");
const tsx = fs.readFileSync(path.join(root, "src/components/website/WebsiteEditor.tsx"), "utf8");

test("one page scroll: canvas has no fixed height or own overflow", () => {
  assert.doesNotMatch(css, /height: calc\(100vh - 260px\)/);
  assert.match(css, /\.website-editor-canvas \{[^}]*overflow: visible/);
  assert.match(css, /overflow-x: hidden/, "no horizontal scrollbar on canvas");
  assert.match(css, /minmax\(0, 1fr\)/, "fluid canvas column");
});

test("sticky top bar with Save, panel toggles, Post and Block tabs", () => {
  assert.match(css, /\.website-editor-bar \{[^}]*position: sticky/);
  assert.match(tsx, /Hide components/);
  assert.match(tsx, /Hide settings/);
  assert.match(tsx, /role="tablist" aria-label="Settings"/);
  assert.match(tsx, />\s*Post\s*</);
  assert.match(tsx, />\s*Block\s*</);
  assert.match(tsx, /website-editor-post/, "single right settings panel");
});

test("bottom meta boxes are collapsible details", () => {
  assert.match(tsx, /website-editor-meta/);
  for (const label of ["SEO", "Blocks in order", "Versions", "Visual diff", "Approval queue"]) {
    assert.ok(tsx.includes(`<summary>${label}`) || tsx.includes(`<summary>${label} `), label);
  }
});

test("thin overlay scrollbars only in side panels, responsive breakpoints", () => {
  assert.match(css, /scrollbar-width: thin/);
  assert.match(css, /::-webkit-scrollbar \{\s*\n\s*width: 6px/);
  for (const bp of ["1280px", "1024px", "860px", "640px"]) {
    assert.ok(css.includes(`@media (max-width: ${bp})`), bp);
  }
  assert.match(css, /hide-left/);
  assert.match(css, /hide-right/);
});
