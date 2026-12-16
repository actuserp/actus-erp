// Review Dec 16, 2026 website findings W1-W6.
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
const conv = await import("../src/lib/website/site-conversion.ts");
const puck = await import("../src/lib/website/puck-data.ts");
const site = await import("../src/lib/website/actus-site.ts");
const postTypes = await import("../src/lib/website/actus-post-types.ts");
const staging = await import("../src/lib/website/staging.ts");
const builder = await import("../src/lib/website/builder.ts");
const { planSweepRepair } = await import("../src/lib/data-repair.ts");

const body = (heading) => JSON.stringify({
  root: { props: { title: heading } },
  content: [{ type: "Hero", props: { id: "hero-1", sectionKey: "hero", heading } }],
  zones: {},
});

test("W1: two sites colliding slugs, repair conversion quarantines the other site", () => {
  const rows = [
    { id: "wb-page-about", slug: "about", title: "About", status: "Published", site: "Main site", entity: "Entity 1", body: body("Main about"), template: "" },
    { id: "wb-page-contact", slug: "contact", title: "Contact", status: "Draft", site: "Main site", entity: "Entity 1", body: body("Main contact"), template: "" },
    { id: "wb-actus-about", slug: "about", title: "About Actus", status: "Draft", site: "Actus ERP", entity: "Entity 1", body: body("Actus about"), template: "" },
    { id: "wb-actus-contact", slug: "contact", title: "Contact", status: "Draft", site: "wb-site-actus", entity: "Entity 1", body: body("Actus contact"), template: "" },
    { id: "legacy-1", slug: "pricing", title: "Pricing", status: "Published", site: "", entity: "Entity 1", body: body("Legacy pricing"), template: "" },
  ];
  const plan = conv.planConversion(rows, "wb-site-actus");
  assert.deepEqual(plan.changes.map((c) => c.id).sort(), ["wb-actus-about", "wb-actus-contact"]);
  assert.deepEqual(plan.quarantined.map((q) => q.id).sort(), ["legacy-1", "wb-page-about", "wb-page-contact"]);
  const lines = conv.describeConversionPlan(plan);
  assert.ok(lines.some((l) => l.includes("Quarantine \"about\"") && l.includes("Published") && l.includes("Main site")), lines.join("\n"));
  assert.ok(lines.some((l) => l.includes("Convert \"about\"") && l.includes("status Draft unchanged")), lines.join("\n"));
  const applied = conv.applyConversion(rows, plan);
  for (const id of ["wb-page-about", "wb-page-contact", "legacy-1"]) {
    assert.deepEqual(applied.find((r) => r.id === id), rows.find((r) => r.id === id), `${id} untouched`);
  }
  assert.equal(applied.find((r) => r.id === "wb-actus-about").status, "Draft", "unpublished preserved");
  assert.equal(conv.planConversion(applied, "wb-site-actus").changes.length, 0, "second run zero");
});

const PAGE_COLS = [["Page"], ["Slug"], ["Status"], ["Body"], ["Preview token"], ["Template"], ["Updated"], ["Site"], ["Publish at"], ["Unpublish at"], ["Author"], ["Category"], ["Type"], ["Entity", "chip"]];
const SITE_COLS = [["Site"], ["Entity"], ["Domain"], ["Status"], ["Staging URL"]];
const ENTITY_COLS = [["Entity"], ["Legal name"], ["Tax ID"], ["Base currency"], ["Fiscal year-end"], ["Invoice prefix"], ["Bank accounts"], ["Status", "chip"]];
const SETTING_COLS = [["Setting"], ["Value"], ["Notes"], ["Entity"]];

function twoSiteTables() {
  const pageRow = (id, title, slug, status, siteCell) =>
    [id, title, slug, status, body(title), "", "", "", siteCell, "", "", "", "", "Page", "Entity 1"];
  return new Map([
    ["users:entities", { cols: ENTITY_COLS, rows: new Map([
      ["ent-1", ["ent-1", "Entity 1", "Actus ERP", "", "USD", "December 31", "ACT-", "", "Active"]],
    ]) }],
    ["website:sites", { cols: SITE_COLS, rows: new Map([
      ["wg1", ["wg1", "Main site", "Entity 1", "", "Published", ""]],
      ["wb-site-actus", ["wb-site-actus", "Actus ERP", "Entity 1", "", "Draft", ""]],
    ]) }],
    ["website:pages", { cols: PAGE_COLS, rows: new Map([
      ["wb-page-about", pageRow("wb-page-about", "About", "about", "Published", "Main site")],
      ["wb-page-contact", pageRow("wb-page-contact", "Contact", "contact", "Draft", "Main site")],
    ]) }],
    ["website:seo-settings", { cols: SETTING_COLS, rows: new Map() }],
  ]);
}
function applyPlan(tables, plan) {
  for (const c of plan.colUpdates) if (tables.has(c.dbKey)) tables.get(c.dbKey).cols = c.cols;
  for (const u of plan.updates) tables.get(u.dbKey)?.rows.set(u.id, u.cells);
  for (const i of plan.inserts) tables.get(i.dbKey)?.rows.set(i.id, i.cells);
  for (const d of plan.deletes) tables.get(d.dbKey)?.rows.delete(d.id);
}

test("W1/W4: Doctor repair on two-site demo leaves Main About/Contact intact, creates Actus drafts, saves changeset, second run zero", () => {
  const tables = twoSiteTables();
  const mainBefore = new Map([...tables.get("website:pages").rows].map(([id, r]) => [id, [...r]]));
  const plan = planSweepRepair(tables, new Map());
  assert.ok(plan.websiteWarnings.some((w) => w.includes("Quarantine \"about\"") && w.includes("Published")), plan.websiteWarnings.join("\n"));
  assert.ok(plan.websiteWarnings.some((w) => w.includes("Quarantine \"contact\"") && w.includes("Draft")), plan.websiteWarnings.join("\n"));
  applyPlan(tables, plan);
  for (const [id, before] of mainBefore) {
    assert.deepEqual(tables.get("website:pages").rows.get(id), before, `${id} byte-identical after repair`);
  }
  const cell = (id, label) => {
    const t = tables.get("website:pages");
    return String(t.rows.get(id)[t.cols.findIndex((c) => c[0] === label) + 1] || "");
  };
  for (const slug of ["about", "contact", "directory", "use-cases", "docs", "blog"]) {
    const id = `wb-actus-${slug}`;
    assert.ok(tables.get("website:pages").rows.has(id), `${id} created`);
    assert.equal(cell(id, "Status"), "Draft", `${id} unpublished`);
    assert.equal(cell(id, "Site"), "wb-site-actus", `${id} on stable Actus site`);
  }
  const changesets = [...tables.get("website:seo-settings").rows.keys()].filter((id) => id.startsWith("conversion-rollback:"));
  assert.equal(changesets.length, 1, "durable changeset persisted");
  const changeset = JSON.parse(tables.get("website:seo-settings").rows.get(changesets[0])[2]);
  assert.ok(changeset.created.length > 0 && changeset.version === 1);
  assert.ok(!changeset.entries.some((e) => e.before.id === "wb-page-about"), "Main About not in changeset");

  const plan2 = planSweepRepair(tables, new Map());
  const websiteWrites = [...plan2.updates, ...plan2.inserts, ...plan2.deletes]
    .filter((w) => w.dbKey.startsWith("website:"));
  assert.deepEqual(websiteWrites, [], `second run zero website changes: ${JSON.stringify(websiteWrites.map((w) => w.id))}`);
  for (const [id, before] of mainBefore) {
    assert.deepEqual(tables.get("website:pages").rows.get(id), before, `${id} still intact`);
  }
});

test("W2: saved CRM heading renders, template structure propagates, distinct copy kept", () => {
  const crmPage = site.ACTUS_SITE_PAGES.find((p) => p.slug === "features/crm");
  const acctPage = site.ACTUS_SITE_PAGES.find((p) => p.slug === "features/accounting");
  const crm = conv.convertPageData(site.actusSitePageData(crmPage), "features/crm");
  const acct = conv.convertPageData(site.actusSitePageData(acctPage), "features/accounting");
  // Editor save: change the block heading only; binding snapshot stays stale.
  const saved = JSON.parse(JSON.stringify(crm));
  saved.content.find((b) => b.type === "Hero").props.heading = "Fresh CRM heading";
  saved.content.find((b) => b.type === "Hero").props.paddingY = 27;
  const template = JSON.parse(postTypes.templateBody(postTypes.ACTUS_POST_TYPES[1], "single"));
  const heroTpl = template.content.find((b) => b.props.sectionKey === "hero");
  heroTpl.props.paddingY = 90;
  heroTpl.props.headingScale = "large";
  template.content.push({ type: "Text", props: { id: "new-section", sectionKey: "shared-note", heading: "Shared note", text: "From the template." } });
  const merged = puck.applyTemplateBinding(saved, template);
  const hero = merged.content.find((b) => b.props.sectionKey === "hero");
  assert.equal(hero.props.heading, "Fresh CRM heading", "saved copy authoritative over stale snapshot");
  assert.equal(hero.props.paddingY, 90, "template spacing propagates");
  assert.equal(hero.props.headingScale, "large", "template heading size propagates");
  assert.ok(merged.content.some((b) => b.props.sectionKey === "shared-note"), "new template section appears");
  assert.ok(merged.content.some((b) => b.type === "ProductTour"), "page-only tour preserved");
  const mergedAcct = puck.applyTemplateBinding(acct, template);
  assert.notEqual(mergedAcct.content.find((b) => b.props.sectionKey === "hero").props.heading, "Fresh CRM heading");
  assert.ok(mergedAcct.content.some((b) => b.props.sectionKey === "shared-note"), "shared structure on both pages");
  // Explicit local override wins over template layout.
  const pinned = JSON.parse(JSON.stringify(saved));
  pinned.content.find((b) => b.type === "Hero").props.localOverrides = ["paddingY"];
  assert.equal(puck.applyTemplateBinding(pinned, template).content.find((b) => b.props.sectionKey === "hero").props.paddingY, 27);
  // Save-time sync refreshes the snapshot from blocks.
  const synced = puck.syncTemplateBindingFields(saved);
  assert.equal(puck.templateBindingOf(synced).fields.hero.heading, "Fresh CRM heading");
  assert.match(read("src/components/website/WebsiteEditor.tsx"), /syncTemplateBindingFields/);
  assert.match(read("src/app/api/seed-rows/cell/route.ts"), /syncTemplateBindingFields/);
  assert.match(read("src/app/api/website/templates/route.ts"), /revertToVersionId/);
});

test("W3: six archives route, blog date sort, type-specific singles, empty states", () => {
  for (const [slug, postType] of [["directory", "pages"], ["features", "features"], ["industries", "industries"], ["blog", "blog"], ["use-cases", "use-cases"], ["docs", "docs"]]) {
    assert.deepEqual(conv.classifySlug(slug), { postType, kind: "archive", special: "" }, slug);
    assert.ok(site.ACTUS_ALL_PAGES.some((p) => p.slug === slug), `${slug} archive page exists`);
    const data = site.actusSitePageData(site.ACTUS_ALL_PAGES.find((p) => p.slug === slug));
    const dir = data.content.find((b) => b.type === "DirectorySearch");
    assert.ok(dir, `${slug} has directory block`);
    assert.ok(dir.props.emptyText, `${slug} intentional empty state`);
  }
  assert.equal(postTypes.ACTUS_POST_TYPES[0].archiveSlug, "/directory");
  const pages = [
    { id: "1", title: "Old post", slug: "blog/old", status: "Published", site: "wb-site-actus", entity: "E1", date: "2026-01-01", author: "A" },
    { id: "2", title: "New post", slug: "blog/new", status: "Published", site: "wb-site-actus", entity: "E1", date: "2026-12-01", author: "B" },
    { id: "3", title: "Draft post", slug: "blog/draft", status: "Draft", site: "wb-site-actus", entity: "E1", date: "2026-12-15" },
    { id: "4", title: "Other site post", slug: "blog/other", status: "Published", site: "Main site", entity: "E1", date: "2026-12-20" },
    { id: "5", title: "Blank site post", slug: "blog/blank", status: "Published", site: "", entity: "E1", date: "2026-12-21" },
  ];
  const siteRef = { id: "wb-site-actus", name: "Actus ERP", entity: "E1" };
  const pub = conv.projectDirectory(pages, { site: siteRef, audience: "public", prefix: "blog", excludeSlug: "blog" });
  assert.deepEqual(pub.map((i) => i.title), ["New post", "Old post"], "blog newest first, public only, site scoped");
  assert.equal(pub[0].author, "B");
  const ed = conv.projectDirectory(pages, { site: siteRef, audience: "editor", prefix: "blog", excludeSlug: "blog" });
  assert.equal(ed[0].title, "Draft post", "owner sees draft in archive");
  const directory = conv.projectDirectory([
    { id: "a", title: "About", slug: "about", status: "Published", site: "wb-site-actus", entity: "E1" },
    { id: "b", title: "CRM", slug: "features/crm", status: "Published", site: "wb-site-actus", entity: "E1" },
    { id: "c", title: "Blog", slug: "blog", status: "Published", site: "wb-site-actus", entity: "E1" },
  ], { site: siteRef, audience: "public", topLevelOnly: true, excludeSlug: "directory" });
  assert.deepEqual(directory.map((i) => i.title), ["About"], "directory lists top-level pages only");
  // Type singles carry their sections.
  const useCase = site.actusSitePageData(site.ACTUS_SITE_PAGES.find((p) => p.slug === "use-cases/find-bottleneck"));
  for (const h of ["Situation", "Constraint", "Steps", "Result"]) {
    assert.ok(useCase.content.some((b) => b.props.heading === h), `use case ${h}`);
  }
  const doc = site.actusSitePageData(site.ACTUS_SITE_PAGES.find((p) => p.slug === "docs/getting-started"));
  for (const h of ["Task", "Steps", "Next steps"]) assert.ok(doc.content.some((b) => b.props.heading === h), `docs ${h}`);
  const post = site.actusSitePageData(site.ACTUS_SITE_PAGES.find((p) => p.slug.startsWith("blog/")));
  assert.ok(post.content.some((b) => b.type === "AuthorBox"), "blog author box");
  assert.ok(post.content.some((b) => b.type === "RelatedPages" && b.props.sort === "date-desc"), "blog related dated");
});

test("W4: durable changeset restore preview, later edits conflict, design captured", () => {
  const rows = [
    { id: "wb-actus-about", slug: "about", title: "About Actus", status: "Draft", site: "Actus ERP", entity: "E1", template: "local-template",
      body: JSON.stringify({ root: { props: { title: "About", design: { headerText: "Custom header", footerText: "Custom footer" } } },
        content: [{ type: "Hero", props: { id: "h", heading: "About" } }], zones: {} }) },
  ];
  const plan = conv.planConversion(rows, "wb-site-actus");
  const changeset = conv.buildConversionChangeset({
    id: "conversion-rollback:wb-site-actus:test", siteId: "wb-site-actus", entity: "E1",
    createdAt: "2026-12-16", plan,
    created: [{ id: "wb-actus-docs", slug: "docs", title: "Docs", status: "Draft", site: "wb-site-actus", template: "wc-pt-docs-archive", body: body("Docs") }],
    siteDesignBefore: "{\"headerText\":\"Custom\"}", siteDesignAfter: "{\"headerText\":\"Actus ERP\"}",
  });
  // Simulate restart: changeset survives as JSON only.
  const revived = JSON.parse(JSON.stringify(changeset));
  const current = [
    ...plan.after,
    { id: "wb-actus-docs", slug: "docs", title: "Docs", status: "Draft", site: "wb-site-actus", template: "wc-pt-docs-archive", body: body("Docs") },
  ];
  const restore = conv.planConversionRestore(current, revived, revived.siteDesignAfter);
  assert.equal(restore.restores.length, 1);
  assert.equal(restore.restores[0].template, "local-template", "original template restored");
  assert.match(restore.restores[0].body, /Custom header/, "custom branding restored");
  assert.deepEqual(restore.deletes, ["wb-actus-docs"]);
  assert.equal(restore.siteDesign.restore, revived.siteDesignBefore);
  assert.equal(restore.conflicts.length, 0);
  // Later edit conflicts and is refused.
  const edited = current.map((r) => r.id === "wb-actus-about" ? { ...r, body: body("Edited later") } : r);
  const refused = conv.planConversionRestore(edited, revived, "{\"headerText\":\"Edited design\"}");
  assert.equal(refused.restores.length, 0);
  assert.equal(refused.conflicts.length, 2, "page and design conflicts named");
  assert.match(read("src/lib/website/conversion-restore.ts"), /listConversionChangesets/);
  assert.match(read("src/app/api/data-repair/route.ts"), /restoreChangesetId/);
  assert.match(read("src/app/health/page.tsx"), /Conversion rollback/);
});

test("W5: branded 404 picker respects publication and ownership", () => {
  const siteRef = { id: "wb-site-actus", name: "Actus ERP", entity: "Entity 1" };
  const draft404 = [{ id: "wb-actus-404", slug: "404", title: "Page not found", status: "Draft", site: "wb-site-actus", entity: "Entity 1" }];
  assert.equal(staging.pickNotFoundPage(siteRef, draft404, null), null, "no draft disclosure to anonymous");
  assert.equal(staging.pickNotFoundPage(siteRef, draft404, ["Entity 1"])?.id, "wb-actus-404", "owner staging sees design");
  assert.equal(staging.pickNotFoundPage(siteRef, draft404, ["Entity 2"]), null, "other business does not");
  const published = [{ ...draft404[0], status: "Published" }];
  assert.equal(staging.pickNotFoundPage(siteRef, published, null)?.id, "wb-actus-404", "public sees published design");
  const otherSite = [{ ...published[0], site: "Main site" }];
  assert.equal(staging.pickNotFoundPage(siteRef, otherSite, ["Entity 1"]), null, "other site design not borrowed");
  assert.ok(fs.existsSync(path.join(root, "src/app/website-preview/[site]/not-found.tsx")));
  assert.match(read("src/app/site/not-found.tsx"), /findPublishedPage\("404"/);
  assert.match(read("src/middleware.ts"), /x-actus-pathname/);
  // Blank-Site page renders under neither of two same-business sites.
  const sites = [siteRef, { id: "wg1", name: "Main site", entity: "Entity 1" }];
  const blank = [{ id: "legacy", slug: "about", title: "About", status: "Published", site: "", entity: "Entity 1" }];
  assert.equal(staging.resolveStagingPage(sites, blank, "actus-erp", ["about"], null), null);
  assert.equal(staging.resolveStagingPage(sites, blank, "main-site", ["about"], null), null);
});

test("W6: product earlier, wider tour, compact hero", () => {
  const home = builder.actusStarterPage();
  const hero = home.content.find((b) => b.type === "Hero");
  const tour = home.content.find((b) => b.type === "ProductTour");
  assert.ok(hero.props.paddingY <= 32, `hero padding ${hero.props.paddingY}`);
  assert.ok(tour.props.paddingY <= 24, `tour padding ${tour.props.paddingY}`);
  assert.equal(home.content.indexOf(tour), home.content.indexOf(hero) + 1, "tour directly under hero");
  const blocks = read("src/components/website/block-components.tsx");
  assert.match(blocks, /maxWidth: 1240/);
  assert.match(blocks, /padding: "8px 10px"/);
  // Refresh brings compact padding to a stored home once, idempotent.
  const stored = JSON.parse(JSON.stringify(home));
  delete stored.content[0].props.paddingY;
  delete stored.content[1].props.paddingY;
  assert.equal(conv.homeNeedsRefresh(stored), true);
  const refreshed = conv.refreshActusHome(stored, home);
  assert.equal(refreshed.content[0].props.paddingY, 32);
  assert.equal(conv.homeNeedsRefresh(refreshed), false);
});
