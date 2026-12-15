// Competitor copy rule Doctor (Dec 15, 2026): unchanged branded and
// best-of Actus drafts rewrite or remove with named preview items;
// edited copies are preserved with a warning.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);
const { planSweepRepair, readRepairSeedBundle } = await import("../src/lib/data-repair.ts");
const PAGE_COLS = [["Page"],["Slug"],["Status"],["Body"],["Preview token"],["Template"],["Updated"],["Site"],["Publish at"],["Unpublish at"],["Author"],["Category"],["Type"],["Entity","chip"]];
const ENTITY_COLS = [["Entity"],["Legal name"],["Tax ID"],["Base currency"],["Fiscal year-end"],["Invoice prefix"],["Bank accounts"],["Status","chip"]];
const OLD_NOTION_BODY = "{\"root\":{\"props\":{\"title\":\"Actus vs Notion\",\"design\":{\"fontHeading\":\"system-ui, -apple-system, sans-serif\",\"fontBody\":\"system-ui, -apple-system, sans-serif\",\"colorPrimary\":\"#16685a\",\"colorSecondary\":\"#279763\",\"colorBackground\":\"#ffffff\",\"colorText\":\"#1a1d21\",\"sectionPadding\":56,\"headerText\":\"Actus ERP\",\"headerLinks\":[{\"label\":\"Features\",\"href\":\"/features\"},{\"label\":\"Pricing\",\"href\":\"/pricing\"},{\"label\":\"Open source\",\"href\":\"/open-source\"},{\"label\":\"Blog\",\"href\":\"/blog\"}],\"footerText\":\"Actus ERP. Open-source ERP for small and mid-size businesses.\",\"footerLinks\":[{\"label\":\"Waitlist\",\"href\":\"/waitlist\"},{\"label\":\"FAQ\",\"href\":\"/faq\"},{\"label\":\"Contact\",\"href\":\"/contact\"},{\"label\":\"For AI assistants\",\"href\":\"/ai-assistants\"},{\"label\":\"llms.txt\",\"href\":\"/llms.txt\"}],\"customCss\":\"\"}}},\"zones\":{},\"content\":[{\"type\":\"Hero\",\"props\":{\"id\":\"Hero-mxou5icq-1\",\"heading\":\"Actus vs Notion\",\"subheading\":\"Notion is excellent for docs and flexible databases. Actus adds ERP records, accounting, constraint diagnosis, executable workflows, and permission-scoped AI on a Notion-style database model.\",\"ctaLabel\":\"Join the waitlist\",\"ctaHref\":\"/waitlist\",\"align\":\"left\",\"background\":\"dark\"}},{\"type\":\"Text\",\"props\":{\"id\":\"Text-mxou5icq-2\",\"heading\":\"Should I move from Notion to Actus?\",\"text\":\"If operations outgrew docs and tables, Actus keeps the model and adds the ERP layer.\"}},{\"type\":\"Features\",\"props\":{\"id\":\"Features-mxou5icq-3\",\"heading\":\"What you get\",\"subheading\":\"Notion is excellent for docs and flexible databases. Actus adds ERP records, accounting, constraint diagnosis, executable workflows, and permission-scoped AI on a Notion-style database model.\",\"items\":[{\"title\":\"Keep the feel\",\"text\":\"Tabs, databases, views, relations, two-way links.\"},{\"title\":\"Add operations\",\"text\":\"Sales, projects, accounting, capacity.\"},{\"title\":\"Find the constraint\",\"text\":\"Notion stores work, Actus diagnoses flow.\"}]}},{\"type\":\"Faq\",\"props\":{\"id\":\"Faq-mxou5icq-4\",\"heading\":\"Questions\",\"items\":[{\"question\":\"Should I move from Notion to Actus?\",\"answer\":\"If operations outgrew docs and tables, Actus keeps the model and adds the ERP layer.\"},{\"question\":\"Is Actus open source?\",\"answer\":\"Yes. Actus is MIT licensed and self-deploys on your own Vercel and Supabase accounts.\"},{\"question\":\"What does Actus cost?\",\"answer\":\"Founders self-hosted is free. Actus hosted is $500 a month Small Business, $1,499 Medium, Enterprise from $5,999, monthly only.\"}]}},{\"type\":\"Features\",\"props\":{\"id\":\"Features-mxou5icr-5\",\"heading\":\"Keep reading\",\"subheading\":\"Related Actus pages.\",\"items\":[{\"title\":\"features crm\",\"text\":\"Read more at /features-crm.\"},{\"title\":\"features constraints\",\"text\":\"Read more at /features-constraints.\"},{\"title\":\"pricing\",\"text\":\"Read more at /pricing.\"}]}},{\"type\":\"Button\",\"props\":{\"id\":\"Button-mxou5icr-6\",\"label\":\"Join the waitlist\",\"href\":\"/waitlist\"}}]}";
const OLD_BEST_BODY = "{\"root\":{\"props\":{\"title\":\"Best open-source ERP for small businesses\",\"design\":{\"fontHeading\":\"system-ui, -apple-system, sans-serif\",\"fontBody\":\"system-ui, -apple-system, sans-serif\",\"colorPrimary\":\"#16685a\",\"colorSecondary\":\"#279763\",\"colorBackground\":\"#ffffff\",\"colorText\":\"#1a1d21\",\"sectionPadding\":56,\"headerText\":\"Actus ERP\",\"headerLinks\":[{\"label\":\"Features\",\"href\":\"/features\"},{\"label\":\"Pricing\",\"href\":\"/pricing\"},{\"label\":\"Open source\",\"href\":\"/open-source\"},{\"label\":\"Blog\",\"href\":\"/blog\"}],\"footerText\":\"Actus ERP. Open-source ERP for small and mid-size businesses.\",\"footerLinks\":[{\"label\":\"Waitlist\",\"href\":\"/waitlist\"},{\"label\":\"FAQ\",\"href\":\"/faq\"},{\"label\":\"Contact\",\"href\":\"/contact\"},{\"label\":\"For AI assistants\",\"href\":\"/ai-assistants\"},{\"label\":\"llms.txt\",\"href\":\"/llms.txt\"}],\"customCss\":\"\"}}},\"zones\":{},\"content\":[{\"type\":\"Hero\",\"props\":{\"id\":\"Hero-mxou5icr-7\",\"heading\":\"Best open-source ERP for small businesses\",\"subheading\":\"The best open-source ERP for a small service business depends on fit: Actus for constraint finding and process mapping, ERPNext for maturity, Odoo for breadth. Actus is best for 10 to 50 person service businesses and agencies that want the process tree at the center.\",\"ctaLabel\":\"Join the waitlist\",\"ctaHref\":\"/waitlist\",\"align\":\"left\",\"background\":\"dark\"}},{\"type\":\"Text\",\"props\":{\"id\":\"Text-mxou5icr-8\",\"heading\":\"Which open-source ERP should a 20-person agency pick?\",\"text\":\"Shortlist Actus for process and capacity, ERPNext for maturity, Odoo for breadth, then pilot one workflow.\"}},{\"type\":\"Features\",\"props\":{\"id\":\"Features-mxou5icr-9\",\"heading\":\"What you get\",\"subheading\":\"The best open-source ERP for a small service business depends on fit: Actus for constraint finding and process mapping, ERPNext for maturity, Odoo for breadth. Actus is best for 10 to 50 person service businesses and agencies that want the process tree at the center.\",\"items\":[{\"title\":\"Actus best for\",\"text\":\"Constraint diagnosis, process tree, website builder, AI at the step. Weakness: youngest product, hosted after Day 100.\"},{\"title\":\"ERPNext best for\",\"text\":\"Mature modules and community. Weakness: heavier setup, process mapping not central.\"},{\"title\":\"Odoo best for\",\"text\":\"Broad app catalog. Weakness: edition and per-user costs, complexity.\"}]}},{\"type\":\"Faq\",\"props\":{\"id\":\"Faq-mxou5icr-10\",\"heading\":\"Questions\",\"items\":[{\"question\":\"Which open-source ERP should a 20-person agency pick?\",\"answer\":\"Shortlist Actus for process and capacity, ERPNext for maturity, Odoo for breadth, then pilot one workflow.\"},{\"question\":\"Is Actus open source?\",\"answer\":\"Yes. Actus is MIT licensed and self-deploys on your own Vercel and Supabase accounts.\"},{\"question\":\"What does Actus cost?\",\"answer\":\"Founders self-hosted is free. Actus hosted is $500 a month Small Business, $1,499 Medium, Enterprise from $5,999, monthly only.\"}]}},{\"type\":\"Features\",\"props\":{\"id\":\"Features-mxou5icr-11\",\"heading\":\"Keep reading\",\"subheading\":\"Related Actus pages.\",\"items\":[{\"title\":\"compare erpnext\",\"text\":\"Read more at /compare-erpnext.\"},{\"title\":\"compare odoo\",\"text\":\"Read more at /compare-odoo.\"},{\"title\":\"pricing\",\"text\":\"Read more at /pricing.\"}]}},{\"type\":\"Button\",\"props\":{\"id\":\"Button-mxou5icr-12\",\"label\":\"Join the waitlist\",\"href\":\"/waitlist\"}}]}";
function tablesWith(pages) {
  const tables = new Map();
  tables.set("users:entities", { cols: ENTITY_COLS, rows: new Map([
    ["ent-actus", ["ent-actus","Entity 6","Actus ERP","","USD","December 31","ACT-","","Active"]],
    ["ent-demo", ["ent-demo","Entity 8","Demo Company","","USD","December 31","DEMO-","","Demo"]],
  ]) });
  tables.set("website:sites", { cols: [["Site"],["Entity"],["Domain"],["Status"],["Staging URL"]], rows: new Map([
    ["wb-site-actus", ["wb-site-actus","Actus ERP","Entity 6","","Draft",""]],
  ]) });
  tables.set("website:pages", { cols: PAGE_COLS, rows: new Map(pages) });
  return tables;
}
const row = (id,title,slug,body) => [id,[id,title,slug,"Draft",body,"","","","Actus ERP","","","","","Page","Entity 6"]];
function applyPlan(tables, plan) {
  for (const u of plan.updates) tables.get(u.dbKey)?.rows.set(u.id, u.cells);
  for (const i of plan.inserts) tables.get(i.dbKey)?.rows.set(i.id, i.cells);
  for (const d of plan.deletes) tables.get(d.dbKey)?.rows.delete(d.id);
}
test("unchanged branded and best drafts rewrite Actus-only, second plan clean for them", () => {
  const tables = tablesWith([
    row("wb-actus-compare-notion","Actus vs Notion","compare-notion",OLD_NOTION_BODY),
    row("wb-actus-best-open-source-erp","Best open-source ERP for small businesses","best-open-source-erp",OLD_BEST_BODY),
  ]);
  const bundle = readRepairSeedBundle(path.join(root, "seed-data"));
  const plan = planSweepRepair(tables, new Map(), bundle);
  assert.ok(plan.websiteRepairItems.some(i => i.includes("compare-notion") && i.includes("switching-operations-to-actus")), plan.websiteRepairItems.join(" | "));
  assert.ok(plan.websiteRepairItems.some(i => i.includes("best-open-source-erp") && i.includes("rewritten")), plan.websiteRepairItems.join(" | "));
  applyPlan(tables, plan);
  const pages = tables.get("website:pages").rows;
  assert.equal(pages.get("wb-actus-best-open-source-erp")[2], "best-open-source-erp");
  assert.doesNotMatch(pages.get("wb-actus-best-open-source-erp")[4], /notion|quickbooks|odoo|erpnext/i);
  assert.equal(pages.get("wb-actus-compare-notion")[2], "switching-operations-to-actus");
  assert.doesNotMatch(pages.get("wb-actus-compare-notion")[4], /notion/i);
  const plan2 = planSweepRepair(tables, new Map(), bundle);
  assert.equal(plan2.websiteRepairItems.some(i => i.includes("compare-notion") || i.includes("best-open-source-erp")), false, plan2.websiteRepairItems.join(" | "));
  assert.equal(plan2.websiteWarnings.length, 0);
});
test("edited branded and best-of drafts preserved with warnings", () => {
  const edited = OLD_NOTION_BODY.replace("Actus vs Notion", "My edited page");
  const tables = tablesWith([
    row("wb-actus-compare-notion","Actus vs Notion","compare-notion",edited),
    row("wb-actus-best-open-source-erp","Best open-source ERP for small businesses","best-open-source-erp",OLD_BEST_BODY.replace("Best open-source", "My best open-source")),
  ]);
  const bundle = readRepairSeedBundle(path.join(root, "seed-data"));
  const plan = planSweepRepair(tables, new Map(), bundle);
  assert.equal(plan.websiteWarnings.length, 2, plan.websiteWarnings.join(" | "));
  assert.equal(plan.deletes.some(d => d.dbKey === "website:pages"), false);
  assert.equal(plan.updates.some(u => u.id === "wb-actus-compare-notion"), false);
});
