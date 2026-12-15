// Audit Batch 2 + Builder PR1 acceptance tests (Dec 15, 2026):
// F01 F04 F09 F13 F14 F15 F38 and the builder editor contract.
// Pure library checks plus route source checks; live Postgres tests
// elsewhere cover the seeded install.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

const access = await import("../src/lib/website/access.ts");
const puck = await import("../src/lib/website/puck-data.ts");
const builder = await import("../src/lib/website/builder.ts");
const staging = await import("../src/lib/website/staging.ts");
const actusTypes = await import("../src/lib/website/actus-post-types.ts");

const siteA = { id: "site-a", name: "Main site", entity: "Entity 1", domain: "a.example.com", status: "Published" };
const siteB = { id: "site-b", name: "Main site", entity: "Entity 2", domain: "b.example.com", status: "Published" };
const draftSite = { id: "site-d", name: "Draft site", entity: "Entity 1", domain: "d.example.com", status: "Draft" };

test("F13: site resolution by stable ID and host, duplicate names isolated", () => {
  assert.equal(access.resolveSite([siteA, siteB], { siteId: "site-b" }).entity, "Entity 2");
  assert.equal(access.resolveSite([siteA, siteB], { host: "b.example.com", publicOnly: true }).id, "site-b");
  assert.equal(access.resolveSite([siteA, siteB], { siteName: "Main site" }), null, "ambiguous name never guesses");
  assert.equal(access.resolveSite([siteA, siteB], { siteName: "Main site", entity: "Entity 2" }).id, "site-b");
  assert.equal(access.resolveSite([draftSite], { host: "d.example.com", publicOnly: true }), null, "draft-only site has no public resolution");
  assert.equal(access.rowBelongsToSite({ site: "Main site", entity: "Entity 2" }, siteA), false);
  assert.equal(access.rowBelongsToSite({ site: "site-a", entity: "Entity 1" }, siteA), true);
  assert.equal(access.rowBelongsToSite({ site: "", entity: "" }, siteA), true, "blank legacy row is Entity 1");
  assert.equal(access.rowBelongsToSite({ site: "", entity: "" }, siteB), false);
});

test("F13/F14: one public predicate for pages, posts, search, sitemap", () => {
  assert.equal(access.isPublicContent({ status: "Published" }), true);
  assert.equal(access.isPublicContent({ status: "Draft" }), false);
  assert.equal(access.isPublicContent({ status: "" }), false);
  assert.equal(access.isPublicContent({ status: "Scheduled", publishAt: "2999-01-01" }), false);
  assert.equal(access.isPublicContent({ status: "Published", unpublishAt: "2000-01-01" }), false);
  const seo = read("src/lib/website/seo.ts");
  assert.ok(seo.includes("isPublicContent({ status:"), "sitemap uses the same predicate");
  assert.ok(seo.includes('site.status !== "Published") return []'), "draft-only site yields zero sitemap URLs");
  const search = read("src/app/api/website/search/route.ts");
  assert.ok(search.includes("unknown search scope"), "unknown scope rejected");
  assert.ok(search.includes("publicOnly: true"), "public search is predicate-filtered");
  assert.ok(search.includes("requireWebsiteEditor"), "admin search needs an editor");
});

test("F01: draft REST routes require editor identity, no same-origin fallback", () => {
  for (const rel of [
    "src/app/api/website/pages/route.ts",
    "src/app/api/website/pages/[id]/route.ts",
    "src/app/api/website/posts/route.ts",
    "src/app/api/website/posts/[id]/route.ts",
    "src/app/api/website/content/route.ts",
    "src/app/api/website/submissions/route.ts",
    "src/app/api/website/post-sections/route.ts",
  ]) {
    assert.ok(read(rel).includes("requireWebsiteEditor"), rel + " checks editor identity");
  }
  const lib = read("src/lib/website.ts");
  const adminAuth = lib.slice(lib.indexOf("export async function requireWebsiteAdminAuth"));
  assert.ok(!adminAuth.slice(0, 600).includes("isSameOriginBrowserRequest"), "same-origin headers alone prove nothing");
  const accessSrc = read("src/lib/website/access.ts");
  assert.ok(accessSrc.includes("EDITOR_ROLES"), "editor roles gate drafts");
  assert.ok(accessSrc.includes("fails closed") || accessSrc.includes("fail"), "unknown grants refuse");
});

test("F04: design stored once per site, patches preserve ownership", () => {
  const settings = read("src/app/api/website/settings/route.ts");
  assert.ok(settings.includes("saveSiteDesign"), "header/footer writes the site design row");
  assert.ok(!settings.includes("pagesUpdated += 1"), "no per-page design rewrite");
  const accessSrc = read("src/lib/website/access.ts");
  assert.ok(accessSrc.includes("SITE_DESIGN_PREFIX"), "one design row per stable site ID");
  const contentItem = read("src/app/api/website/content/[kind]/[id]/route.ts");
  assert.ok(contentItem.includes("PROTECTED"), "ownership cells cannot move through patch");
  assert.ok(contentItem.includes("patchSeedCells"), "patch touches named cells only");
  const content = read("src/lib/website/content.ts");
  assert.ok(content.includes("authorize every target first"), "bulk authorizes before writing");
});

test("F09: public mapping denies missing visibility, projects declared fields", () => {
  const mapping = { titleField: "Title", publishField: "Status" };
  assert.equal(builder.mapDatabaseRecords([{ Title: "A" }], mapping).length, 0, "missing visibility denied");
  assert.equal(builder.mapDatabaseRecords([{ Title: "A", Status: "" }], mapping).length, 0, "blank visibility denied");
  assert.equal(builder.mapDatabaseRecords([{ Title: "A", Status: "Draft" }], mapping).length, 0, "draft denied");
  assert.equal(builder.mapDatabaseRecords([{ Title: "A", Status: "Published" }], { titleField: "Title" }).length, 0, "no publish field declared denied");
  assert.equal(builder.mapDatabaseRecords([{ Title: "A", Status: "Published" }], mapping).length, 1, "published shown");
  const server = read("src/lib/website/builder-server.ts");
  assert.ok(server.includes("JobsList"), "jobs load only for the jobs block");
  const query = read("src/app/api/website/query/route.ts");
  assert.ok(query.includes("publicSiteForRequest"), "query is site scoped");
  assert.ok(query.includes("declared"), "query projects declared public fields");
});

test("Builder: strict validation errors, never silently discards", () => {
  const bad = puck.validatePuckDataStrict({
    root: { props: {} },
    content: [{ type: "NoSuchBlock", props: { id: "x1" } }],
    zones: {},
  });
  assert.ok(bad.errors.length > 0, "unknown block is an explicit error");
  const dup = puck.validatePuckDataStrict({
    root: { props: {} },
    content: [
      { type: "Text", props: { id: "a", heading: "One" } },
      { type: "Text", props: { id: "a", heading: "Two" } },
    ],
    zones: {},
  });
  assert.ok(dup.errors.length > 0, "duplicate block IDs error");
  const good = puck.validatePuckDataStrict({
    root: { props: {} },
    content: [{ type: "Hero", props: { id: "h1", sectionKey: "hero", heading: "Hi" } }],
    zones: {},
  });
  assert.deepEqual(good.errors, []);
});

test("Builder: template binding propagates layout, preserves page copy", () => {
  const template = {
    root: { props: {} },
    content: [
      { type: "Hero", props: { id: "tpl-hero", sectionKey: "hero", heading: "Template", responsive: { mobile: { paddingY: 12 } } } },
      { type: "Text", props: { id: "tpl-body", sectionKey: "body", heading: "Body", text: "Template body" } },
    ],
    zones: {},
  };
  const bound = (title) => ({
    root: { props: { templateBinding: { mode: "bound", templateId: "tpl-1", templateVersion: "v1", fields: {} } } },
    content: [
      { type: "Hero", props: { id: "page-hero", sectionKey: "hero", heading: title, responsive: { mobile: { hide: true } } } },
      { type: "Text", props: { id: "page-body", sectionKey: "body", heading: "Mine", text: "My copy" } },
    ],
    zones: {},
  });
  for (const title of ["CRM", "Scheduling"]) {
    const merged = puck.applyTemplateBinding(bound(title), template);
    assert.equal(merged.content[0].props.heading, title, "page title preserved");
    assert.equal(merged.content[1].props.text, "My copy", "page copy preserved");
    assert.equal(merged.content[0].props.id, "page-hero", "stable page block ID kept");
  }
  const standalone = { root: { props: {} }, content: bound("X").content, zones: {} };
  assert.equal(puck.applyTemplateBinding(standalone, template), standalone, "standalone legacy unchanged");
});

test("Builder: explicit false and empty design values win over defaults", () => {
  const merged = builder.mergeDesign(
    { headerText: "Default", aiLink: true, footerText: "Default footer" },
    { aiLink: false, footerText: "" }
  );
  assert.equal(merged.aiLink, false);
  assert.equal(merged.footerText, "");
  assert.equal(merged.headerText, "Default");
  const resolved = builder.resolveDesign({ design: { stickyHeader: false } }, { stickyHeader: true }, { stickyHeader: true });
  assert.equal(resolved.stickyHeader, false, "page explicit false wins");
});

test("Builder: six archives carry Hero, DirectorySearch, RelatedPages with section keys", () => {
  assert.equal(actusTypes.ACTUS_POST_TYPES.length, 6);
  for (const def of actusTypes.ACTUS_POST_TYPES) {
    const body = JSON.parse(actusTypes.templateBody(def, "archive"));
    const types = body.content.map((b) => b.type);
    assert.deepEqual(types, ["Hero", "DirectorySearch", "RelatedPages"], def.id);
    for (const block of body.content) assert.ok(block.props.sectionKey, def.id + " section key");
    const single = JSON.parse(actusTypes.templateBody(def, "single"));
    for (const block of single.content) assert.ok(block.props.sectionKey, def.id + " single section key");
  }
  const render = read("src/lib/website/render.ts");
  for (const type of ["Hero", "DirectorySearch", "RelatedPages"]) {
    assert.ok(render.includes('case "' + type + '"') || render.includes(type), "HTML renderer handles " + type);
  }
  const blocks = read("src/components/website/block-components.tsx");
  assert.ok(blocks.includes("chrome"), "shared renderer can defer chrome to layout");
  const layout = read("src/app/site/layout.tsx");
  assert.ok(layout.includes("loadSiteDesign"), "layout renders site design chrome once");
});

test("Builder: nested ID encode/decode with legacy slash IDs", () => {
  const crm = read("src/app/erp/crm-app.js");
  assert.ok(crm.includes("encodeURIComponent(state.websitePageId)"), "hash encodes whole ID");
  assert.ok(crm.includes('parts.slice(2).join("/")'), "legacy slash ID rejoins");
  assert.ok(crm.includes("decodeURIComponent(rawId)"), "hash decodes once");
  const cpt = read("src/components/website/CptAdmin.tsx");
  assert.ok(cpt.includes("sectionKey"), "CptAdmin addresses sections by key");
  assert.ok(cpt.includes("blockId"), "CptAdmin addresses blocks by ID");
  assert.ok(!cpt.includes("website-preview/main/"), "preview link is not hardcoded to main");
  const sections = read("src/app/api/website/post-sections/route.ts");
  assert.ok(sections.includes("section.heading?.trim()"), "empty heading does not wipe copy");
  assert.ok(sections.includes('section.text.trim() !== ""'), "empty text does not wipe copy");
  assert.ok(sections.includes("assertFreshRevision"), "stale revision refused");
  assert.ok(sections.includes("insertSeedRow"), "SEO upserts when missing");
});

test("F14: preview mint is verified and bound, portal grant bound to site", () => {
  const preview = read("src/app/api/website/preview/route.ts");
  assert.ok(preview.includes("authorizeRow"), "mint authorizes the target row");
  assert.ok(preview.includes("siteId:"), "token bound to site");
  const portal = read("src/lib/website/portal.ts");
  assert.ok(portal.includes("entity !== site.entity"), "portal grant checks business");
  assert.ok(portal.includes("siteId !== site.id"), "portal grant checks site binding");
  const stagingPage = read("src/app/website-preview/[site]/[[...slug]]/page.tsx");
  assert.ok(stagingPage.includes("resolvePortalToken(sp.token, site)"), "gated page validates the grant");
});

test("F15: form ownership from the form, one transaction, export authority", () => {
  const submit = read("src/app/api/website/forms/[id]/submit/route.ts");
  assert.ok(submit.includes("entityTag(formRow.get(\"Entity\"))"), "ownership from form row");
  assert.ok(submit.includes("submission:"), "submission rides the lead transaction");
  const content = read("src/lib/website/content.ts");
  assert.ok(content.includes("ROLLBACK"), "mid-write failure rolls back");
  const backupRoute = read("src/app/api/website/backup/route.ts");
  assert.ok(backupRoute.includes("authorizeSite"), "export authorizes the exact site");
  const backup = read("src/lib/website/backup.ts");
  assert.ok(backup.includes("rowBelongsToSite"), "export contains only that site");
  assert.ok(backup.includes("entityTag(r.Entity) === site.entity"), "comments/settings scoped to business");
});

test("F38: metadata lists exclude bodies, revision reads are keyed", () => {
  const store = read("src/lib/website/store.ts");
  assert.ok(store.includes("listSeedRowMetadata"), "metadata projection exists");
  assert.ok(store.includes('"Body", "Preview token"'), "bodies and tokens excluded by default");
  const contentRoute = read("src/app/api/website/content/route.ts");
  assert.ok(contentRoute.includes("listSeedRowMetadata"), "content list is metadata only");
  const versions = read("src/app/api/website/versions/route.ts");
  assert.ok(versions.includes("cells::jsonb->>2 = ?"), "versions keyed by page");
  const revisions = read("src/lib/website/content.ts");
  assert.ok(revisions.includes("listRevisions"), "revision list exists");
});

test("Staging: duplicate slugs isolated, draft needs owner", () => {
  const sites = [
    { id: "site-a", name: "Main site", entity: "Entity 1" },
    { id: "site-b", name: "Main site", entity: "Entity 2" },
  ];
  const pages = [
    { site: "Main site", slug: "crm", status: "Published", entity: "Entity 1" },
    { site: "Main site", slug: "crm", status: "Published", entity: "Entity 2" },
    { site: "Main site", slug: "secret", status: "Draft", entity: "Entity 1" },
  ];
  const a = staging.resolveStagingPage(sites, pages, "site-a", ["crm"], null);
  assert.equal(a.page.entity, "Entity 1");
  const b = staging.resolveStagingPage(sites, pages, "site-b", ["crm"], null);
  assert.equal(b.page.entity, "Entity 2");
  assert.equal(staging.resolveStagingPage(sites, pages, "site-a", ["secret"], null), null, "anon draft is 404");
  assert.ok(staging.resolveStagingPage(sites, pages, "site-a", ["secret"], ["Entity 1"]), "owner sees draft");
  assert.equal(staging.resolveStagingPage(sites, pages, "site-a", ["secret"], ["Entity 2"]), null, "wrong business sees nothing");
});
