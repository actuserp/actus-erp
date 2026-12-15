import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);
const site = await import("../src/lib/website/actus-site.ts");
const puck = await import("../src/lib/website/puck-data.ts");
test("Actus site map covers required pages, unique slugs, SEO complete", () => {
  const slugs = site.ACTUS_SITE_PAGES.map(p => p.slug);
  assert.equal(new Set(slugs).size, slugs.length);
  for (const s of ["features","features-constraints","features-process-tree","features-workflows","features-ai","features-templates","features-website-builder","features-accounting","features-crm","features-projects","features-channels","pricing","open-source","hosted","switching-operations-to-actus","switching-accounting-to-actus","erp-for-service-businesses","open-source-erp-for-agencies","industries-service-businesses","industries-agencies","industries-contractors","faq","waitlist","about","contact","docs-getting-started","glossary"])
    assert.ok(slugs.includes(s), s);
  for (const p of site.ACTUS_SITE_PAGES) {
    assert.ok(p.keyword && p.intent && p.answer.length > 60 && p.faq[0] && p.links.length >= 2, p.slug);
    const data = puck.validatePuckData(JSON.parse(JSON.stringify(site.actusSitePageData(p))));
    assert.ok(data && data.content.length >= 5, p.slug);
  }
});
test("llms.txt lists pages and settled pricing", () => {
  const txt = site.actusLlmsTxt("https://example.com");
  assert.match(txt, /Actus ERP/); assert.match(txt, /\$500\/month/); assert.match(txt, /\/features-constraints/);
});

test("competitor copy rule: no competitor names anywhere in drafts or llms.txt", () => {
  const competitor = /\b(notion|quickbooks|odoo|erpnext|slack|hubspot|salesforce|monday|asana|clickup|xero|netsuite|zoho|airtable|trello)\b/i;
  for (const p of site.ACTUS_SITE_PAGES) {
    assert.doesNotMatch(JSON.stringify(p), competitor, p.slug);
    assert.doesNotMatch(JSON.stringify(site.actusSitePageData(p)), competitor, p.slug);
    assert.doesNotMatch(p.slug, /compare-/, p.slug);
  }
  assert.doesNotMatch(site.actusLlmsTxt("https://example.com"), competitor);
});
