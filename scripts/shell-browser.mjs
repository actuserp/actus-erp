// Host only the shared shell and synthetic route bodies. No application
// server, real cookies, tenant rows, or outbound network are used here.
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { shellRouteMatrix } from "../src/lib/route-inventory.ts";

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.ACTUS_PLAYWRIGHT_CORE || "playwright-core");
const read = file => fs.readFileSync(file, "utf8");
const json = key => JSON.parse(read("seed-data/"+key+".json"));
const out = process.env.ACTUS_PROOF_DIR || "shell-proof";
fs.mkdirSync(out,{recursive:true});
const markup = ts.transpileModule(read("src/app/erp/ErpShell.tsx"), {
  compilerOptions: {jsx:ts.JsxEmit.ReactJSX, module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
}).outputText;
const source = {};
new Function("exports","require",markup)(source,name=>name.endsWith("/ChatWidget")?{default:()=>null}:require(name));
const shell = renderToStaticMarkup(React.createElement(source.default,{versionLabel:"Fixture only"}));
const session = {name:"Fixture Admin",userId:"fixture",role:"Admin",email:"fixture@example.test",entities:["Entity 1","Entity 2"],defaultEntity:"Entity 1"};
const dbs = json("crm");
for (const d of Object.values(dbs)) d.records = [];
const seed = Object.fromEntries(Object.entries(json("seed")).map(([k,v])=>[k,{cols:v.cols,rows:[]}]));
seed["users:users"].rows = [["fixture",session.name,"Admin","","Active",0,session.email],["viewer","Fixture Viewer","Viewer","","Active",0,"viewer@example.test"]];
seed["users:entities"].rows = session.entities.map((id,i)=>["e"+i,id,i?"South Workshop":"North Workshop","","USD","","","","Active"]);
seed["users:entity-access"].rows = [["a",session.name,"Entity 1, Entity 2","Entity 1"]];
seed["purchasing:purchase-orders"].rows = [["po1","PO-482","","100","Ordered","2026-12-29","Entity 1"]];
const base = {dbs,seed,modules:json("modules"),subpages:json("subpages"),icons:json("icons"),crmRel:json("crm-rel"),owners:[session.name],stages:json("stages"),stageColors:json("stage-colors"),maps:{}};
seed["workflows:workflows"].rows = [["flow1","Quote to cash","Manual",0,"Active","","","Entity 1"]];
seed["workflows:process-maps"].rows = [
  ["map1","Quote to cash",16,"","","Entity 1"], ["map2","Independent map",0,"","","Entity 1"]
];
base.customValues = {"workflows:workflows": {map: {flow1:"map1"}}};
dbs.deals.records = ["Won","Lost"].map((stage,i)=>({
  id:"fixture-"+i,name:"Fixture "+stage,stage,value:100,entity:"Entity 1",next:"2026-12-10"
}));
const browser = await chromium.launch({executablePath:process.env.ACTUS_CHROME,headless:true});
const files = {
  "/src/app/erp/crm-app.js":"src/app/erp/crm-app.js",
  "/src/app/erp/map-router":"src/app/erp/map-router.js",
  "/src/app/erp/stock-panel":"src/app/erp/stock-panel.js",
  "/src/lib/workflow-graph.js":"src/lib/workflow-graph.js",
  "/src/lib/preview-policy.js":"src/lib/preview-policy.js",
  "/src/lib/nav-rules.js":"src/lib/nav-rules.js",
};
const js = Object.fromEntries(Object.entries(files).map(([url,file])=>[url,read(file).replace('from "@supabase/supabase-js"','from "/stub.js"')]));
js["/stub.js"]="export function createClient(){throw Error('Network disabled in fixture')}";
const html = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0}'+read("src/app/erp/crm.css")+'</style></head><body>'+shell+
  '<script type="module">import {initCrmApp} from "/src/app/erp/crm-app.js";const p=new URLSearchParams(location.search);'+
  'const user='+JSON.stringify(session)+';if(p.get("role")==="viewer"){user.role="Viewer";user.name="Fixture Viewer";user.userId="viewer";user.email="viewer@example.test"}'+
  'const key=p.get("shell"); initCrmApp('+JSON.stringify(base).replaceAll("<","\\u003c")+',user,key==="erp"?{}:{externalPage:key});window.fixtureReady=true;</script></body></html>';
const results=[];
try {
  const page=await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors=[];
  const mapWrites=[];
  page.on("request",request=>{
    if(new URL(request.url()).pathname==="/api/maps" && request.method()!=="GET") mapWrites.push(request.method());
  });
  page.on("pageerror",e=>{errors.push(e.message);console.error(e.stack?.slice(0,380))});
  await page.route("**/*",async route=>{
    const url=new URL(route.request().url());
    if(url.origin!=="http://fixture.invalid")return route.abort();
    if(route.request().isNavigationRequest()) return route.fulfill({contentType:"text/html",body:html});
    if(js[url.pathname])return route.fulfill({contentType:"application/javascript",body:js[url.pathname]});
    if(url.pathname==="/api/purchase-stock")return route.fulfill({json:{
      orders:[{id:"po1",label:"PO-482",status:"Ordered",cents:10000}],
      items:[{id:"i1",label:"Birch panels"}],locations:[{id:"l1",label:"Main workshop"}],balances:[],entries:[]
    }});
    return route.fulfill({json:{ok:true}});
  });
  const visit=async (route,key,role="admin")=>{
    await page.goto("http://fixture.invalid"+route+"?shell="+key+"&role="+role+(key==="erp"?"#/purchasing/purchase-orders":""));
    await page.waitForFunction(()=>window.fixtureReady);
  };
  await page.setViewportSize({width:390,height:844});
  await visit("/erp","erp");
  await page.locator("#menuBtn").click();
  await page.locator('#moduleNav [data-module="crm"]').click();
  assert.ok(await page.locator("#subBack:focus").count());
  for (const key of ["Shift+Tab","Tab"]) {
    await page.keyboard.press(key);
    assert.ok(await page.locator("#subSidebar :focus").count(),key);
  }
  await page.screenshot({animations:"disabled",path:path.join(out,"fixture-drawer.png")});
  await page.keyboard.press("Escape");
  assert.ok(await page.locator("#menuBtn:focus").count());
  await page.setViewportSize({width:1440,height:960});
  await page.locator('#moduleNav [data-module="crm"]').click();
  await page.locator("#groupFilter").selectOption("Won");
  for (const name of ["Board","Calendar","Table"]) {
    await page.getByRole("button",{name,exact:true}).click();
    assert.equal(await page.locator("#groupFilter").inputValue(),"Won");
    assert.ok(await page.locator("#clearGroupFilter").isVisible());
    if (name==="Board") {
      assert.ok(await page.getByText("Fixture Won",{exact:true}).isVisible());
      assert.equal(await page.getByText("Fixture Lost",{exact:true}).count(),0);
      await page.screenshot({path:path.join(out,"fixture-filter.png")});
    }
  }
  await page.locator("#clearGroupFilter").click();
  assert.equal(await page.locator("#groupFilter").inputValue(),"all");
  assert.ok(await page.getByText("Fixture Lost",{exact:true}).isVisible());
  // Exercise the editor route in the shell without loading the external editor.
  await page.goto("http://fixture.invalid/erp?shell=erp#/website/editor/fixture-page");
  await page.locator("#app.editor-open").waitFor();
  await page.locator('#subSidebar [data-sub="website:website-editor"]').waitFor();
  await page.locator(".main").evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)));
  assert.ok(await page.locator("#subSidebar").isVisible());
  const bounds=await page.locator("#subSidebar").boundingBox();
  assert.ok((await page.locator(".main").boundingBox()).x>=bounds.x+bounds.width-1);
  await page.goto("http://fixture.invalid/erp?shell=erp#/workflows/process-maps");
  await page.locator(".ptree-root").waitFor();
  assert.match(await page.locator(".ptree-root").innerText(),/2 branches.*1 linked workflow/);
  await page.screenshot({animations:"disabled",path:path.join(out,"fixture-tree.png")});
  await page.locator('[data-sub="workflows:workflows"]').click();
  // The workflow page is the builder: no button to open it, the
  // full builder (with its explicit Place steps action) is in place.
  assert.equal(await page.getByRole("button",{name:"Open builder canvas"}).count(),0);
  await page.locator("#wfBuilderHost #mapCanvas").waitFor();
  await page.locator("#mapPlaceStepsBtn").waitFor();
  await page.reload();
  await page.locator("#mapPlaceStepsBtn").waitFor();
  await page.screenshot({animations:"disabled",path:path.join(out,"fixture-canvas.png")});
  await page.locator("#mapPlaceStepsBtn").click();
  assert.match(await page.locator(".map-dirty").innerText(),/Unsaved/);
  assert.deepEqual(mapWrites,[]);
  for(const viewport of [1440,390]){
    await page.setViewportSize({width:viewport,height:960});
    await visit("/erp","erp");
    await page.waitForTimeout(400);
    if (!await page.locator(".stock-panel").evaluate(e=>e.open)) await page.locator(".stock-panel summary").click();
    await page.waitForSelector(".stock-panel form",{state:"attached"});
    await page.locator(".stock-panel form").waitFor({state:"visible"});
    await page.waitForTimeout(400);
    if (viewport===390) await page.locator(".stock-panel").evaluate(e=>e.scrollIntoView({block:"start"}));
    await page.waitForTimeout(300);
    await page.screenshot({path:path.join(out,"fixture-"+viewport+".png")});
  }
  // Each route uses its actual externalPage key. The surrounding content
  // is an isolated shell fixture, not a live authenticated route.
  const check=async (cell)=>{
    const observation=await page.evaluate(()=>{
      const count=s=>document.querySelectorAll(s).length;
      const search=document.querySelector("#topSearch input");
      search?.focus();
      const controls=Array.from(document.querySelectorAll("#pageBackBtn,#menuBtn,#topSearch input")).filter(c=>c.getClientRects().length);
      const bounds=controls.map(c=>c.getBoundingClientRect());
      return {counts:["#sidebar","#entitySwitcher","#moduleNav","#subSidebar","#pageBackBtn","#topSearch","#topSearch input"].map(count),
        crm:document.body.textContent.includes("Your 3"),
        focus:document.activeElement===search,
        clipped:bounds.some(r=>r.right>innerWidth+1 || r.left < -1),
        overlap:bounds.some((a,i)=>bounds.slice(i+1).some(b=>a.left<b.right && a.right>b.left && a.top<b.bottom && a.bottom>b.top)),
        modules:count("#moduleNav [data-module]")};
    });
    assert.deepEqual(observation.counts,[1,1,1,1,1,1,1],JSON.stringify([cell,observation]));
    assert.ok(!observation.crm && !observation.clipped && !observation.overlap && observation.focus && observation.modules>0,JSON.stringify([cell,observation]));
    results.push({route:cell.route,width:cell.viewport,state:cell.state});
  };
  const matrix = shellRouteMatrix();
  for (const cell of matrix.filter(c=>c.state==="deep-link")) {
    const {route,shellKey,viewport}=cell;
    await page.setViewportSize({width:viewport,height:960});
    await visit(route,shellKey);
    await check(cell);
    for(const state of ["loading","error"]) {
      await page.evaluate(state=>{
        const node = document.getElementById("pageInner");
        node.replaceChildren(Object.assign(document.createElement("p"),{textContent:state==="loading"?"Loading fixture…":"Fixture service unavailable"}));
      },state);
      await check({...cell,state});
    }
    await page.reload();
    await page.waitForFunction(()=>window.fixtureReady);
    await check({...cell,state:"reload"});
    const reloaded = shellKey==="erp"?null:page.waitForEvent("load");
    await page.evaluate(()=>{
      document.getElementById("entityMenuBtn").click();
      const option=document.querySelector('[data-entity-pick="Entity 2"]');
      if (!option) throw Error("Fixture entity picker missing South");
      option.click();
    });
    if(reloaded) await reloaded;
    await page.waitForFunction(()=>window.fixtureReady);
    assert.equal(await page.evaluate(()=>localStorage.getItem("actus-entity-choice")),"Entity 2");
    await check({...cell,state:"entity-switch"});
    await visit(route,shellKey,"viewer");
    await check({...cell,state:"role-change"});
    await page.goBack();
    await page.waitForFunction(()=>window.fixtureReady);
    await check({...cell,state:"back"});
    await page.evaluate(()=>localStorage.clear());
  }
  assert.equal(results.length,matrix.length);
  fs.writeFileSync(path.join(out,"shell-matrix.json"),JSON.stringify(results,null,2));
  console.log("Fixture shell checks passed:",results.length);
  assert.deepEqual(errors,[]);
} finally {await browser.close()}
