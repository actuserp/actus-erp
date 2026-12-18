// Built-in-public copy removal (Dec 18, 2026): public copy sources
// carry benefit copy for small and mid-size businesses, and Doctor
// swaps exact seeded phrases in Actus drafts while preserving owner
// edits around them. Second plan names no further swap.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);
const { planSweepRepair, readRepairSeedBundle } = await import("../src/lib/data-repair.ts");
const site = await import("../src/lib/website/actus-site.ts");

const BANNED = /built in public|build in public|100-day build|one module a day|module per weekday/i;

test("public copy sources carry no built-in-public phrasing", () => {
  for (const file of [
    "src/app/page.tsx", "src/app/layout.tsx", "README.md",
    "src/components/website/block-components.tsx",
    "src/lib/website/actus-site.ts", "src/lib/website/actus-post-types.ts",
  ]) {
    assert.doesNotMatch(fs.readFileSync(path.join(root, file), "utf8"), BANNED, file);
  }
  const pages = JSON.stringify(site.ACTUS_SITE_PAGES.map((p) => site.actusSitePageData(p)));
  assert.doesNotMatch(pages, BANNED);
  assert.match(pages, /small and mid-size businesses/);
  const home = fs.readFileSync(path.join(root, "src/app/page.tsx"), "utf8");
  assert.match(home, /See where work gets stuck, then fix the constraint/);
  assert.doesNotMatch(home, /—|–/);
});

const PAGE_COLS = [["Page"],["Slug"],["Status"],["Body"],["Preview token"],["Template"],["Updated"],["Site"],["Publish at"],["Unpublish at"],["Author"],["Category"],["Type"],["Entity","chip"]];
const ENTITY_COLS = [["Entity"],["Legal name"],["Tax ID"],["Base currency"],["Fiscal year-end"],["Invoice prefix"],["Bank accounts"],["Status","chip"]];

test("Doctor swaps seeded phrases, preserves owner edit, second plan clean", () => {
  const body = JSON.stringify({
    root: { props: { title: "Blog" } },
    content: [{ type: "Text", props: { id: "Text-1", heading: "Build in public",
      text: "One module per weekday, January to May 2027. Owner note: our spring hiring plan stays exactly as written." } }],
    zones: {},
  });
  const tables = new Map();
  tables.set("users:entities", { cols: ENTITY_COLS, rows: new Map([
    ["ent-actus", ["ent-actus","Entity 6","Actus ERP","","USD","December 31","ACT-","","Active"]],
  ]) });
  tables.set("website:sites", { cols: [["Site"],["Entity"],["Domain"],["Status"],["Staging URL"]], rows: new Map([
    ["wb-site-actus", ["wb-site-actus","Actus ERP","Entity 6","","Draft",""]],
  ]) });
  tables.set("website:pages", { cols: PAGE_COLS, rows: new Map([
    ["wb-actus-blog", ["wb-actus-blog","Blog","blog","Draft",body,"","","","Actus ERP","","","","","Page","Entity 6"]],
  ]) });
  const bundle = readRepairSeedBundle(path.join(root, "seed-data"));
  const plan = planSweepRepair(tables, new Map(), bundle);
  assert.ok(plan.websiteRepairItems.some((i) => i.includes("drop built-in-public and local or service only positioning copy")),
    plan.websiteRepairItems.join(" | "));
  for (const u of plan.updates) tables.get(u.dbKey)?.rows.set(u.id, u.cells);
  for (const i of plan.inserts) tables.get(i.dbKey)?.rows.set(i.id, i.cells);
  for (const d of plan.deletes) tables.get(d.dbKey)?.rows.delete(d.id);
  const nextBody = tables.get("website:pages").rows.get("wb-actus-blog")[4];
  assert.doesNotMatch(nextBody, BANNED);
  assert.match(nextBody, /Owner note: our spring hiring plan stays exactly as written\./);
  assert.match(nextBody, /Constraint guides/);
  const plan2 = planSweepRepair(tables, new Map(), bundle);
  assert.equal(plan2.websiteRepairItems.some((i) => i.includes("built-in-public")), false,
    plan2.websiteRepairItems.join(" | "));
});
