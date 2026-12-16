import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);
const { ACTUS_FOOTER, ACTUS_FOOTER_COLUMNS, ACTUS_HEADER_LINKS } = await import("../src/lib/website/actus-footer.ts");
const { designFromRoot } = await import("../src/lib/website/builder.ts");

test("footer carries important links only, no duplicates, no competitor names", () => {
  assert.deepEqual(ACTUS_FOOTER_COLUMNS.map(c => c.title),
    ["Product", "Features", "Industries", "Resources", "Company", "Legal"]);
  const hrefs = ACTUS_FOOTER.links.map(l => l.href);
  assert.equal(new Set(hrefs).size, hrefs.length, "no duplicate footer hrefs");
  assert.ok(hrefs.length <= 40, `important links only, got ${hrefs.length}`);
  for (const col of ACTUS_FOOTER_COLUMNS) assert.ok(col.links.length <= 8, col.title);
  for (const href of ["/features", "/pricing", "/open-source", "/industries", "/blog",
    "/request-a-feature", "/waitlist", "/about", "/contact", "/privacy", "/terms",
    "/sitemap.xml", "/llms.txt"])
    assert.ok(hrefs.includes(href), href);
  assert.doesNotMatch(JSON.stringify(ACTUS_FOOTER), /notion|quickbooks|odoo|erpnext|murphy|burgundy/i);
  assert.equal(ACTUS_FOOTER.copyright, "© 2026 Actus ERP");
  assert.equal(ACTUS_FOOTER.newsletter, true);
  assert.deepEqual(ACTUS_FOOTER.socialLinks.map(l => l.label), ["GitHub", "LinkedIn", "YouTube", "X"]);
  assert.equal(ACTUS_FOOTER.socialLinks[0].href, "https://github.com/actuserp/actus-erp");
});

test("header menu groups carry important destinations only", () => {
  for (const link of ACTUS_HEADER_LINKS) {
    if (link.children) assert.ok(link.children.length <= 10, link.label);
  }
  const labels = ACTUS_HEADER_LINKS.map(l => l.label);
  assert.deepEqual(labels, ["Features", "Industries", "Pricing", "Open source", "Blog", "Request a Feature"]);
});

test("footer columns survive design parsing without truncation", () => {
  const design = designFromRoot({ design: { footerColumns: ACTUS_FOOTER.columns, footerLinks: ACTUS_FOOTER.links } });
  assert.equal(design.footerColumns.length, 6);
  assert.deepEqual(
    design.footerColumns.map(c => [c.title, c.links.map(l => l.href)]),
    ACTUS_FOOTER.columns.map(c => [c.title, c.links.map(l => l.href)]));
  assert.equal(design.footerLinks.length, ACTUS_FOOTER.links.length);
});
