import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);
const {actusStarterPage} = await import("../src/lib/website/builder.ts");
const {applyConversion, planConversion} = await import("../src/lib/website/site-conversion.ts");
const {resolveStagingPage} = await import("../src/lib/website/staging.ts");
const {applyTemplateBinding, validatePuckData} = await import("../src/lib/website/puck-data.ts");
const {ACTUS_POST_TYPES,templateBody} = await import("../src/lib/website/actus-post-types.ts");
const {legacySections} = await import("../src/lib/website/legacy-home.ts");

const site = {id:"wb-site-actus",name:"Actus ERP",entity:"Entity 6"};
const row = {id:"wb-actus-home",site:site.id,entity:site.entity,slug:"/actus-home/",status:"Draft",title:"Home"};
const plan = rows => planConversion(rows,site.id,{homeStarter:actusStarterPage()});

test("root and explicit staging route select the same owner draft with competing homepages",()=>{
  for(const slug of ["home","","actus-home"]) {
    const pages = [{...row,id:"earlier",slug},row];
    for(const path of [[],["actus-home"]]) {
      assert.equal(resolveStagingPage([site],pages,site.id,path,[site.entity]).page.id,row.id);
      assert.equal(resolveStagingPage([site],pages,site.id,path,["Entity 1"]),null);
    }
  }
  const published = {...row,id:"public",slug:"",status:"Published"};
  assert.equal(resolveStagingPage([site],[row,published],site.id,[],null).page.id,"public");
});

test("legacy draft survives serialization, template binding, and a second repair",()=>{
  const prior = actusStarterPage();
  prior.content.splice(2,3,...legacySections.map((block,i)=>({type:block.type,props:{id:"old-"+i,...block.props}})));
  prior.content[0].props.secondaryLabel="Take the tour (1 min)";
  prior.content[0].props.secondaryTargetBlockId="removed";
  prior.content[1].props.items=[];
  const pages = [{...row,body:JSON.stringify(prior)}];
  const first = plan(pages);
  assert.equal(first.changes.length,1);
  assert.equal(first.rollback[0].body,pages[0].body);
  const repaired = applyConversion(pages,first);
  assert.equal(repaired[0].status,"Draft");
  assert.deepEqual(plan(repaired).changes,[]);
  const template = validatePuckData(JSON.parse(templateBody(ACTUS_POST_TYPES[0],"single")));
  const bound = applyTemplateBinding(validatePuckData(JSON.parse(repaired[0].body)),template);
  const [hero,tour] = bound.content;
  assert.equal(hero.props.secondaryLabel,"Take the tour (1 min)");
  assert.equal(hero.props.secondaryTargetBlockId,tour.props.id);
  assert.equal(tour.props.items.length,7);
  assert.deepEqual(bound.content.slice(2).map(b=>b.props.presentation),["timeline","directory","actions"]);
  assert.deepEqual(plan([{...pages[0],status:"Published"}]).changes,[]);
  prior.content[2].props.subheading="Written by the owner";
  const customized = plan([{...row,body:JSON.stringify(prior)}]);
  assert.equal(JSON.parse(customized.changes[0].nextBody).content[2].props.subheading,"Written by the owner");
});

test("ambiguous custom tours stay in review and owner links survive",()=>{
  const custom = actusStarterPage();
  custom.content[1].props.id="custom-tour";
  custom.content[1].props.items=[];
  const review = plan([{...row,body:JSON.stringify(custom)}]);
  assert.equal(review.changes.length,0);
  assert.match(review.quarantined[0].reason,/custom tour/);
  const page = actusStarterPage();
  page.content.unshift({type:"Header",props:{id:"brand",logoText:"Own company",links:[{label:"Shop",href:"/shop"}]}});
  const converted = plan([{...row,body:JSON.stringify(page)}]);
  assert.equal(JSON.parse(converted.changes[0].nextBody).content[0].props.logoText,"Own company");
});
