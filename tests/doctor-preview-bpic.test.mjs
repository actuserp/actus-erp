// Doctor preview BPIC mismatch (Dec 15, 2026 live preview on
// 9616812): the preview named Home, Careers, Services, and Murphy
// bed plans moving to Demo, named no Contact at all, and BPIC
// Pages read 0. The pages carry Site "Main site" or blank after
// the seed-value fixes renamed the Consulting site, so ownership
// fell through to the Demo owner of the Main site. This fixture
// replicates the exact live shape: BPIC Entity 2, Murphy Bed Plans
// Entity 5, Actus ERP Entity 6, Demo Entity 8, the Consulting
// site scoped to Demo, the BPIC pages on Main site or blank scoped
// to Actus, Demo, or blank, Contact missing entirely, and the
// Murphy bed plans page mis-scoped. The preview must name Home,
// Contact, Careers, and Services for BPIC and Murphy bed plans for
// Murphy Bed Plans, with no Demo move for the BPIC site or pages,
// and the second preview must be empty for these rows.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const { planSweepRepair, readRepairSeedBundle } = await import("../src/lib/data-repair.ts");

const PAGE_COLS = [["Page"], ["Slug"], ["Status"], ["Body"], ["Preview token"], ["Template"], ["Updated"], ["Site"], ["Publish at"], ["Unpublish at"], ["Author"], ["Category"], ["Type"], ["Entity", "chip"]];
const SITE_COLS = [["Site"], ["Entity"], ["Domain"], ["Status"], ["Staging URL"]];
const ENTITY_COLS = [["Entity"], ["Legal name"], ["Tax ID"], ["Base currency"], ["Fiscal year-end"], ["Invoice prefix"], ["Bank accounts"], ["Status", "chip"]];

function pageRow(id, title, slug, status, site, entity) {
  return [id, title, slug, status, "{}", "", "", "", site, "", "", "", "", "Page", entity];
}

function liveTables(tags = { bpic: "Entity 2", murphy: "Entity 5", actus: "Entity 6", demo: "Entity 8" }) {
  const tables = new Map();
  tables.set("users:entities", {
    cols: ENTITY_COLS,
    rows: new Map([
      ["ent-bpic", ["ent-bpic", tags.bpic, "Business Process Improvement Consultant", "", "USD", "December 31", "BPIC-", "", "Active"]],
      ["ent-murphy", ["ent-murphy", tags.murphy, "Murphy Bed Plans", "", "USD", "December 31", "MBP-", "", "Active"]],
      ["ent-actus", ["ent-actus", tags.actus, "Actus ERP", "", "USD", "December 31", "ACT-", "", "Active"]],
      ["ent-demo", ["ent-demo", tags.demo, "Demo Company", "", "USD", "December 31", "DEMO-", "", "Demo"]],
    ]),
  });
  tables.set("website:sites", {
    cols: SITE_COLS,
    rows: new Map([
      ["site-consulting", ["site-consulting", "Consulting site", tags.demo, "", "Draft", ""]],
      ["wg1", ["wg1", "Main site", tags.demo, "mybusiness.example.com", "Published", ""]],
      ["wb-site-actus", ["wb-site-actus", "Actus ERP", tags.actus, "", "Draft", ""]],
    ]),
  });
  tables.set("website:pages", {
    cols: PAGE_COLS,
    rows: new Map([
      ["wa-1", pageRow("wa-1", "Home", "home", "Published", "Main site", tags.actus)],
      ["wa-2", pageRow("wa-2", "Careers", "careers", "Draft", "", tags.demo)],
      ["wb-page-services", pageRow("wb-page-services", "Services", "services", "Published", "Main site", "")],
      // Contact is missing entirely on the live install.
      ["p-murphy", pageRow("p-murphy", "Murphy bed plans", "murphy-bed-plans", "Draft", "Main site", tags.actus)],
      ["wb-actus-home", pageRow("wb-actus-home", "Actus ERP home", "actus-home", "Draft", "Actus ERP", tags.actus)],
      ["wb-page-about", pageRow("wb-page-about", "About", "about", "Published", "Main site", tags.demo)],
    ]),
  });
  return tables;
}

function applyPlan(tables, plan) {
  for (const c of plan.colUpdates) tables.get(c.dbKey).cols = c.cols;
  for (const u of plan.updates) tables.get(u.dbKey).rows.set(u.id, u.cells);
  for (const i of plan.inserts) tables.get(i.dbKey).rows.set(i.id, i.cells);
  for (const d of plan.deletes) tables.get(d.dbKey).rows.delete(d.id);
}

function cellOf(tables, dbKey, id, label) {
  const table = tables.get(dbKey);
  const idx = table.cols.findIndex((c) => c[0] === label);
  return String(table.rows.get(id)[idx + 1] || "");
}

test("live-shape preview names BPIC and Murphy pages, never Demo, and restores Contact", () => {
  const tables = liveTables();
  const bundle = readRepairSeedBundle(path.join(root, "seed-data"));
  const plan = planSweepRepair(tables, new Map(), bundle);
  const items = plan.websiteRepairItems;
  for (const title of ["Home", "Careers", "Services"]) {
    assert.ok(
      items.some((i) => i.includes(`"${title}"`) && i.includes("moves to Business Process Improvement Consultant")),
      `preview names ${title} moving to BPIC: ${items.join(" | ")}`
    );
  }
  assert.ok(
    items.some((i) => i.includes('"Contact"') && i.includes("is inserted for Business Process Improvement Consultant")),
    `preview names Contact inserted for BPIC: ${items.join(" | ")}`
  );
  assert.ok(
    items.some((i) => i.includes('"Murphy bed plans"') && i.includes("moves to Murphy Bed Plans")),
    `preview names Murphy bed plans moving to Murphy Bed Plans: ${items.join(" | ")}`
  );
  assert.ok(
    items.some((i) => i.includes('"Consulting site"') && i.includes("Business Process Improvement Consultant")),
    "Consulting site moves to BPIC"
  );
  for (const title of ["Home", "Contact", "Careers", "Services", "Murphy bed plans", "Consulting site"]) {
    assert.ok(
      !items.some((i) => i.includes(`"${title}"`) && i.includes("Demo")),
      `no Demo move for ${title}: ${items.join(" | ")}`
    );
  }

  applyPlan(tables, plan);
  assert.equal(cellOf(tables, "website:pages", "wa-1", "Entity"), "Entity 2");
  assert.equal(cellOf(tables, "website:pages", "wa-2", "Entity"), "Entity 2");
  assert.equal(cellOf(tables, "website:pages", "wb-page-services", "Entity"), "Entity 2");
  assert.equal(cellOf(tables, "website:pages", "wb-page-contact", "Entity"), "Entity 2", "Contact restored in BPIC");
  assert.equal(cellOf(tables, "website:pages", "wb-page-contact", "Status"), "Draft", "Contact restored as a draft");
  assert.equal(cellOf(tables, "website:pages", "wb-page-contact", "Site"), "Consulting site");
  assert.ok(String(tables.get("website:pages").rows.get("wb-page-contact")[4]).includes("ContactForm"), "seeded Contact content restored");
  assert.equal(cellOf(tables, "website:pages", "p-murphy", "Entity"), "Entity 5");
  assert.equal(cellOf(tables, "website:sites", "site-consulting", "Entity"), "Entity 2");
  assert.equal(cellOf(tables, "website:pages", "wb-page-about", "Entity"), "Entity 8", "Demo About page untouched");
  assert.equal(cellOf(tables, "website:pages", "wb-actus-home", "Entity"), "Entity 6", "Actus draft untouched");

  // Idempotent: the second preview is empty for these rows.
  const again = planSweepRepair(tables, new Map(), readRepairSeedBundle(path.join(root, "seed-data")));
  assert.deepEqual(again.websiteRepairItems, [], `second preview empty: ${again.websiteRepairItems.join(" | ")}`);
  assert.equal(again.websitePagesRescoped, 0);
});

test("owner tags resolve by legal name, not hardcoded entity numbers", () => {
  const tags = { bpic: "Entity 9", murphy: "Entity 7", actus: "Entity 6", demo: "Entity 8" };
  const tables = liveTables(tags);
  // Contact present this time, scoped to Demo on a blank site.
  tables.get("website:pages").rows.set(
    "wb-page-contact",
    pageRow("wb-page-contact", "Contact", "contact", "Draft", "", tags.demo)
  );
  const plan = planSweepRepair(tables, new Map());
  assert.ok(plan.websiteRepairItems.some((i) => i.includes('"Contact"') && i.includes("moves to Business Process Improvement Consultant")));
  applyPlan(tables, plan);
  assert.equal(cellOf(tables, "website:pages", "wa-1", "Entity"), "Entity 9");
  assert.equal(cellOf(tables, "website:pages", "wb-page-contact", "Entity"), "Entity 9");
  assert.equal(cellOf(tables, "website:pages", "p-murphy", "Entity"), "Entity 7");
  assert.equal(cellOf(tables, "website:sites", "site-consulting", "Entity"), "Entity 9");
  const again = planSweepRepair(tables, new Map());
  assert.deepEqual(again.websiteRepairItems, []);
  assert.equal(again.websitePagesRescoped, 0);
});

test("missing Contact and Consulting site insert once without a bundle", () => {
  const tables = liveTables();
  tables.get("website:sites").rows.delete("site-consulting");
  const plan = planSweepRepair(tables, new Map());
  assert.ok(plan.websiteRepairItems.some((i) => i.includes('"Contact"') && i.includes("is inserted for Business Process Improvement Consultant")));
  assert.ok(plan.websiteRepairItems.some((i) => i.includes('"Consulting site"') && i.includes("is inserted for Business Process Improvement Consultant")));
  applyPlan(tables, plan);
  assert.equal(cellOf(tables, "website:pages", "wb-page-contact", "Entity"), "Entity 2");
  assert.equal(cellOf(tables, "website:pages", "wb-page-contact", "Status"), "Draft");
  assert.equal(cellOf(tables, "website:sites", "wb-site-consulting", "Entity"), "Entity 2");
  const again = planSweepRepair(tables, new Map());
  assert.deepEqual(again.websiteRepairItems, []);
  assert.equal(again.inserts.filter((i) => i.dbKey.startsWith("website:")).length, 0);
});
