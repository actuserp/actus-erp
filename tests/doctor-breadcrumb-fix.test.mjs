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
const PAGE_COLS = [["Page"],["Slug"],["Status"],["Body"],["Preview token"],["Template"],["Updated"],["Site"],["Publish at"],["Unpublish at"],["Author"],["Category"],["Type"],["Entity","chip"]];
const SITE_COLS = [["Site"],["Entity"],["Domain"],["Status"],["Staging URL"]];
const ENTITY_COLS = [["Entity"],["Legal name"],["Tax ID"],["Base currency"],["Fiscal year-end"],["Invoice prefix"],["Bank accounts"],["Status","chip"]];
const page=(id,title,site,entity)=>[id,title,title.toLowerCase(),"Draft","{}","","","",site,"","","","","Page",entity];
function tables(){
 const t=new Map();
 t.set("users:entities",{cols:ENTITY_COLS,rows:new Map([
  ["ent2",["ent2","Entity 2","Business Process Improvement Consultant","","USD","December 31","BPIC-","","Active"]],
  ["ent6",["ent6","Entity 6","Actus ERP","","USD","December 31","ACT-","","Active"]],
  ["ent8",["ent8","Entity 8","Demo Company","","USD","December 31","DEMO-","","Demo"]]])});
 t.set("website:sites",{cols:SITE_COLS,rows:new Map([
  ["s1",["s1","Consulting site","Entity 1","","Draft",""]],
  ["s2",["s2","Actus ERP","Entity 1","","Draft",""]]])});
 t.set("website:pages",{cols:PAGE_COLS,rows:new Map([
  ["home",page("home","Home","Consulting site","Entity 1")],
  ["contact",page("contact","Contact","Consulting site","Entity 1")],
  ["wb-actus-home",page("wb-actus-home","Actus ERP home","Actus ERP","Entity 1")]])});
 return t;
}
test("stranded Entity 1 website fixture re-homes with exact preview items and idempotent second preview",()=>{
 const t=tables(); const plan=planSweepRepair(t,new Map());
 assert.ok(plan.websiteRepairItems.some(x=>x.includes('"Home"')&&x.includes("Business Process Improvement Consultant")));
 assert.ok(plan.websiteRepairItems.some(x=>x.includes('"Contact"')));
 assert.ok(plan.websiteRepairItems.some(x=>x.includes("Actus ERP home")&&x.includes("Actus ERP")));
 for(const u of plan.updates)t.get(u.dbKey).rows.set(u.id,u.cells);
 for(const i of plan.inserts)t.get(i.dbKey).rows.set(i.id,i.cells);
 const ent=(id)=>t.get("website:pages").rows.get(id)[14];
 assert.equal(ent("home"),"Entity 2"); assert.equal(ent("contact"),"Entity 2"); assert.equal(ent("wb-actus-home"),"Entity 6");
 const again=planSweepRepair(t,new Map());
 assert.equal(again.websitePagesRescoped,0); assert.deepEqual(again.websiteRepairItems,[]);
});
test("health doctor preview, named confirm, run, result counts",()=>{
 const h=read("src/app/health/page.tsx");
 assert.match(h,/<h2 id="doctor-heading">Doctor<\/h2>/);
 assert.match(h,/preview: true/); assert.match(h,/Run repair/);
 assert.match(h,/confirm\(\{\s*title: `Run doctor repair \$\{repair\.previewHash/); assert.doesNotMatch(h,/window\.confirm/);
 assert.match(h,/Last repair result/); assert.match(h,/second preview is empty/);
 assert.doesNotMatch(h,/never\s+migrates, seeds, or repairs/);
});
test("breadcrumbs clear custom tab and hidden Website module does not dump to CRM",()=>{
 const crm=read("src/app/erp/crm-app.js");
 assert.match(crm,/data-crumb-module/);
 assert.match(crm,/kind === "home"[\s\S]*state\.customTabId = null/);
 assert.match(crm,/state\.hiddenModuleKey = state\.module/);
 assert.match(crm,/state\.hiddenModuleKey !== state\.module/);
 assert.match(crm,/sameTab/);
});
test("TEST Experiment findable from global search to Constraints delete section",()=>{
 const crm=read("src/app/erp/crm-app.js");
 assert.match(crm,/Constraint experiments/);
 assert.match(crm,/\/constraints#experiments/);
 const page=read("src/app/constraints/page.tsx");
 assert.match(page,/Search experiments/); assert.match(page,/Delete experiment/);
});
