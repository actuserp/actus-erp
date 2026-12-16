// Doctor fix Dec 16, 2026 live verify + Codex PR46 findings.
// Live shape: 87 bound Actus drafts from the 4fd66ff Doctor run,
// homepage old hero, other sites' About/Contact, Demo entity, and
// drafts split across two Actus ERP site rows (seeded wb-site-actus
// plus a live generated-id row). Plan -> apply only persisted
// writes to a pre-plan clone -> replan must be zero.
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
const seed = JSON.parse(read("seed-data/seed.json"));
const { planSweepRepair, readRepairSeedBundle } = await import("../src/lib/data-repair.ts");
const site = await import("../src/lib/website/actus-site.ts");
const conv = await import("../src/lib/website/site-conversion.ts");
const backup = await import("../src/lib/backup.ts");
const exec_ = await import("../src/lib/process-execution.ts");
const tabs = await import("../src/lib/workspace-tabs.ts");
const runtime = await import("../src/lib/widget-runtime.ts");

const PAGE_COLS = seed["website:pages"].cols;
function pageRow(id, title, slug, status, siteCell, entity, body, template = "") {
  const cells = [id];
  for (const c of PAGE_COLS) cells.push(
    c[0] === "Page" ? title : c[0] === "Slug" ? slug : c[0] === "Status" ? status
    : c[0] === "Body" ? body : c[0] === "Site" ? siteCell : c[0] === "Entity" ? entity
    : c[0] === "Type" ? "Page" : c[0] === "Template" ? template : "");
  return cells;
}
function liveTables() {
  const tables = new Map();
  const entCols = seed["users:entities"].cols;
  const ent = (id, tag, legal, status = "Active") => {
    const c = [id];
    for (const col of entCols) c.push(col[0] === "Entity" ? tag : col[0] === "Legal name" ? legal : col[0] === "Status" ? status : "");
    return c;
  };
  tables.set("users:entities", { cols: entCols, rows: new Map([
    ["ent-bpic", ent("ent-bpic", "Entity 2", "Business Process Improvement Consultant")],
    ["ent-murphy", ent("ent-murphy", "Entity 5", "Murphy Bed Plans")],
    ["ent-actus", ent("ent-actus", "Entity 6", "Actus ERP")],
    ["ent-demo", ent("ent-demo", "Entity 8", "Demo Company", "Demo")],
  ]) });
  tables.set("website:sites", { cols: seed["website:sites"].cols, rows: new Map([
    ["site-consulting", ["site-consulting", "Consulting site", "Entity 2", "", "Draft", ""]],
    ["wg1", ["wg1", "Main site", "Entity 8", "mybusiness.example.com", "Published", ""]],
    ["wb-site-actus", ["wb-site-actus", "Actus ERP", "Entity 6", "", "Draft", ""]],
    ["site-actus-live", ["site-actus-live", "Actus ERP", "Entity 8", "", "Draft", ""]],
  ]) });
  const pages = new Map();
  pages.set("wa-1", pageRow("wa-1", "Home", "home", "Published", "Consulting site", "Entity 2", "{}"));
  pages.set("wb-page-contact", pageRow("wb-page-contact", "Contact", "contact", "Draft", "Consulting site", "Entity 2", "{}"));
  pages.set("wb-page-about", pageRow("wb-page-about", "About", "about", "Published", "Main site", "Entity 8", "{}"));
  pages.set("demo-contact", pageRow("demo-contact", "Contact", "contact", "Draft", "Main site", "Entity 8", "{}"));
  // 87 bound drafts; the newest 12 (incl. archives + referral) sit
  // on the live site id, the rest on wb-site-actus. Home is old.
  const skip = new Set(["directory", "use-cases", "docs", "referral-program"]);
  const slugs = site.ACTUS_ALL_PAGES.filter((p) => !skip.has(p.slug));
  slugs.forEach((pg, i) => {
    const data = conv.convertPageData(site.actusSitePageData(pg), pg.slug);
    const id = `wb-actus-${pg.slug}`;
    pages.set(id, pageRow(id, pg.title, pg.slug, "Draft", i < 12 ? "site-actus-live" : "wb-site-actus", "Entity 6", JSON.stringify(data), conv.templateIdFor(pg.slug)));
  });
  for (const slug of skip) {
    const pg = site.ACTUS_ALL_PAGES.find((p) => p.slug === slug);
    const data = conv.convertPageData(site.actusSitePageData(pg), slug);
    pages.set(`wb-actus-${slug}`, pageRow(`wb-actus-${slug}`, pg.title, slug, "Draft", "site-actus-live", "Entity 8", JSON.stringify(data), conv.templateIdFor(slug)));
  }
  const oldHome = { root: { props: { title: "Home", design: { headerText: "Actus ERP" },
      templateBinding: { mode: "bound", templateId: "wc-pt-pages-single", templateVersion: conv.TEMPLATE_VERSION, fields: {} } } },
    content: [
      { type: "Header", props: { id: "h1", logoText: "Actus ERP", links: [{ label: "Pricing", href: "/pricing" }] } },
      { type: "Hero", props: { id: "hero-1", heading: "The ERP that runs itself.", subheading: "Old sub.", ctaLabel: "Join the waitlist", ctaHref: "/waitlist" } },
      { type: "Text", props: { id: "owner-note", heading: "Owner note", text: "Keep me exactly." } },
      { type: "Footer", props: { id: "f1", text: "Actus ERP", links: [{ label: "Pricing", href: "/pricing" }] } },
    ], zones: {} };
  pages.set("wb-actus-home", pageRow("wb-actus-home", "Actus ERP home", "actus-home", "Draft", "site-actus-live", "Entity 6", JSON.stringify(oldHome), "wc-pt-pages-single"));
  tables.set("website:pages", { cols: PAGE_COLS, rows: pages });
  for (const k of ["website:templates", "website:post-types", "website:field-groups", "website:post-seo", "website:seo-settings", "website:media", "website:forms", "website:posts"]) {
    if (seed[k]) tables.set(k, { cols: seed[k].cols, rows: new Map() });
  }
  return tables;
}
const clone = (t) => new Map([...t].map(([k, v]) => [k, {
  cols: JSON.parse(JSON.stringify(v.cols)),
  rows: new Map([...v.rows].map(([id, c]) => [id, JSON.parse(JSON.stringify(c))])),
}]));
function applyPlan(tables, plan) {
  for (const c of plan.colUpdates) if (tables.get(c.dbKey)) tables.get(c.dbKey).cols = JSON.parse(JSON.stringify(c.cols));
  for (const u of plan.updates) tables.get(u.dbKey)?.rows.set(u.id, JSON.parse(JSON.stringify(u.cells)));
  for (const i of plan.inserts) tables.get(i.dbKey)?.rows.set(i.id, JSON.parse(JSON.stringify(i.cells)));
  for (const d of plan.deletes) tables.get(d.dbKey)?.rows.delete(d.id);
}
function cell(tables, dbKey, id, label) {
  const t = tables.get(dbKey);
  const idx = t.cols.findIndex((c) => c[0] === label);
  return String(t.rows.get(id)?.[idx + 1] ?? "");
}

test("Doctor conversion is idempotent on the split-site live shape", () => {
  let tables = liveTables();
  const before = clone(tables);
  const plan = planSweepRepair(tables, new Map(), readRepairSeedBundle(path.join(root, "seed-data")));
  applyPlan(before, plan);
  tables = before;

  // Homepage: dual hero + ProductTour, owner block preserved.
  const homeBody = JSON.parse(cell(tables, "website:pages", "wb-actus-home", "Body"));
  const hero = homeBody.content.find((b) => b.type === "Hero");
  assert.equal(hero.props.heading, "Open-source ERP for small and mid-size businesses.");
  assert.equal(hero.props.secondaryLabel, "Take a product tour");
  assert.ok(homeBody.content.some((b) => b.type === "ProductTour"), "ProductTour on homepage");
  assert.equal(homeBody.content.find((b) => b.props.id === "owner-note").props.text, "Keep me exactly.");
  assert.equal(cell(tables, "website:pages", "wb-actus-home", "Site"), "wb-site-actus");

  // Archives + referral exist, unpublished, on the one Actus site.
  for (const slug of ["directory", "use-cases", "docs", "referral-program"]) {
    const id = `wb-actus-${slug}`;
    assert.equal(cell(tables, "website:pages", id, "Slug"), slug, slug);
    assert.equal(cell(tables, "website:pages", id, "Status"), "Draft", `${slug} unpublished`);
    assert.equal(cell(tables, "website:pages", id, "Site"), "wb-site-actus", slug);
    assert.equal(cell(tables, "website:pages", id, "Entity"), "Entity 6", slug);
  }
  // Duplicate site row removed; other sites untouched.
  assert.equal(tables.get("website:sites").rows.has("site-actus-live"), false);
  assert.equal(cell(tables, "website:pages", "wb-page-about", "Entity"), "Entity 8");
  assert.equal(cell(tables, "website:pages", "wb-page-contact", "Site"), "Consulting site");
  assert.equal(cell(tables, "website:pages", "wb-page-about", "Site"), "Main site");
  // Site design with social icons + rollback changeset saved.
  const settings = tables.get("website:seo-settings");
  const designRow = [...settings.rows.values()].find((c) => String(c[1]).startsWith("site-design:"));
  assert.ok(designRow && JSON.stringify(designRow).includes("socialLinks"), "footer social icons in site design");
  assert.ok([...settings.rows.keys()].some((k) => k.startsWith("conversion-rollback:")), "rollback changeset saved");

  // Replan from persisted state only: zero items, zero warnings.
  const again = planSweepRepair(clone(tables), new Map(), readRepairSeedBundle(path.join(root, "seed-data")));
  assert.deepEqual(again.websiteRepairItems, [], `second preview empty: ${again.websiteRepairItems.join(" | ")}`);
  assert.deepEqual(again.websiteWarnings, [], `no quarantine warnings: ${again.websiteWarnings.join(" | ")}`);
  assert.equal(again.updates.length + again.inserts.length + again.deletes.length, 0);
});

test("planConversion: alias site ids normalize, missing Template column is idempotent", () => {
  const row = { id: "wb-actus-home", slug: "actus-home", title: "Home", status: "Draft",
    site: "site-actus-live", entity: "Entity 6", template: undefined,
    body: JSON.stringify({ root: { props: { templateBinding: { mode: "bound", templateId: "wc-pt-pages-single", templateVersion: conv.TEMPLATE_VERSION, fields: {} } } },
      content: [{ type: "Hero", props: { id: "h", heading: "Open-source ERP for small and mid-size businesses.", secondaryLabel: "Take a product tour", paddingY: 64 } },
        { type: "ProductTour", props: { id: "t", paddingY: 32 } }], zones: {} }) };
  const plan = conv.planConversion([row], "wb-site-actus", { siteAliases: ["site-actus-live"] });
  assert.equal(plan.quarantined.length, 0);
  assert.equal(plan.changes.length, 1);
  assert.equal(plan.changes[0].nextSite, "wb-site-actus");
  const applied = conv.applyConversion([row], plan);
  assert.equal(conv.planConversion(applied, "wb-site-actus", { siteAliases: ["site-actus-live"] }).changes.length, 0);
});

test("Website module is in the starter workspace (Demo sidebar)", () => {
  assert.ok(tabs.STARTER_MODULES.includes("website"));
  assert.ok(tabs.STARTER_SUBS.website.includes("wb-pages"));
  const crm = read("src/app/erp/crm-app.js");
  assert.match(crm, /STARTER_MODULES = \{[^}]*website: true/);
  assert.match(crm, /website: \{ "website-editor": true/);
});

test("Codex1: process tree save caches the confirmed graph", () => {
  const crm = read("src/app/erp/crm-app.js");
  assert.match(crm, /function cacheConfirmedMap\(map, revision\)/);
  assert.match(crm, /cacheConfirmedMap\(map, res\.revision\)/);
  assert.match(crm, /cacheConfirmedMap\(mp, res\.revision\)/);
  assert.match(crm, /var snap = JSON\.parse\(JSON\.stringify\(map\)\); snap\.revision = res\.revision; MAPS\[map\.id\] = snap;/);
});

test("Codex2: pre-upgrade backups validate (new tables normalize empty)", () => {
  for (const version of [backup.BACKUP_VERSION, backup.LEGACY_BACKUP_VERSION]) {
    const tables = {};
    for (const name of Object.keys(backup.BACKUP_TABLES)) tables[name] = [];
    for (const name of ["user_active_views", "user_layouts", "widget_record_creates", "widget_approvals", "widget_drafts",
      "process_workflow_triggers", "process_trigger_events", "referral_partners", "referrals", "referral_commissions"]) {
      delete tables[name];
    }
    if (version === backup.LEGACY_BACKUP_VERSION) {
      for (const name of Object.keys(tables)) if (name.startsWith("widget_")) delete tables[name];
    }
    const checked = backup.validateBackup({ version, kind: "actus-backup", exportedAt: "2026-12-15T00:00:00.000Z", tables });
    assert.equal(checked.ok, true, `version ${version}: ${checked.ok ? "" : checked.errors.join("; ")}`);
    assert.deepEqual(checked.data.tables.widget_approvals, []);
    assert.deepEqual(checked.data.tables.user_layouts, []);
  }
});

test("Codex3: role queue clears the named assignee", () => {
  const crm = read("src/app/erp/crm-app.js");
  assert.match(crm, /step\.assigneeName = user \? cellText\(user\[1\]\) : "";/);
});

test("Codex4: named backup without a backup role escalates", () => {
  const step = { id: "s1", title: "Dispatch", responseMinutes: 30, backupUserId: "u2", backupName: "Sam Staff" };
  assert.equal(exec_.escalationDue(step, "2026-12-16T10:00:00.000Z", "2026-12-16T11:00:00.000Z"), true);
  assert.equal(exec_.escalationDue({ ...step, backupUserId: "", backupName: "" }, "2026-12-16T10:00:00.000Z", "2026-12-16T11:00:00.000Z"), false);
  const ownership = { assigneeUserId: "", assigneeName: "", queueRole: "Dispatch", queueMemberIds: [],
    backupUserId: "u2", backupName: "Sam Staff", backupRole: "", backupMemberIds: [] };
  assert.equal(exec_.actorMayTakeStep({ id: "u2", name: "Sam Staff", role: "" }, ownership, true), true);
  assert.equal(exec_.actorMayTakeStep({ id: "u3", name: "Other", role: "" }, ownership, true), false);
});

test("Quick Capture save is exactly-once and Dispatch approval errors keep the queue", () => {
  const script = runtime.WIDGET_RUNTIME_SCRIPT;
  assert.match(script, /form\.dataset\.saving === '1'/);
  assert.match(script, /pendingSaves\[d\.req\]/);
  assert.match(script, /lastApprovalData/);
  assert.match(script, /d\.ok === false && lastApprovalData\[at\]/);
  const doc = runtime.widgetDocument({ name: "Quick Capture", permissions: ["data:read-own", "data:write-own"],
    blocks: [{ type: "form", title: "New capture", fields: [{ key: "title", label: "What is it?", kind: "text" }] }, { type: "list", title: "Captured" }] });
  assert.match(doc, /data-widget-save/);
});
