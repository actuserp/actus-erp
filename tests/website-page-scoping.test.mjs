// Website page scoping and delete findability (Dec 14, 2026 live
// verify). The editor showed no pages in any business while the
// dashboard listed the Consulting site pages and a TEST page:
// template import and MCP creation wrote pages with a blank Entity
// cell (which reads as Entity 1, deleted on the live install), the
// dashboard counted every business, the editor list inherited the
// Pages table search, and the seeded Actus draft was scoped to
// Demo instead of the Actus ERP business. These tests pin one
// store, one scope, an idempotent Actus draft, and named delete
// confirmations on the dashboard row, the editor, and experiments.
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
const { planSweepRepair } = await import("../src/lib/data-repair.ts");
const seedMod = await import("../src/lib/seed.ts");
const builderServer = await import("../src/lib/website/builder-server.ts");

const PAGE_COLS = [["Page"], ["Slug"], ["Status"], ["Body"], ["Preview token"], ["Template"], ["Updated"], ["Site"], ["Publish at"], ["Unpublish at"], ["Author"], ["Category"], ["Type"], ["Entity", "chip"]];
const SITE_COLS = [["Site"], ["Entity"], ["Domain"], ["Status"], ["Staging URL"]];
const ENTITY_COLS = [["Entity"], ["Legal name"], ["Tax ID"], ["Base currency"], ["Fiscal year-end"], ["Invoice prefix"], ["Bank accounts"], ["Status", "chip"]];

function pageRow(id, title, slug, status, site, entity) {
  return [id, title, slug, status, "{}", "", "", "", site, "", "", "", "", "Page", entity];
}

function liveTables() {
  const tables = new Map();
  tables.set("users:entities", {
    cols: ENTITY_COLS,
    rows: new Map([
      ["ent2", ["ent2", "Entity 2", "Business Process Improvement Consultant", "", "USD", "December 31", "BPIC-", "", "Active"]],
      ["ent6", ["ent6", "Entity 6", "Actus ERP", "", "USD", "December 31", "ACT-", "", "Active"]],
      ["ent8", ["ent8", "Entity 8", "Demo Company", "", "USD", "December 31", "DEMO-", "", "Demo"]],
    ]),
  });
  tables.set("website:sites", {
    cols: SITE_COLS,
    rows: new Map([
      ["site-consulting", ["site-consulting", "Consulting site", "Entity 6", "", "Draft", ""]],
      ["wb-site-actus", ["wb-site-actus", "Actus ERP", "Entity 8", "", "Draft", ""]],
      ["wg1", ["wg1", "Main site", "Entity 8", "", "Published", ""]],
    ]),
  });
  tables.set("website:pages", {
    cols: PAGE_COLS,
    rows: new Map([
      // Dec 15, 2026 live shape: Home scoped to Actus ERP while
      // its Consulting site belongs to BPIC, invisible everywhere.
      ["p-home", pageRow("p-home", "Home", "home", "Published", "Consulting site", "Entity 6")],
      // The corrective pass mis-homed this one into Demo.
      ["p-contact", pageRow("p-contact", "Contact", "contact", "Draft", "Consulting site", "Entity 8")],
      ["p-test", pageRow("p-test", "TEST Page", "test-page", "Draft", "Consulting site", "")],
      // Seeded into Demo instead of the Actus ERP business.
      ["wb-actus-home", pageRow("wb-actus-home", "Actus ERP home", "actus-home", "Draft", "Actus ERP", "Entity 8")],
      // Already correct: Demo page and BPIC page stay put.
      ["p-demo", pageRow("p-demo", "Demo home", "demo-home", "Published", "Main site", "Entity 8")],
      ["p-bpic", pageRow("p-bpic", "Services", "services", "Draft", "Consulting site", "Entity 2")],
    ]),
  });
  return tables;
}

function applyPlan(tables, plan) {
  for (const u of plan.updates) tables.get(u.dbKey).rows.set(u.id, u.cells);
  for (const i of plan.inserts) tables.get(i.dbKey).rows.set(i.id, i.cells);
  for (const d of plan.deletes) tables.get(d.dbKey).rows.delete(d.id);
}

function entityOf(tables, dbKey, id) {
  const table = tables.get(dbKey);
  const idx = table.cols.findIndex((c) => c[0] === "Entity");
  return String(table.rows.get(id)[idx + 1] || "");
}

test("repair re-homes stranded pages to their owning business only", () => {
  const tables = liveTables();
  const plan = planSweepRepair(tables, new Map());
  applyPlan(tables, plan);
  assert.equal(entityOf(tables, "website:pages", "p-home"), "Entity 2", "BPIC Home lands in BPIC");
  assert.equal(entityOf(tables, "website:sites", "site-consulting"), "Entity 2", "Consulting site lands in BPIC");
  assert.ok(plan.websiteRepairItems.some((i) => i.includes('"Home"') && i.includes("Business Process Improvement Consultant")), "preview names Home moving to BPIC");
  assert.ok(plan.websiteRepairItems.some((i) => i.includes('"Contact"') && i.includes("Business Process Improvement Consultant")), "preview names Contact moving to BPIC");
  assert.equal(entityOf(tables, "website:pages", "p-contact"), "Entity 2");
  assert.equal(entityOf(tables, "website:pages", "p-test"), "Entity 2", "TEST Page is findable and deletable in its business");
  assert.equal(entityOf(tables, "website:pages", "wb-actus-home"), "Entity 6", "Actus draft opens in the Actus ERP business");
  assert.equal(entityOf(tables, "website:sites", "wb-site-actus"), "Entity 6");
  assert.equal(entityOf(tables, "website:pages", "p-demo"), "Entity 8", "Demo page untouched");
  assert.equal(entityOf(tables, "website:pages", "p-bpic"), "Entity 2", "correct page untouched");
  assert.ok(plan.websitePagesRescoped >= 5);
  // Idempotent: a second repair moves and inserts nothing.
  const again = planSweepRepair(tables, new Map());
  assert.equal(again.websitePagesRescoped, 0);
  assert.equal(again.updates.filter((u) => u.dbKey.startsWith("website:")).length, 0);
  assert.equal(again.inserts.filter((i) => i.dbKey.startsWith("website:")).length, 0);
});

test("repair inserts a missing Actus draft once, scoped to its owner", () => {
  const tables = liveTables();
  tables.get("website:pages").rows.delete("wb-actus-home");
  tables.get("website:sites").rows.delete("wb-site-actus");
  const seed = JSON.parse(read("seed-data/seed.json"));
  const bundle = {
    seed,
    crm: { deals: { records: [] }, contacts: { records: [] }, companies: { records: [] } },
    verticals: [],
    customColumns: { columns: {}, values: {} },
  };
  const plan = planSweepRepair(tables, new Map(), bundle);
  const pageInserts = plan.inserts.filter((i) => i.dbKey === "website:pages" && i.id === "wb-actus-home");
  assert.equal(pageInserts.length, 1, "exactly one Actus draft inserted");
  applyPlan(tables, plan);
  assert.equal(entityOf(tables, "website:pages", "wb-actus-home"), "Entity 6");
  assert.equal(entityOf(tables, "website:sites", "wb-site-actus"), "Entity 6");
  const again = planSweepRepair(tables, new Map(), bundle);
  assert.equal(again.inserts.filter((i) => i.id === "wb-actus-home").length, 0, "no duplicate on reinstall");
});

test("seed scopes the Actus draft to the Actus business when it exists", () => {
  const seed = JSON.parse(read("seed-data/seed.json"));
  // Public Demo-only install: the draft stays in Demo.
  assert.equal(seedMod.retagActusDraftRows(seed), "Entity 1");
  // Private install: the Actus ERP business owns it.
  seed["users:entities"].rows.push(["ent6", "Entity 6", "Actus ERP", "", "USD", "December 31", "ACT-", "", "Active"]);
  assert.equal(seedMod.retagActusDraftRows(seed), "Entity 6");
  const page = seed["website:pages"].rows.find((r) => r[0] === "wb-actus-home");
  assert.equal(page[page.length - 1], "Entity 6");
  const site = seed["website:sites"].rows.find((r) => r[0] === "wb-site-actus");
  assert.equal(site[2], "Entity 6");
});

// Minimal ActusDb fake over the seed-row tables createDraftPage uses.
function fakeDb(pageRows) {
  const rows = new Map(pageRows.map((r) => [r[0], r]));
  return {
    rows,
    prepare(sql) {
      return {
        async all(dbKey) {
          if (sql.includes("FROM seed_rows")) return [...rows.values()].map((cells) => ({ id: cells[0], cells: JSON.stringify(cells) }));
          return [];
        },
        async get() {
          if (sql.includes("FROM seed_dbs")) return { cols: JSON.stringify(PAGE_COLS) };
          if (sql.includes("MAX(position)")) return { m: rows.size };
          return undefined;
        },
        async run(...args) {
          if (sql.startsWith("INSERT INTO seed_rows")) rows.set(args[0], JSON.parse(args[1]));
          return { changes: 1 };
        },
      };
    },
    async exec() {},
  };
}

test("a page created in business A carries A and only A", async () => {
  const db = fakeDb([]);
  const created = await builderServer.createDraftPage(db, {
    title: "TEST Page",
    data: { root: { props: { title: "TEST Page" } }, content: [], zones: {} },
    entity: "Entity 2",
    siteName: "Consulting site",
    actor: "Tester",
  });
  const cells = db.rows.get(created.pageId);
  assert.equal(cells[cells.length - 1], "Entity 2");
  assert.notEqual(cells[cells.length - 1], "Entity 6");
  assert.notEqual(cells[cells.length - 1], "Entity 8");
});

test("Actus starter draft creation is idempotent per business", async () => {
  const db = fakeDb([]);
  const first = await builderServer.ensureActusStarterDraft(db, { entity: "Entity 6", actor: "Tester" });
  assert.equal(first.created, true);
  const second = await builderServer.ensureActusStarterDraft(db, { entity: "Entity 6", actor: "Tester" });
  assert.equal(second.created, false);
  assert.equal(second.pageId, first.pageId);
  assert.equal(db.rows.size, 1, "no duplicate draft on a repeat call");
  assert.equal(db.rows.get(first.pageId).at(-1), "Entity 6");
});

test("dashboard, editor list, and Pages table share one entity scope", () => {
  const crm = read("src/app/erp/crm-app.js");
  assert.match(crm, /function websiteVisibleRows\(dbKey, sd\)/);
  assert.match(crm, /var pageRows = websiteVisibleRows\("website:pages", pages\)/);
  assert.match(crm, /var rows = websiteVisibleRows\("website:pages", sd\)/);
  // The editor list no longer inherits the Pages table search.
  assert.doesNotMatch(crm, /seedVisibleRows\("website:pages", sd\)/);
  assert.match(crm, /No pages for ' \+ esc\(entityDisplayName\(state\.activeEntity\)\)/);
  // Editable in the owning business only.
  assert.match(crm, /That page belongs to /);
  assert.match(crm, /Switch businesses above to /);
  // Page creation paths stamp the owning business.
  assert.match(read("src/app/api/website/templates/route.ts"), /Entity: ownerEntity/);
  assert.match(read("src/lib/website.ts"), /pageCells\(page, entity\)/); // entity derived from the authorized grant (Batch 2 F04)
  assert.match(read("src/lib/website.ts"), /postCells\(post, entity\)/);
});

test("delete UI is reachable with a named confirmation everywhere", () => {
  const crm = read("src/app/erp/crm-app.js");
  // Dashboard row and editor list share the named delete binder.
  assert.match(crm, /function bindWebsitePageDeletes\(\)/);
  assert.match(crm, /Delete website page "' \+ label \+ '"\? It is removed from/);
  assert.ok((crm.match(/data-page-delete-label/g) || []).length >= 3, "dashboard row, editor row, and binder");
  assert.match(crm, /aria-label="Delete page ' \+ esc\(titleText\)/);
  assert.match(crm, /id="websiteEditorSearch"/);
  // Single-page editor toolbar delete names the page.
  const editor = read("src/components/website/WebsiteEditor.tsx");
  assert.match(editor, /Delete website page "\$\{title\}"/);
  assert.match(editor, /aria-label=\{`Delete page \$\{title\}`\}/);
  assert.match(editor, /\/api\/seed-rows\/delete/);
  // Constraints experiments: search, count, named delete.
  const constraints = read("src/app/constraints/page.tsx");
  assert.match(constraints, /aria-label="Search experiments"/);
  assert.match(constraints, /of \{analysis\.experiments\.length\} experiments/);
  assert.match(constraints, /Delete experiment "\$\{e\.title\}"/);
  assert.match(constraints, /aria-label=\{`Delete experiment \$\{e\.title\}`\}/);
  assert.match(constraints, /href="#experiments"/);
});
