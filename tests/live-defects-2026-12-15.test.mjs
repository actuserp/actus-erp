// Live dc28d31 defects (Dec 15, 2026): staging anchors, editor zoom
// on Post tab, module tab right-click menu completeness.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
test("staging anchors carry ids and hash scroll", () => {
  const blocks = read("src/components/website/block-components.tsx");
  assert.match(blocks, /headingText\.includes\("constraint"\) \? "constraints"/);
  assert.match(blocks, /"process-tree"/);
  assert.match(blocks, /block\.type === "Pricing" \|\| headingText === "pricing" \? "pricing"/);
  assert.match(blocks, /scrollMarginTop: 84/);
  assert.match(blocks, /hashchange/);
  assert.match(blocks, /scrollIntoView/);
});
test("Post tab overlays canvas so zoom stays stable", () => {
  const css = read("src/components/website/website-editor.css");
  assert.match(css, /\.website-editor-main\.post-tab \{\s*grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(css, /\.website-editor-main\.post-tab \.website-editor-post \{\s*position: absolute;/);
  assert.doesNotMatch(css, /post-tab \{\s*grid-template-columns: minmax\(0, 1fr\) 300px/);
});
test("module tabs get full Notion right-click menu", () => {
  const app = read("src/app/erp/crm-app.js");
  for (const label of ["Pin to my layout","Available offline","Copy link","Duplicate","Rename","Move to","Move to Trash","Turn into","Open in new tab","Open in new window","Open in side peek","Hide tab","Add sub-tab","Last edited"])
    assert.ok(app.includes(label), label);
  assert.match(app, /data-fav-href/);
  assert.match(app, /sub-title" data-module=/);
  assert.match(app, /el\.closest\("\[data-module\]"\)/);
});
test("nested public routing and flat redirects", () => {
  const single = read("src/app/site/[postType]/[slug]/page.tsx");
  assert.match(single, /findPublishedBySlug\(`\$\{postType\}\/\$\{slug\}`, await getSite/); // site-scoped slug lookup (Batch 2 F13)
  const segment = read("src/app/site/[postType]/page.tsx");
  assert.match(segment, /ACTUS_SLUG_REDIRECTS\[postType\]/);
  const staging = read("src/app/website-preview/[site]/[[...slug]]/page.tsx");
  assert.match(staging, /ACTUS_SLUG_REDIRECTS\[path\]/);
});
