import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);
const { ACTUS_FOOTER, ACTUS_FOOTER_COLUMNS } = await import("../src/lib/website/actus-footer.ts");
const { ACTUS_SITE_PAGES } = await import("../src/lib/website/actus-site.ts");
const { designFromRoot } = await import("../src/lib/website/builder.ts");

test("mega footer groups all mapped pages, no competitor names", () => {
  assert.deepEqual(ACTUS_FOOTER_COLUMNS.map(c => c.title),
    ["Product", "Features", "Industries", "Resources", "Company", "Legal"]);
  const hrefs = new Set(ACTUS_FOOTER.links.map(l => l.href));
  for (const page of ACTUS_SITE_PAGES) assert.ok(hrefs.has(`/${page.slug}`), page.slug);
  assert.ok(ACTUS_SITE_PAGES.length >= 78);
  for (const href of ["/", "/features", "/industries", "/request-a-feature", "/ai-assistants", "/llms.txt", "/sitemap.xml", "/privacy", "/terms"])
    assert.ok(hrefs.has(href), href);
  assert.doesNotMatch(JSON.stringify(ACTUS_FOOTER), /notion|quickbooks|odoo|erpnext|murphy|burgundy/i);
  assert.equal(ACTUS_FOOTER.copyright, "© 2026 Actus ERP");
  assert.equal(ACTUS_FOOTER.newsletter, true);
});

test("footer columns survive design parsing without truncation", () => {
  const design = designFromRoot({ design: { footerColumns: ACTUS_FOOTER.columns, footerLinks: ACTUS_FOOTER.links } });
  assert.equal(design.footerColumns.length, 6);
  assert.ok(design.footerColumns[2].links.length >= 35, "industries column");
  assert.ok(design.footerLinks.length >= 90, "flat footer links");
});
