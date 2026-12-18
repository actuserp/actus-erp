// Codex PR #40-#45 findings 3,4,5,9,10,11,12 (Dec 16, 2026).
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
const builder = await import("../src/lib/website/builder.ts");
const postTypes = await import("../src/lib/website/actus-post-types.ts");
const { planSweepRepair } = await import("../src/lib/data-repair.ts");

const PAGE_COLS = [["Page"], ["Slug"], ["Status"], ["Body"], ["Preview token"], ["Template"], ["Updated"], ["Site"], ["Publish at"], ["Unpublish at"], ["Author"], ["Category"], ["Type"], ["Entity", "chip"]];
const SITE_COLS = [["Site"], ["Entity"], ["Domain"], ["Status"], ["Staging URL"]];
const ENTITY_COLS = [["Entity"], ["Legal name"], ["Tax ID"], ["Base currency"], ["Fiscal year-end"], ["Invoice prefix"], ["Bank accounts"], ["Status", "chip"]];
const SETTING_COLS = [["Setting"], ["Value"], ["Notes"], ["Entity"]];

function fixture({ pageBody = null, design = null } = {}) {
  const tables = new Map([
    ["users:entities", { cols: ENTITY_COLS, rows: new Map([
      ["ent-1", ["ent-1", "Entity 1", "Actus ERP", "", "USD", "December 31", "ACT-", "", "Active"]],
    ]) }],
    ["website:sites", { cols: SITE_COLS, rows: new Map([
      ["wb-site-actus", ["wb-site-actus", "Actus ERP", "Entity 1", "", "Draft", ""]],
    ]) }],
    ["website:pages", { cols: PAGE_COLS, rows: new Map(pageBody ? [[
      "wb-actus-features/crm",
      ["wb-actus-features/crm", "CRM and sales", "features/crm", "Draft", pageBody, "", "", "", "wb-site-actus", "", "", "", "", "Page", "Entity 1"],
    ]] : []) }],
    ["website:seo-settings", { cols: SETTING_COLS, rows: new Map(design ? [[
      "site-design:wb-site-actus",
      ["site-design:wb-site-actus", "site-design:wb-site-actus", JSON.stringify(design), "", "Entity 1"],
    ]] : []) }],
  ]);
  return tables;
}
function applyPlan(tables, plan) {
  for (const c of plan.colUpdates) if (tables.has(c.dbKey)) tables.get(c.dbKey).cols = c.cols;
  for (const u of plan.updates) tables.get(u.dbKey)?.rows.set(u.id, u.cells);
  for (const i of plan.inserts) tables.get(i.dbKey)?.rows.set(i.id, i.cells);
  for (const d of plan.deletes) tables.get(d.dbKey)?.rows.delete(d.id);
}
const crmPage = site.ACTUS_SITE_PAGES.find((p) => p.slug === "features/crm");
function oldGeneratedBody(editText) {
  const fresh = site.actusSitePageData(crmPage);
  const old = { root: fresh.root, zones: {}, content: [...fresh.content.slice(0, 5), fresh.content[fresh.content.length - 1]] };
  if (editText) old.content[1].props.text = editText;
  return JSON.stringify(old);
}

test("3: Text-only owner edit is not unchanged and Doctor keeps it, no tour overwrite", () => {
  assert.equal(site.isUnchangedGeneratedActusBody(crmPage, JSON.parse(oldGeneratedBody())), true);
  assert.equal(site.isUnchangedGeneratedActusBody(crmPage, JSON.parse(oldGeneratedBody("Owner words."))), false);
  const tables = fixture({ pageBody: oldGeneratedBody("Owner words only here.") });
  const plan = planSweepRepair(tables, new Map());
  applyPlan(tables, plan);
  const body = JSON.parse(tables.get("website:pages").rows.get("wb-actus-features/crm")[4]);
  assert.ok(JSON.stringify(body).includes("Owner words only here."), "edited Text survives repair");
  assert.ok(!body.content.some((b) => b.type === "ProductTour"), "edited page not replaced with tour design");
});

test("3: truly unchanged generated CRM draft still refreshes to ProductTour design", () => {
  const tables = fixture({ pageBody: oldGeneratedBody() });
  const plan = planSweepRepair(tables, new Map());
  applyPlan(tables, plan);
  const body = JSON.parse(tables.get("website:pages").rows.get("wb-actus-features/crm")[4]);
  assert.ok(body.content.some((b) => b.type === "ProductTour"), "unchanged draft refreshed");
});

test("4: customized nav with social links removed on purpose is not overwritten", () => {
  const design = {
    headerText: "Actus ERP", logoImage: "/actus-logo.svg",
    headerLinks: [{ label: "My nav", href: "/mine" }],
    headerCtaLabel: "Talk", headerCtaHref: "/talk",
    sourceLinkLabel: "Code", sourceLinkHref: "https://example.com/code",
    footerText: "Mine", footerLinks: [{ label: "Mine", href: "/mine" }],
    footerColumns: [{ title: "Mine", links: [{ label: "Mine", href: "/mine" }] }],
    copyright: "Mine", socialLinks: [], footerNewsletter: false,
    footerContact: "Mine", aiLink: false,
  };
  const tables = fixture({ design });
  const before = [...tables.get("website:seo-settings").rows.get("site-design:wb-site-actus")];
  const plan = planSweepRepair(tables, new Map());
  assert.ok(!plan.updates.some((u) => u.id === "site-design:wb-site-actus"), "no design update planned");
  applyPlan(tables, plan);
  assert.deepEqual(tables.get("website:seo-settings").rows.get("site-design:wb-site-actus"), before);
});

test("4: missing socialLinks fills in without touching customized header", () => {
  const design = {
    headerText: "Actus ERP", headerLinks: [{ label: "My nav", href: "/mine" }],
    footerColumns: [{ title: "Mine", links: [{ label: "Mine", href: "/mine" }] }],
    footerLinks: [{ label: "Mine", href: "/mine" }],
  };
  const tables = fixture({ design });
  const plan = planSweepRepair(tables, new Map());
  applyPlan(tables, plan);
  const next = JSON.parse(tables.get("website:seo-settings").rows.get("site-design:wb-site-actus")[2]);
  assert.ok(next.socialLinks.length > 0, "seeded gap filled");
  assert.deepEqual(next.headerLinks, design.headerLinks, "custom header kept");
  assert.deepEqual(next.footerColumns, design.footerColumns, "custom columns kept");
});

test("5: converted page editor edit renders over stale binding snapshot (W2)", () => {
  const converted = conv.convertPageData(site.actusSitePageData(crmPage), "features/crm");
  const saved = JSON.parse(JSON.stringify(converted));
  saved.content.find((b) => b.type === "Hero").props.heading = "Edited after conversion";
  saved.content.find((b) => b.type === "Text").props.text = "Edited text after conversion";
  const template = JSON.parse(postTypes.templateBody(postTypes.ACTUS_POST_TYPES[1], "single"));
  const merged = puck.applyTemplateBinding(saved, template);
  assert.equal(merged.content.find((b) => b.type === "Hero").props.heading, "Edited after conversion");
  assert.equal(merged.content.find((b) => b.type === "Text").props.text, "Edited text after conversion");
  const synced = puck.syncTemplateBindingFields(saved);
  assert.equal(puck.templateBindingOf(synced).fields.hero.heading, "Edited after conversion");
});

test("9: public header responsive selectors also match under .wb-site", () => {
  const blocks = read("src/components/website/block-components.tsx");
  for (const sel of [".wb-site .actus-header-mobile", ".wb-site .actus-header-nav", ".wb-site .actus-dropdown"]) {
    assert.ok(blocks.includes(sel), sel);
  }
  assert.match(blocks, /@media \(max-width: 1100px\) \{\s*\.actus-site \.actus-header-nav, \.wb-site \.actus-header-nav/);
  assert.match(read("src/app/site/layout.tsx"), /className="wb-site"/);
});

test("10: directory liveness reuses public predicate: scheduled live, date-only unpublish through the day", () => {
  const page = (over) => ({ id: "p", title: "P", slug: "blog/p", status: "Published", site: "s", entity: "Entity 1", ...over });
  const noon = new Date("2026-12-16T12:00:00");
  assert.equal(conv.isLivePage(page({ status: "Scheduled", publishAt: "2026-12-16" }), noon), true);
  assert.equal(conv.isLivePage(page({ status: "Scheduled", publishAt: "2026-12-17" }), noon), false);
  assert.equal(conv.isLivePage(page({ unpublishAt: "2026-12-16" }), noon), true, "live through unpublish date");
  assert.equal(conv.isLivePage(page({ unpublishAt: "2026-12-15" }), noon), false);
  assert.equal(conv.isLivePage(page({ status: "Draft" }), noon), false);
});

test("11: empty secondaryLabel refreshes to tour button and stops looping", () => {
  const starter = builder.actusStarterPage();
  const stored = JSON.parse(JSON.stringify(starter));
  const hero = stored.content.find((b) => b.type === "Hero");
  hero.props.secondaryLabel = "";
  hero.props.secondaryTargetBlockId = "";
  hero.props.secondaryStartItemId = "";
  assert.equal(conv.homeNeedsRefresh(stored), true);
  const refreshed = conv.refreshActusHome(stored, starter);
  const nextHero = refreshed.content.find((b) => b.type === "Hero");
  assert.equal(nextHero.props.secondaryLabel, "Take a product tour");
  assert.equal(nextHero.props.secondaryTargetBlockId, "home-tour");
  assert.equal(conv.homeNeedsRefresh(refreshed), false, "second preview empty for this reason");
});

test("12: both calendar views enter scope before reading the cursor", () => {
  const app = read("src/app/erp/crm-app.js");
  for (const fn of ["function calendarView(d, rows) {", "function seedCalendarView(dbKey, sd, rows, view) {"]) {
    const at = app.indexOf(fn);
    assert.ok(at >= 0, fn);
    const head = app.slice(at, at + 500);
    assert.ok(head.indexOf("calEnterScope();") >= 0, `${fn} enters scope first`);
    assert.ok(head.indexOf("calEnterScope();") < head.indexOf("state.calCursor"), `${fn} scope before cursor read`);
  }
});
