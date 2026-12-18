import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const { actusStarterPage } = await import("../src/lib/website/builder.ts");
const { refreshActusHome, homeNeedsRefresh } = await import("../src/lib/website/site-conversion.ts");
const { applyDataRepair, RepairPreviewChanged } = await import("../src/lib/data-repair.ts");
const { runSavedSearch } = await import("../src/lib/saved-search.ts");

function oldDraft() {
  const data = actusStarterPage();
  data.content = data.content.filter(b => b.type !== "ProductTour");
  Object.assign(data.root.props.design, { colorPrimary: "#1d4ed8", colorText: "#1a1d21", colorSecondary: "#0f766e",
    fontBody: "system-ui, -apple-system, sans-serif", fontHeading: "system-ui", customCss: ".my-brand {color:green}" });
  Object.assign(data.content[0].props, {heading: "Open source ERP for small business, run from one process tree.",
    subheading: "Keep my paragraph", align: "left", background: "dark", width: "narrow", ctaLabel: "Join the waitlist", ctaHref: "/"});
  return data;
}

test("starter identities repeat and a refresh preserves owner overrides", () => {
  const starter = actusStarterPage();
  assert.deepEqual(starter, actusStarterPage());
  const old = oldDraft();
  old.content[0].props.heading = "My own heading";
  old.root.props.design.colorText = "#123456";
  const next = refreshActusHome(old, starter);
  assert.equal(next.content[0].props.heading, "My own heading");
  assert.equal(next.content[0].props.subheading, "Keep my paragraph");
  assert.equal(next.root.props.design.colorText, "#123456");
  assert.equal(next.content[1].type, "ProductTour");
  assert.equal(homeNeedsRefresh(next), false);
  assert.deepEqual(next, refreshActusHome(next, starter));
});

test("Doctor confirms once across four businesses without changing the launch plan", async t => {
  const found = await findLivePostgres();
  if (!found) return t.skip("needs PostgreSQL");
  const {admin, url} = found;
  const scratch = await setupMigratedScratchDb(admin, url, "actus_tabfix", () => {});
  t.after(async () => {
    await admin.query('DROP DATABASE IF EXISTS "' + scratch.dbName + '" WITH (FORCE)');
    await admin.end();
  });
  process.env.DATABASE_URL = scratch.url;
  const { getDb } = await import("../src/lib/db.ts");
  const db = getDb();
  const {seedDatabase} = await import("../src/lib/seed.ts");
  await seedDatabase(db);
  const put = (key, row) => db.prepare("INSERT INTO seed_rows (db_key,id,cells,position) VALUES (?,?,?,1) ON CONFLICT (db_key,id) DO UPDATE SET cells=excluded.cells").run(key,row[0],JSON.stringify(row));
  await db.prepare("DELETE FROM seed_rows WHERE db_key='users:entities'").run();
  for (const [num, name] of [[2,"BPIC"],[5,"Murphy Bed Plans"],[6,"Actus ERP"],[8,"Demo Company"]]) {
    await put("users:entities", ["ent"+num, "Entity "+num, name,"","USD","","","",num === 8 ? "Demo":"Active"]);
  }
  const tag = "Entity 6";
  for (let i=0; i<6; i++) await put("projects:projects", ["launch"+i,"Phase "+i,"","Planning","2027-01-31","","",500,tag]);
  for (const label of ["Project","Instructions"]) {
    await db.prepare("INSERT INTO custom_cols (db_key,col_id,label,type,multi,position) VALUES ('projects:tasks',?,?, 'text',0,20)").run("launch"+label, label);
  }
  for (let i=0; i<50; i++) {
    await put("projects:tasks", ["todo"+i,"Next step "+i,"Planning","2027-01-15","High","Owner",tag]);
    for (const label of ["Project","Instructions"]) await db.prepare("INSERT INTO custom_values (db_key,col_id,row_id,value) VALUES ('projects:tasks',?,?,?)").run("launch"+label,"todo"+i,JSON.stringify(label+i));
  }
  const snapshot = async () => JSON.stringify(await Promise.all([
    db.prepare("SELECT * FROM seed_rows WHERE db_key IN ('projects:projects','projects:tasks') AND cells LIKE '%Entity 6%' ORDER BY id").all(),
    db.prepare("SELECT * FROM custom_cols WHERE db_key='projects:tasks' AND col_id LIKE 'launch%' ORDER BY col_id").all(),
    db.prepare("SELECT * FROM custom_values WHERE db_key='projects:tasks' AND row_id LIKE 'todo%' ORDER BY col_id,row_id").all()
  ]));
  const before = await snapshot();
  assert.deepEqual(JSON.parse(before).map(a=>a.length),[56,2,100]);
  await put("website:sites",["alias","Actus ERP website",tag,"","Draft",""]);
  const page = (id,site,slug) => [id,"My page",slug,"Draft",JSON.stringify(oldDraft()),"","","",site,"","","","","",tag];
  await put("website:pages",page("wb-actus-home","alias","actus-home"));
  await put("website:pages",page("other-website","unrelated","about"));
  const getPage = async id => JSON.parse((await db.prepare("SELECT cells FROM seed_rows WHERE db_key='website:pages' AND id=?").get(id)).cells);
  const foreign = await getPage("other-website");
  const preview = () => applyDataRepair(db,{dryRun:true});
  const first = await preview();
  assert.ok(first.changed);
  assert.ok(first.items.some(line=>line.includes("wb-actus-home") && line.includes("product tour")));
  assert.ok(first.items.some(i=>i.includes("Tasks by status") && i.includes("Actus ERP")));
  assert.equal(first.previewToken,(await preview()).previewToken);
  await assert.rejects(applyDataRepair(db,{previewToken:"stale"}),RepairPreviewChanged);
  assert.equal(first.previewToken,(await preview()).previewToken);
  const result = await applyDataRepair(db,{previewToken:first.previewToken});
  assert.deepEqual(result.remaining,[]);
  const after = await preview();
  assert.deepEqual(after.items, []);
  assert.equal(after.changed,false);
  assert.ok(after.warnings.some(w=>w.includes("other-website")));
  assert.deepEqual(await getPage("other-website"),foreign);
  assert.equal(await snapshot(),before);
  const home = await getPage("wb-actus-home");
  assert.equal(home[8],"wb-site-actus");
  assert.equal(home[3],"Draft");
  const draft = JSON.parse(home[4]);
  assert.equal(draft.content[1].type,"ProductTour");
  assert.equal(draft.content[1].props.items.length,7);
  const broken = structuredClone(draft);
  broken.content[0].props.secondaryTargetBlockId = "removed-tour";
  broken.content[1].props.items = [];
  const damagedRow = [...home];
  damagedRow[4] = JSON.stringify(broken);
  await put("website:pages",damagedRow);
  const repair = await preview();
  assert.ok(repair.items.some(line=>line.includes("product tour")));
  assert.deepEqual((await applyDataRepair(db,{previewToken:repair.previewToken})).remaining,[]);
  const fixed = JSON.parse((await getPage("wb-actus-home"))[4]);
  assert.equal(fixed.content[1].props.items.length,7);
  assert.equal(fixed.content[0].props.secondaryTargetBlockId,fixed.content[1].props.id);
  assert.deepEqual((await preview()).items,[]);
  assert.equal(await snapshot(),before);
  assert.equal(draft.content[0].props.heading,actusStarterPage().content[0].props.heading);
  assert.equal(draft.root.props.design.colorPrimary,"#096646");
  assert.equal(draft.root.props.design.customCss,oldDraft().root.props.design.customCss);
  assert.ok(await db.prepare("SELECT id FROM seed_rows WHERE id LIKE 'conversion-rollback:%'").get());
  assert.ok(await db.prepare("SELECT entity FROM brand_kits WHERE entity=?").get(tag));
  const reports = await db.prepare("SELECT name,definition FROM saved_searches WHERE kind='report' AND entity=?").all(tag);
  assert.equal(reports.length,2);
  const def = JSON.parse(reports.find(r=>r.name==="Tasks by status").definition);
  const tasks = await runSavedSearch(db,def,undefined,[],tag);
  assert.equal(tasks.rows.length,50);
  assert.equal(tasks.groups[0].label,"Planning");
  const hidden = await runSavedSearch(db,def,undefined,["c3"],tag);
  assert.ok(!hidden.cols.some(c=>c.id==="c3"));
  assert.ok(hidden.rows.every(r=>!("c3" in r.values)));
});
