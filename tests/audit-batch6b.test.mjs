// Batch 6b: Builder PR3/PR4 + audit F24-F36, F39-F41, F46, F48, F49.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const site = await import("../src/lib/website/actus-site.ts");
const conv = await import("../src/lib/website/site-conversion.ts");
const urls = await import("../src/lib/website/urls.ts");
const puck = await import("../src/lib/website/puck-data.ts");
const postTypes = await import("../src/lib/website/actus-post-types.ts");
const waitlist = await import("../src/lib/waitlist.ts");

const coreRows = () => [
  { id: "wb-actus-home", slug: "actus-home", title: "Actus ERP home", status: "Draft", site: "Actus ERP", entity: "Entity 9",
    body: JSON.stringify({ root: { props: { title: "Home", design: { headerText: "Actus ERP", footerText: "x", colorPrimary: "#096646" } } },
      content: [{ type: "Hero", props: { id: "hero-1", heading: "Open-source ERP for small and mid-size businesses.", responsive: { mobile: { hideImage: true } } } }], zones: {} }) },
  ...site.ACTUS_ALL_PAGES.map((p) => ({
    id: `wb-actus-${p.slug}`, slug: p.slug, title: p.title, status: "Draft",
    site: "Actus ERP", entity: "Entity 9",
    body: JSON.stringify(site.actusSitePageData(p)),
  })),
];

test("F24: nested editor ID encodes whole segment, decodes once, legacy slash works, 84 roundtrip", () => {
  const ids = ["wb-actus-home", ...site.ACTUS_SITE_PAGES.map((p) => `wb-actus-${p.slug}`)];
  assert.equal(ids.length, 85);
  for (const id of ids) {
    const seg = urls.encodeEditorSegment(id);
    assert.ok(!seg.includes("/"), seg);
    assert.equal(urls.decodeEditorSegment(seg), id);
  }
  assert.equal(urls.decodeEditorSegment("wb-actus-features/crm"), "wb-actus-features/crm");
  assert.equal(urls.decodeEditorSegment("wb-actus-features%252Fcrm"), "wb-actus-features%2Fcrm");
  const crm = read("src/app/erp/crm-app.js");
  assert.match(crm, /decodeURIComponent\(rawId\)/);
  assert.match(crm, /encodeURIComponent\(state\.websitePageId\)/);
});

test("PR3/PR4: six single+archive pairs bound, special pages, conversion preview/second zero/rollback", () => {
  assert.equal(postTypes.ACTUS_POST_TYPES.length, 6);
  for (const def of postTypes.ACTUS_POST_TYPES) {
    for (const kind of ["single", "archive"]) {
      const body = JSON.parse(postTypes.templateBody(def, kind));
      assert.ok(body.content.length >= 3, `${def.id}-${kind}`);
      const keys = body.content.map((b) => b.props.sectionKey);
      assert.equal(new Set(keys).size, keys.length);
    }
  }
  const rows = coreRows();
  const plan = conv.planConversion(rows, "wb-site-actus");
  assert.equal(plan.changes.length, rows.length);
  const applied = conv.applyConversion(rows, plan);
  for (const row of applied) {
    const data = JSON.parse(row.body);
    const binding = puck.templateBindingOf(data);
    assert.equal(binding.mode, "bound", row.slug);
    assert.equal(binding.templateId, conv.templateIdFor(row.slug), row.slug);
    assert.equal(row.site, "wb-site-actus");
    assert.equal(row.status, "Draft", "unpublished preserved");
    // copy + IDs preserved
    const before = JSON.parse(rows.find((r) => r.id === row.id).body);
    assert.deepEqual(data.content.map((b) => b.props.id), before.content.map((b) => b.props.id), row.slug);
    assert.deepEqual(data.content.map((b) => b.props.heading), before.content.map((b) => b.props.heading), row.slug);
  }
  for (const slug of ["actus-home", "pricing", "contact", "request-a-feature", "waitlist", "404"]) {
    const row = applied.find((r) => r.slug === slug);
    assert.ok(row, slug);
    assert.equal(JSON.parse(row.body).root.props.specialPage, slug === "actus-home" ? "home" : slug);
  }
  assert.equal(conv.planConversion(applied, "wb-site-actus").changes.length, 0, "second run zero");
  const rolled = conv.rollbackConversion(applied, plan);
  assert.deepEqual(rolled.map((r) => r.body), rows.map((r) => r.body));
  assert.deepEqual(rolled.map((r) => r.site), rows.map((r) => r.site));
});

test("F27: stable section keys, no duplicates, device overrides, template/page separate", () => {
  const data = { root: { props: {} }, zones: {}, content: [
    { type: "Hero", props: { id: "a", heading: "H", responsive: { tablet: { fontSize: 20 } } } },
    { type: "Text", props: { id: "b", heading: "T1" } },
    { type: "Text", props: { id: "c", heading: "T2", sectionKey: "body" } },
    { type: "Faq", props: { id: "d", heading: "Q" } },
  ] };
  const converted = conv.convertPageData(data, "features/crm");
  const keys = converted.content.map((b) => b.props.sectionKey);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(converted.content[0].props.responsive.tablet.fontSize, 20);
  const template = JSON.parse(postTypes.templateBody(postTypes.ACTUS_POST_TYPES[1], "single"));
  const merged = puck.applyTemplateBinding(converted, template);
  // W2: template order/structure propagates, page copy is authoritative,
  // scaffold placeholder sections stay out until written into.
  for (const heading of ["H", "T1", "T2", "Q"]) {
    assert.ok(merged.content.some((b) => b.props.heading === heading), heading);
  }
  for (const id of ["a", "b", "c", "d"]) {
    assert.ok(merged.content.some((b) => b.props.id === id), id);
  }
});

test("PR3 dynamic projection: public published only, editor drafts, site/business scoped", () => {
  const pages = [
    { id: "1", title: "CRM", slug: "features/crm", status: "Published", site: "wb-site-actus", entity: "E1" },
    { id: "2", title: "Secret", slug: "features/secret", status: "Draft", site: "wb-site-actus", entity: "E1" },
    { id: "3", title: "Other biz", slug: "features/other", status: "Published", site: "wb-site-actus", entity: "E2" },
    { id: "4", title: "Other site", slug: "features/else", status: "Published", site: "wb-other", entity: "E1" },
    { id: "5", title: "Archive", slug: "features", status: "Published", site: "wb-site-actus", entity: "E1" },
  ];
  const siteRef = { id: "wb-site-actus", name: "Actus ERP", entity: "E1" };
  const pub = conv.projectDirectory(pages, { site: siteRef, audience: "public", prefix: "features", excludeSlug: "features" });
  assert.deepEqual(pub.map((i) => i.href), ["/site/features/crm"]);
  const ed = conv.projectDirectory(pages, { site: siteRef, audience: "editor", prefix: "features", excludeSlug: "features" });
  assert.deepEqual(ed.map((i) => i.title), ["CRM", "Secret"]);
  const server = read("src/lib/website/builder-server.ts");
  assert.match(server, /projectDirectory/);
  assert.match(read("src/components/website/block-components.tsx"), /projected \?\? own/);
});

test("F25: site-aware URLs nav/canonical/schema/sitemap/llms, draft-only zero, no campaign", () => {
  const s = { id: "wb-site-actus", name: "Actus ERP", domain: "" };
  assert.equal(urls.siteUrlFor(s, "features/crm"), "/site/features/crm");
  assert.equal(urls.siteUrlFor(s, "actus-home"), "/site");
  assert.equal(urls.siteUrlFor(s, "features/crm", "staging"), "/website-preview/wb-site-actus/features/crm");
  assert.equal(urls.siteUrlFor(s, "pricing", "canonical", "https://example.com"), "https://example.com/site/pricing");
  assert.equal(urls.resolveSiteHref("/features", { publicBase: "/site" }), "/site/features");
  assert.equal(urls.resolveSiteHref("/site/features", { stagingBase: "/website-preview/wb-site-actus" }), "/website-preview/wb-site-actus/features");
  const draftOnly = site.actusLlmsTxt("https://example.com", []);
  assert.ok(!draftOnly.includes("/site/features"), "draft-only llms lists zero pages");
  assert.ok(!/utm_|campaign=/.test(draftOnly));
  const published = site.actusLlmsTxt("https://example.com", ["features"]);
  assert.match(published, /https:\/\/example\.com\/site\/features/);
  assert.match(read("src/lib/website/seo.ts"), /bare\.startsWith\("\/docs\/"\)/);
});

test("F26: blog/contact builder page first, Article canonical", () => {
  assert.match(read("src/app/site/contact/page.tsx"), /findPublishedPage\("contact"/);
  const blog = read("src/app/site/blog/[slug]/page.tsx");
  assert.match(blog, /findPublishedPage\(`blog\/\$\{slug\}`/);
  assert.ok(blog.indexOf("builderPage") < blog.indexOf("const post = await findPostBySlug"));
  assert.equal(postTypes.ACTUS_POST_TYPES.find((d) => d.id === "wc-pt-blog").schema, "Article");
});

test("F28: SEO upsert entity/site/target 84 unique, preserve noindex, second empty, fill gaps only", () => {
  const desired = [
    { target: "wb-actus-home", slug: "actus-home", keyword: "open source erp", title: "Home", answer: "A".repeat(80), cornerstone: true },
    ...site.ACTUS_SITE_PAGES.map((p) => ({ target: `wb-actus-${p.slug}`, slug: p.slug, keyword: p.keyword, title: p.title, answer: p.answer, cornerstone: p.cornerstone })),
  ];
  assert.equal(desired.length, 85);
  const existing = [{
    id: "seo-crm", target: "wb-actus-features/crm", entity: "E1", keyphrase: "owner keyword",
    seoTitle: "Owner title", metaDescription: "", canonicalUrl: "https://example.com/custom",
    robots: "noindex, follow", cornerstone: "No", breadcrumbs: "Yes",
  }, {
    id: "seo-other", target: "wb-actus-pricing", entity: "E2", keyphrase: "x", seoTitle: "x",
    metaDescription: "x", canonicalUrl: "/pricing", robots: "index, follow", cornerstone: "No", breadcrumbs: "Yes",
  }];
  const plan = conv.planSeoUpserts(desired, existing, "E1", { id: "wb-site-actus", name: "Actus ERP" });
  assert.equal(plan.inserts.length, 84);
  assert.equal(plan.updates.length, 1);
  assert.deepEqual(Object.keys(plan.updates[0].fields), ["metaDescription"], "only the gap fills; noindex and canonical preserved");
  const after = [...existing.filter((r) => r.entity === "E1").map((r) => ({ ...r, ...plan.updates.find((u) => u.id === r.id)?.fields })), ...plan.inserts];
  assert.equal(new Set(after.map((r) => `${r.entity}|${r.target}`)).size, 85);
  const second = conv.planSeoUpserts(desired, after, "E1", { id: "wb-site-actus", name: "Actus ERP" });
  assert.equal(second.inserts.length + second.updates.length, 0);
});

test("F29: waitlist attribution normalize, dedupe shape, admin separate", () => {
  const attr = waitlist.normalizeAttribution({ source: "website-waitlist", page: "/site/waitlist", utmCampaign: "jan", referrer: "https://example.com" });
  assert.equal(attr.utmCampaign, "jan");
  assert.match(read("src/lib/waitlist.ts"), /ON CONFLICT \(email\) DO NOTHING/);
  assert.match(read("src/app/api/waitlist/route.ts"), /Only an admin can see the waitlist/);
  assert.ok(fs.existsSync(path.join(root, "supabase/migrations/0030_audit_batch6b_waitlist.sql")));
});

test("F30/F32/F33/F34: stable site ID, saved design respected, preview bound+revocable, legal drafts", () => {
  const repair = read("src/lib/data-repair.ts");
  assert.match(repair, /site-design:\$\{siteId\}/);
  assert.match(repair, /saved designs are respected/);
  assert.match(read("src/lib/website/content.ts"), /revokePreviewTokens/);
  assert.match(read("src/lib/website/content.ts"), /binding\.siteId && row\.site_id !== binding\.siteId/);
  assert.match(read("src/app/api/website/preview/route.ts"), /export async function DELETE/);
  assert.deepEqual(site.ACTUS_LEGAL_PAGES.map((p) => p.slug), ["privacy", "terms", "cookies", "accessibility", "security", "404"]);
  const footer = read("src/lib/website/actus-footer.ts");
  for (const slug of ["privacy", "terms", "cookies", "accessibility", "security"]) assert.ok(footer.includes(`/${slug}`), slug);
  assert.match(read("src/components/website/block-components.tsx"), /stagingHref\(i\.href/);
});

test("F35/F36/F49: related links real, MCP copy, industry count derived 35", () => {
  let related = 0;
  for (const p of site.ACTUS_SITE_PAGES) {
    const data = site.actusSitePageData(p);
    const keep = data.content.find((b) => b.type === "Features" && b.props.heading === "Keep reading");
    for (const item of keep.props.items) {
      related += 1;
      assert.match(item.href, /^\/site\//, p.slug);
      assert.ok(site.ACTUS_SITE_PAGES.some((x) => `/site/${x.slug}` === item.href), item.href);
      assert.ok(item.text.length > 20, item.href);
    }
  }
  assert.equal(related, 252);
  const mcp = site.ACTUS_SITE_PAGES.find((p) => p.slug === "chatgpt-claude-plugin");
  assert.match(JSON.stringify(mcp), /22 tools/);
  assert.match(JSON.stringify(mcp), /optional write tools that stay off/);
  const channels = site.ACTUS_SITE_PAGES.find((p) => p.slug === "features/channels");
  assert.match(channels.keyword, /internal team/);
  assert.equal((read("src/app/api/mcp/route.ts").match(/registerTool\(/g) ?? []).length, 22);
  assert.equal(site.ACTUS_INDUSTRY_COUNT, 35);
  const industries = site.actusSitePageData(site.ACTUS_SITE_PAGES.find((p) => p.slug === "industries"));
  assert.match(JSON.stringify(industries), /35 industries/);
  assert.doesNotMatch(JSON.stringify(industries), /34 industr/);
});

test("F39/F40/F41/F46/F48: contrast, focus 44px, editor widths, one main, calendar selector scoped", () => {
  assert.ok(conv.contrastRatio("#ffffff", "#096646") >= 4.5);
  assert.ok(conv.contrastRatio("#e6f2ec", "#123528") >= 4.5);
  assert.ok(conv.contrastRatio("#1c2420", "#ffffff") >= 7);
  const css = read("src/components/website/website-editor.css");
  for (const bp of ["768px", "390px", "320px"]) assert.ok(css.includes(`@media (max-width: ${bp})`), bp);
  assert.match(css, /focus-visible/);
  assert.match(css, /min-height: 44px/);
  assert.match(read("src/components/website/block-components.tsx"), /chrome \? \(\s*<main>/);
  assert.equal((read("src/app/site/layout.tsx").match(/<main/g) ?? []).length, 2, "layout main + not-found main, never both");
  const crm = read("src/app/erp/crm-app.js");
  assert.match(crm, /data-cal-scope/);
  assert.match(crm, /calEnterScope/);
  assert.match(crm, /type="month" id="calMonth"/);
});

test("constraints: competitor names never in site copy, drafts unpublished", () => {
  const competitor = /\b(notion|quickbooks|odoo|erpnext|slack|hubspot|salesforce|monday|asana|clickup|xero|netsuite|zoho|airtable|trello)\b/i;
  for (const p of site.ACTUS_ALL_PAGES) {
    assert.doesNotMatch(JSON.stringify(site.actusSitePageData(p)), competitor, p.slug);
  }
  assert.match(read("src/lib/website/builder-server.ts"), /col === "Status" \? "Draft"/);
});
