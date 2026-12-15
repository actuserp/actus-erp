// Staging preview 404 and BPIC seeded content (Dec 15, 2026 live
// 6766523): Actus draft editor showed 8 blocks while staging
// /website-preview/actus-erp/actus-home returned 404, because page
// slugs store bare ("actus-home") and staging compared the URL
// path with its leading slash. BPIC Home, Careers, Services, and
// Contact carried Murphy bed and My Business sample copy.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const bpic = await import("../src/lib/website/bpic-pages.ts");
const { planSweepRepair, readRepairSeedBundle } = await import("../src/lib/data-repair.ts");
const puck = await import("../src/lib/website/puck-data.ts");
const stagingLib = await import("../src/lib/website/staging.ts");

test("staging normalizes bare stored slugs and gates drafts to the owner", () => {
  const staging = fs.readFileSync(
    path.join(root, "src/app/website-preview/[site]/[[...slug]]/page.tsx"),
    "utf8"
  );
  assert.match(staging, /resolveStagingPage/, "route uses the tested resolver");
  assert.doesNotMatch(staging, /p\.slug === path/, "old slash mismatch gone");
  assert.match(staging, /getSessionUserFromHeaders/, "session resolved server-side");
  assert.match(staging, /if \(!resolved\) notFound\(\)/, "signed-out draft is a plain 404");
  assert.match(staging, /WebsitePageBlocks/, "shared renderer serves staging");
  const editor = fs.readFileSync(path.join(root, "src/components/website/WebsiteEditor.tsx"), "utf8");
  assert.match(editor, /website-preview\/\$\{props\.siteSlug/, "editor staging link keeps site slug");
});

test("fixture Actus draft staging resolves for owner and 404s signed out", () => {
  const sites = [{ name: "Actus ERP", entity: "Entity 6" }];
  const pages = [
    { id: "wb-actus-home", title: "Actus ERP home", slug: "actus-home", status: "Draft", site: "Actus ERP", entity: "Entity 6" },
    { id: "pub", title: "Published", slug: "/published", status: "Published", site: "Actus ERP", entity: "Entity 6" },
  ];
  const owner = stagingLib.resolveStagingPage(sites, pages, "actus-erp", ["actus-home"], ["Entity 6"]);
  assert.equal(owner.page.id, "wb-actus-home", "owner gets the draft, route renders 200 content");
  assert.equal(
    stagingLib.resolveStagingPage(sites, pages, "actus-erp", ["actus-home"], null),
    null,
    "signed-out draft resolves to null, route 404s with no leak"
  );
  assert.equal(
    stagingLib.resolveStagingPage(sites, pages, "actus-erp", ["actus-home"], ["Entity 2"]),
    null,
    "another business cannot stage the draft"
  );
  assert.equal(
    stagingLib.resolveStagingPage(sites, pages, "actus-erp", ["published"], null).page.id,
    "pub",
    "published pages resolve signed out"
  );
});

test("BPIC new copy is diagnostic copy with no Murphy sample text", () => {
  assert.equal(bpic.BPIC_SEEDED_PAGES.length, 4);
  for (const page of bpic.BPIC_SEEDED_PAGES) {
    assert.ok(bpic.isUnchangedBpicSeedBody(page, page.oldBody), `${page.title} old body recognized`);
    assert.ok(!bpic.isUnchangedBpicSeedBody(page, page.newBody), `${page.title} new body not old`);
    assert.doesNotMatch(page.newBody, /Murphy|Burgundy|My Business|cabinetry/i, page.title);
    assert.match(page.newBody, /Business Process Improvement Consultant|\$1,000/, page.title);
    const parsed = puck.validatePuckData(JSON.parse(page.newBody));
    assert.ok(parsed && parsed.content.length >= 3, `${page.title} blocks parse`);
    const edited = page.oldBody.replace("\"zones\"", "\"edited\":true,\"zones\"");
    assert.ok(!bpic.isUnchangedBpicSeedBody(page, edited), `${page.title} user edit detected`);
  }
  const home = bpic.bpicSeededPage("wa-1", "Home", "home");
  assert.match(home.newBody, /\$1,000 flat diagnostic/);
  assert.match(home.newBody, /\$1,500 a month/);
});

const PAGE_COLS = [["Page"], ["Slug"], ["Status"], ["Body"], ["Preview token"], ["Template"], ["Updated"], ["Site"], ["Publish at"], ["Unpublish at"], ["Author"], ["Category"], ["Type"], ["Entity", "chip"]];
const SITE_COLS = [["Site"], ["Entity"], ["Domain"], ["Status"], ["Staging URL"]];
const ENTITY_COLS = [["Entity"], ["Legal name"], ["Tax ID"], ["Base currency"], ["Fiscal year-end"], ["Invoice prefix"], ["Bank accounts"], ["Status", "chip"]];

function pageRow(id, title, slug, status, body, site, entity) {
  return [id, title, slug, status, body, "", "", "", site, "", "", "", "", "Page", entity];
}

function liveTables(homeBody) {
  const byId = Object.fromEntries(bpic.BPIC_SEEDED_PAGES.map((p) => [p.id, p]));
  const tables = new Map();
  tables.set("users:entities", {
    cols: ENTITY_COLS,
    rows: new Map([
      ["ent-bpic", ["ent-bpic", "Entity 2", "Business Process Improvement Consultant", "", "USD", "December 31", "BPIC-", "", "Active"]],
      ["ent-murphy", ["ent-murphy", "Entity 5", "Murphy Bed Plans", "", "USD", "December 31", "MBP-", "", "Active"]],
      ["ent-actus", ["ent-actus", "Entity 6", "Actus ERP", "", "USD", "December 31", "ACT-", "", "Active"]],
      ["ent-demo", ["ent-demo", "Entity 8", "Demo Company", "", "USD", "December 31", "DEMO-", "", "Demo"]],
    ]),
  });
  tables.set("website:sites", {
    cols: SITE_COLS,
    rows: new Map([
      ["site-consulting", ["site-consulting", "Consulting site", "Entity 2", "", "Draft", ""]],
      ["wb-site-actus", ["wb-site-actus", "Actus ERP", "Entity 6", "", "Draft", ""]],
    ]),
  });
  tables.set("website:pages", {
    cols: PAGE_COLS,
    rows: new Map([
      ["wa-1", pageRow("wa-1", "Home", "home", "Published", homeBody, "Consulting site", "Entity 2")],
      ["wa-2", pageRow("wa-2", "Careers", "careers", "Draft", byId["wa-2"].oldBody, "Consulting site", "Entity 2")],
      ["wb-page-services", pageRow("wb-page-services", "Services", "services", "Published", byId["wb-page-services"].oldBody, "Consulting site", "Entity 2")],
      ["wb-page-contact", pageRow("wb-page-contact", "Contact", "contact", "Draft", byId["wb-page-contact"].oldBody, "Consulting site", "Entity 2")],
      ["wb-actus-home", pageRow("wb-actus-home", "Actus ERP home", "actus-home", "Draft", "{}", "Actus ERP", "Entity 6")],
    ]),
  });
  return tables;
}

function applyPlan(tables, plan) {
  for (const u of plan.updates) tables.get(u.dbKey).rows.set(u.id, u.cells);
  for (const i of plan.inserts) tables.get(i.dbKey).rows.set(i.id, i.cells);
  for (const d of plan.deletes) tables.get(d.dbKey).rows.delete(d.id);
}

function bodyOf(tables, id) {
  return String(tables.get("website:pages").rows.get(id)[4] || "");
}

test("Doctor preview names content refresh and second preview is empty", () => {
  const home = bpic.bpicSeededPage("wa-1", "Home", "home");
  const tables = liveTables(home.oldBody);
  const plan = planSweepRepair(tables, new Map(), readRepairSeedBundle(path.join(root, "seed-data")));
  for (const title of ["Home", "Careers", "Services", "Contact"]) {
    assert.ok(
      plan.websiteRepairItems.some(
        (i) => i.includes(`"${title}"`) && i.includes("content is refreshed for Business Process Improvement Consultant")
      ),
      `preview names ${title} content refresh: ${plan.websiteRepairItems.join(" | ")}`
    );
  }
  applyPlan(tables, plan);
  for (const page of bpic.BPIC_SEEDED_PAGES) {
    assert.equal(bodyOf(tables, page.id), page.newBody, `${page.title} refreshed`);
    assert.doesNotMatch(bodyOf(tables, page.id), /Murphy|Burgundy|My Business/i, page.title);
  }
  const again = planSweepRepair(tables, new Map(), readRepairSeedBundle(path.join(root, "seed-data")));
  assert.deepEqual(again.websiteRepairItems, [], `second preview empty: ${again.websiteRepairItems.join(" | ")}`);
});

test("Doctor never overwrites a user-edited BPIC page", () => {
  const home = bpic.bpicSeededPage("wa-1", "Home", "home");
  const edited = home.oldBody.replace("Murphy beds and cabinetry, built for small rooms.", "Brendan edited this heading.");
  const tables = liveTables(edited);
  const plan = planSweepRepair(tables, new Map(), readRepairSeedBundle(path.join(root, "seed-data")));
  assert.ok(
    !plan.websiteRepairItems.some((i) => i.includes('"Home"') && i.includes("content is refreshed")),
    `edited Home not refreshed: ${plan.websiteRepairItems.join(" | ")}`
  );
  applyPlan(tables, plan);
  assert.equal(bodyOf(tables, "wa-1"), edited, "user edit preserved byte-for-byte");
});
