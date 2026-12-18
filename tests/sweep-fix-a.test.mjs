// Sweep fix batch A (Dec 13, 2026): findings 1/37, 2/23, 3, 24.
//
// 1. Constraints read the session default entity while the user was
//    working in Demo, so the funnel read zeros. The page now sends
//    the active entity pick and the server validates it.
// 2. A first record in an empty database stranded in Entity 1: title
//    and entity were separate cell saves that raced. Creation now
//    carries both in the first insert, and repair removes the exact
//    stranded TEST Alpha and TEST Beta research notes.
// 3. Add column crashed on crm:client-portal because isCrm treated
//    every crm:* key as a CRM record database. Only deals, contacts,
//    and companies are. The modal also guards repeat clicks.
// 24. Website builder new page created a blank row with a raw id
//    title, and a rename saved only the Puck body. Creation now
//    prompts for a name and writes title, slug, Draft, body, and
//    entity in one call; rename saves the title cell too.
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
const crmApp = read("src/app/erp/crm-app.js");

const { analyzeConstraintInput, EMPTY_INPUT, resolveConstraintEntity } = await import(
  "../src/lib/constraints.ts"
);
const { planSweepRepair } = await import("../src/lib/data-repair.ts");

// --- Finding 1/37: constraints entity ---------------------------------------

test("constraints entity: the active pick wins when the user may access it", () => {
  const session = { entities: ["Entity 2", "Entity 5", "Entity 8"], defaultEntity: "Entity 2" };
  assert.equal(resolveConstraintEntity(session, "Entity 8"), "Entity 8");
  assert.equal(resolveConstraintEntity(session, " Entity 5 "), "Entity 5");
});

test("constraints entity: an inaccessible or missing pick falls back to the default", () => {
  const session = { entities: ["Entity 2", "Entity 8"], defaultEntity: "Entity 2" };
  assert.equal(resolveConstraintEntity(session, "Entity 1"), "Entity 2");
  assert.equal(resolveConstraintEntity(session, null), "Entity 2");
  assert.equal(resolveConstraintEntity(session, ""), "Entity 2");
});

test("constraints funnel: zero data reads unknown, never good", () => {
  const a = analyzeConstraintInput(EMPTY_INPUT, "2026-12-13");
  assert.deepEqual(
    a.funnel.map((f) => f.health),
    ["unknown", "unknown", "unknown", "unknown", "unknown"]
  );
});

test("source: constraints page sends the switcher pick and the route validates it", () => {
  const page = read("src/app/constraints/page.tsx");
  assert.ok(page.includes('localStorage.getItem("actus-entity-choice")'));
  assert.ok(page.includes('"/api/constraints"'));
  const route = read("src/app/api/constraints/route.ts");
  assert.ok(route.includes("resolveConstraintEntity(session"));
  assert.ok(route.includes("analyzeConstraints(db, entity)"));
  assert.ok(!route.includes("analyzeConstraints(db, session.defaultEntity)"));
});

// --- Finding 2/23: creation entity and stranded test notes ------------------

function repairFixture() {
  const tables = new Map();
  tables.set("users:entities", {
    cols: [["Entity"], ["Legal name"], ["Status"]],
    rows: new Map([
      ["ent2", ["ent2", "Entity 2", "Business Process Improvement Consultant", "Active"]],
      ["ent8", ["ent8", "Entity 8", "Demo Company", "Demo"]],
    ]),
  });
  tables.set("projects:research-notes", {
    cols: [["Title"], ["Module"], ["Body"], ["Date"], ["Entity", "chip"]],
    rows: new Map([
      ["r-alpha", ["r-alpha", "TEST Alpha", "", "", "", "Entity 1"]],
      ["r-beta", ["r-beta", "TEST Beta", "", "", "", ""]],
      ["r-keep-demo", ["r-keep-demo", "TEST Alpha", "", "", "", "Entity 8"]],
      ["r-keep-bpic", ["r-keep-bpic", "TEST Beta", "", "", "", "Entity 2"]],
      ["r-real", ["r-real", "Real research", "", "", "", "Entity 2"]],
    ]),
  });
  return { tables, crm: new Map() };
}

test("repair: stranded TEST Alpha and TEST Beta in Entity 1 are removed, others kept", () => {
  const { tables, crm } = repairFixture();
  const plan = planSweepRepair(tables, crm);
  assert.equal(plan.strandedTestNotesRemoved, 2);
  assert.deepEqual(
    plan.deletes.filter((d) => d.dbKey === "projects:research-notes").map((d) => d.id).sort(),
    ["r-alpha", "r-beta"]
  );
  // Dry-run accuracy: planning never mutates the caller's tables, and
  // the orphan retag does not claim the deleted rows.
  assert.equal(tables.get("projects:research-notes").rows.size, 5);
  assert.ok(!plan.updates.some((u) => u.id === "r-alpha" || u.id === "r-beta"));
});

test("repair: a second run after applying the deletes is a no-op for test notes", () => {
  const { tables, crm } = repairFixture();
  const first = planSweepRepair(tables, crm);
  for (const d of first.deletes) tables.get(d.dbKey)?.rows.delete(d.id);
  const second = planSweepRepair(tables, crm);
  assert.equal(second.strandedTestNotesRemoved, 0);
  assert.equal(second.deletes.filter((d) => d.dbKey === "projects:research-notes").length, 0);
  // The same titles in Demo and Entity 2 survive both runs.
  const ids = [...tables.get("projects:research-notes").rows.keys()].sort();
  assert.deepEqual(ids, ["r-keep-bpic", "r-keep-demo", "r-real"]);
});

test("repair: test notes in a table with no Entity column are still removed", () => {
  const { tables, crm } = repairFixture();
  const notes = tables.get("projects:research-notes");
  notes.cols = notes.cols.filter((c) => c[0] !== "Entity");
  notes.rows = new Map([
    ["r-alpha", ["r-alpha", "TEST Alpha", "", "", ""]],
    ["r-real", ["r-real", "Real research", "", "", ""]],
  ]);
  const plan = planSweepRepair(tables, crm);
  assert.equal(plan.strandedTestNotesRemoved, 1);
  assert.deepEqual(plan.deletes.map((d) => d.id), ["r-alpha"]);
});

test("source: record creation carries title and active entity in one call", () => {
  assert.ok(crmApp.includes("api.createSeedRow(dbKey, { title: preset.title, entity: state.activeEntity })"));
  const route = read("src/app/api/seed-rows/route.ts");
  assert.ok(route.includes("cells[entityIdx + 1] = entity"));
  assert.ok(route.includes('parsed.key === "projects:research-notes"'));
  // An explicit research-notes tag governs visibility in Demo.
  assert.ok(crmApp.includes('dbKey === "projects:research-notes" && tag'));
});

// --- Finding 3: add column ----------------------------------------------------

test("source: isCrm names only the three CRM record databases", () => {
  assert.ok(
    crmApp.includes('return dbKey === "crm:deals" || dbKey === "crm:contacts" || dbKey === "crm:companies";')
  );
  assert.ok(!crmApp.includes('function isCrm(dbKey) { return typeof dbKey === "string" && dbKey.indexOf("crm:") === 0; }'));
  // Client portal is a seeded database, so add column takes the seed path.
  const seed = JSON.parse(read("seed-data/seed.json"));
  assert.ok(seed["crm:client-portal"], "crm:client-portal is a seed database");
  assert.ok(seed["website:tags"], "website:tags is a seed database");
});

test("source: add column guards repeat clicks and reports a clear error", () => {
  assert.ok(crmApp.includes("if (committing) return false;"));
  assert.ok(crmApp.includes('toast("Could not add the column. "'));
  assert.ok(crmApp.includes("formula: type === \"formula\" ? opts[0] : undefined"));
});

test("source: columns route is idempotent by column id and validates relation targets", () => {
  const route = read("src/app/api/columns/route.ts");
  assert.ok(route.includes("existing: true"));
  assert.ok(route.includes("ON CONFLICT (db_key, col_id) DO NOTHING"));
  assert.ok(route.includes("Choose which database this relation links to."));
});

// --- Finding 24: website builder ----------------------------------------------

test("source: new page prompts for a name and writes slug, Draft, body, and entity at once", () => {
  assert.ok(crmApp.includes('openModal("New page"'));
  assert.ok(crmApp.includes('fields: { Page: name, Slug: slug, Status: "Draft", Body: body, Site: activeWebsiteSiteName() }'));
  assert.ok(crmApp.includes("pages.rows.push(res.cells)"));
  assert.ok(!crmApp.includes('apiCall("/api/seed-rows", { dbKey: "website:pages" })'));
});

test("source: editor rename saves the Page title cell, and lists fall back without raw ids", () => {
  const editor = read("src/components/website/WebsiteEditor.tsx");
  assert.ok(editor.includes("savePageCell(pageId, TITLE_SEED_IDX, title)"));
  assert.ok(crmApp.includes('String(wbCell(sd, r, "Page") || "Untitled page")'));
  assert.ok(crmApp.includes('refreshSeedDb("website:pages")'));
  const route = read("src/app/api/seed-rows/route.ts");
  assert.ok(route.includes('parsed.key === "website:pages"'));
});
