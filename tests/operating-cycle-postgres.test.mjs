import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const { CYCLE_SCENARIOS, runBusinessCycle } = await import("../src/lib/business-cycle.ts");
const { joinWebsiteWaitlist } = await import("../src/lib/website/waitlist.ts");
const { recordStripePayment } = await import("../src/lib/stripe-payments.ts");
const drive = await import("../src/lib/drive.ts");
const { draftWidgetFromPrompt } = await import("../src/lib/widgets.ts");
const { pilotDecision } = await import("../src/lib/hosted-lab.ts");

test("warranty prompt produces a reviewable queue with an explicit threshold",()=>{
  const draft = draftWidgetFromPrompt("Show warranty claims idle for five days for quality inspection","Demo");
  assert.equal(draft.dataSources [0].filter.all[1].value,5);
  assert.equal(draft.actions[0].kind,"task:create");
  assert.ok(draft.permissions.includes("network:none"));
});

test("no hosted go decision on invalid costs or non-boolean evidence",()=>{
  const decide = (e,c) => pilotDecision(e,{perInstallationCents:c});
  const complete = Object.fromEntries(decide({},null).missing.map(k=>[k,true]));
  for (const c of [-1,NaN,Infinity,1.25]) assert.match(decide(complete,c).decision,/no-go/);
  assert.match(decide({...complete,onboarding:"false"},1000).decision,/no-go/);
});

test("persist two industry cycles and verify Drive version history in isolated PostgreSQL",async t=>{
  const found = await findLivePostgres();
  if (!found) return t.skip("PostgreSQL required");
  const {admin,url} = found;
  const scratch = await setupMigratedScratchDb(admin,url,"actus_cycle",()=>{});
  process.env.DATABASE_URL=scratch.url;
  const {getDb,closeDb} = await import("../src/lib/db.ts");
  t.after(async()=>{
    await closeDb();
    await admin.query('DROP DATABASE IF EXISTS "' + scratch.dbName + '" WITH (FORCE)');
    await admin.end();
  });
  const db = getDb();
  const {seedDatabase} = await import("../src/lib/seed.ts");
  await t.test("rehearsal accepts a fresh migration and refuses a changed default",async()=>{
    const {exportBackup,restoreBackup}=await import("../src/lib/backup.ts");
    const blank=await exportBackup(db);
    await db.prepare("UPDATE accounting_locations SET notes=? WHERE id=?").run("Retain this","loc-entity-1-remote");
    await assert.rejects(restoreBackup(db,structuredClone(blank),true),/blank target/);
    assert.equal((await db.prepare("SELECT notes FROM accounting_locations WHERE id=?").get("loc-entity-1-remote")).notes,"Retain this");
    await db.prepare("UPDATE accounting_locations SET notes='' WHERE id=?").run("loc-entity-1-remote");
    await restoreBackup(db,blank,true);
  });
  await seedDatabase(db);
  await t.test("pending handoffs skip bad outbox data and batch current visits", async () => {
    const { pendingHandoffs } = await import("../src/lib/business-roles.ts");
    const graph = { nodes: [{ id: "n", stepId: "s" }], steps: [{ id: "s", sopId: "quality", sopVersion: "3" }] };
    await db.prepare(`INSERT INTO process_versions (id,entity,map_id,phase,version_no,graph_json,graph_hash)
      VALUES ('v64','handoff','map64','current',1,?,'hash')`).run(JSON.stringify(graph));
    for (const id of ["a", "b", "stale"]) {
      await db.prepare(`INSERT INTO process_runs (id,entity,version_id,map_id,current_node_id,idempotency_key)
        VALUES (?,'handoff','v64','map64','n',?)`).run(id, id);
      await db.prepare(`INSERT INTO process_step_events (id,entity,run_id,node_id,event_type,idempotency_key,created_at)
        VALUES (?,'handoff',?,'n','reopened','second','2'),(?,'handoff',?,'n','queued','first','1')`).run(id+"2",id,id+"1",id);
      await db.prepare(`INSERT INTO process_run_transfers (id,entity,request_id,run_id,visit_key)
        VALUES (?,'handoff',?,?,?)`).run("t"+id,id,id,id === "stale" ? "n#1:first" : "n#2:second");
    }
    const notice = (id, payload, user = "employee") => db.prepare(
      `INSERT INTO notification_outbox (id,entity,recipient_user_id,kind,subject,payload_json,dedupe_key,created_at)
       VALUES (?,'handoff',?,'handoff-escalated',?,?,?,?)`
    ).run(id,user,id,payload,id,id);
    const payload = id => JSON.stringify({ transferId: "t"+id, runId: id, gap: "" });
    await notice("1", payload("a"));
    await notice("2", payload("a"));
    await notice("3", payload("b"));
    await notice("4", payload("stale"));
    await notice("5", "null");
    await notice("6", "{");
    await notice("7", JSON.stringify({ transferId: "bad\u0000key", runId: "a" }));
    await notice("8", payload("b"), "someone-else");
    let reads = 0;
    const counted = { prepare(sql) { reads++; return db.prepare(sql); } };
    const pending = await pendingHandoffs(counted, "handoff", "employee");
    assert.deepEqual(pending, ["b","a"].map((id, i) => ({
      id: "t"+id, subject: String(3-i), runId: id, sopId: "quality", sopVersion: "3",
    })));
    assert.ok(reads <= 5, "bounded reads across both runs");
    assert.deepEqual(await pendingHandoffs(db, "handoff", "outsider"), []);
  });
  const put = (key,row)=>db.prepare("INSERT INTO seed_rows (db_key,id,cells,position) VALUES (?,?,?,900)").run(key,row[0],JSON.stringify(row));
  const rows = async key => (await db.prepare("SELECT cells FROM seed_rows WHERE db_key=?").all(key)).map(r=>JSON.parse(r.cells));
  await t.test("single-product stock survives reload, races, retries, reversal and business isolation",async()=>{
    const {purchaseStock} = await import("../src/lib/purchase-stock.ts");
    const entity = "Stock test";
    await put("purchasing:purchase-orders",["stock-po","PO-1","",100,"Ordered","",entity]);
    await put("purchasing:products-and-stock",["stock-product","Wood","SKU",0,1,"",10,entity]);
    await put("purchasing:locations",["stock-location","Main","Shop","", "",entity]);
    const base = {poId:"stock-po", itemId:"stock-product",locationId:"stock-location",ordered:10};
    const apply=(kind,quantity,ref,scope=entity)=>purchaseStock(db,scope,"test-admin",
      {...base,requestId:"operation-"+ref,kind,quantity,reference:ref});
    await assert.rejects(apply("receipt",6,"wrong","outside"),/business/);
    await Promise.all([apply("receipt",6,"first"),apply("receipt",6,"first")]);
    await assert.rejects(apply("receipt",7,"first"),/Retry/);
    await apply("receipt",4,"second");
    await apply("consumption",7,"job");
    await apply("vendor-return",1,"credit");
    const state=await purchaseStock(db,entity,"test-admin");
    const b=state.balances[0];
    assert.deepEqual([b.onHandQuantity,b.onHandValueCents,b.productionCostCents,b.vendorCreditCents,b.payableCents,b.balanced],
      [2,2000,7000,1000,9000,true]);
    assert.equal(state.entries.length,4);
    await assert.rejects(apply("consumption",3,"excess"));
    const undo=await apply("reversal",1,state.entries[3].movement.id);
    assert.equal(undo.balances[0].onHandQuantity,3);
    assert.equal((await purchaseStock(db,"outside","test-admin")).entries.length,0);
    // Deleting the source records must not strand corrections: they run
    // from the persisted PO snapshot. A new receipt still needs live records.
    await db.prepare("DELETE FROM seed_rows WHERE id IN ('stock-po','stock-product','stock-location')").run();
    await assert.rejects(apply("receipt",1,"after-delete"),/business/);
    const corrected=await apply("consumption",1,"after-delete-use");
    assert.equal(corrected.balances[0].onHandQuantity,2);
    const undone=await apply("reversal",1,state.entries[2].movement.id);
    assert.equal(undone.balances[0].onHandQuantity,9);
    assert.equal(undone.balances[0].balanced,true);
  });
  const signingBefore=process.env.ACTUS_WIDGET_SIGNING_SECRET;
  process.env.ACTUS_WIDGET_SIGNING_SECRET=crypto.randomUUID();
  t.after(()=>{
    if(signingBefore===undefined)delete process.env.ACTUS_WIDGET_SIGNING_SECRET;
    else process.env.ACTUS_WIDGET_SIGNING_SECRET=signingBefore;
  });
  await t.test("private custom tracker: install, isolate, upgrade and roll back without losing entries",async()=>{
    const W=await import("../src/lib/widgets.ts");
    const {composePersonalWidget}=await import("../src/lib/personal-widget.ts");
    const prior=process.env.ACTUS_WIDGET_SIGNING_SECRET;
    try {
      const ownerEmail="owner@example.test", entity="Entity 1", actor="Fixture";
      const manifest=composePersonalWidget("Supplier substitution requests","Supplier\nOriginal item\nDue:date\nUnits:number");
      const {slug}=manifest;
      const opts={tier:"private",status:"private",ownerEntity:entity,personalOwner:ownerEmail};
      const first=await W.submitWidgetPackage(db,manifest,actor,opts);
      const visible=async who=>(await W.listWidgetLibrary(db,entity,who)).some(p=>p.releaseId===first.releaseId);
      assert.equal(await visible(ownerEmail),true);
      assert.equal(await visible("other@example.test"),false);
      const args={entity,slug,ownerEmail,scope:"user",actor,releaseId:first.releaseId};
      await assert.rejects(W.installWidget(db,{...args,ownerEmail:"other@example.test"}));
      await assert.rejects(W.installWidget(db,{...args,scope:"business"}));
      const {install}=await W.installWidget(db,args);
      assert.ok(install.tabId);
      await W.setWidgetData(db,entity,slug,"user",ownerEmail,"entries",[{units:7}]);
      const promote={...args,actorRole:"Manager",managerAuthorized:true,migratePersonalData:false,migrationReviewed:false};
      await assert.rejects(W.adoptTeamWidget(db,{...promote,actorRole:"Staff"}));
      await assert.rejects(W.adoptTeamWidget(db,{...promote,ownerEmail:"other@example.test"}));
      await assert.rejects(W.adoptTeamWidget(db,{...promote,migratePersonalData:true}));
      const fresh=await W.adoptTeamWidget(db,promote);
      assert.notEqual(fresh.install.slug,slug);
      assert.equal(fresh.migratedKeys,0);
      assert.deepEqual(await W.getWidgetData(db,entity,fresh.install.slug,"business",""),{});
      await W.authorizeWidgetBridge(db,{entity,ownerEmail:"other@example.test",installId:fresh.install.id,permission:"data:read-own"});
      await assert.rejects(W.adoptTeamWidget(db,promote),/already exists/);
      assert.equal(await visible("other@example.test"),false);
      const {retainerExceptionsManifest}=await import("../src/lib/widget-apps.ts");
      await W.submitWidgetPackage(db,retainerExceptionsManifest(actor),actor,{...opts,personalOwner:""});
      const legacy=await W.installWidget(db,{entity,slug:"retainer-exceptions",scope:"user",ownerEmail:"Legacy Owner",actor});
      // Simulate a pre-0048 row: no personal owner, no audience.
      await db.prepare("UPDATE widget_packages SET personal_owner='', audience='' WHERE slug='retainer-exceptions' AND owner_entity=?").run(entity);
      const action={entity,installId:legacy.install.id,ownerEmail,permission:"tasks:create"};
      await assert.rejects(W.authorizeWidgetBridge(db,action),/another user/);
      const access=await W.authorizeWidgetBridge(db,{...action,ownerKeys:["Legacy Owner"]});
      const {authorizeWidgetAction}=await import("../src/lib/widget-contract.ts");
      const task={actorEmail:access.verifiedActorKey,ownerEmail:access.install.ownerEmail,shared:false,
        manifest:access.pkg.manifest,actionId:"follow-up-task"};
      assert.equal(authorizeWidgetAction({...task,role:"Manager"}).allowed,true);
      assert.equal(authorizeWidgetAction({...task,role:"Viewer"}).allowed,false);
      // Legacy personal slug (personal_owner ''): hidden from the
      // business and other users, business install and adoption
      // refused, and the legacy-name owner saving a new version
      // claims the slug and can update the legacy install to it.
      assert.equal((await W.listWidgetLibrary(db,entity,"")).some(p=>p.manifest.slug==="retainer-exceptions"),false);
      assert.equal((await W.listWidgetLibrary(db,entity,"other@example.test")).some(p=>p.manifest.slug==="retainer-exceptions"),false);
      await assert.rejects(W.installWidget(db,{entity,slug:"retainer-exceptions",scope:"business",ownerEmail,actor}));
      await assert.rejects(W.submitWidgetPackage(db,{...retainerExceptionsManifest(actor),version:"9.9.9"},actor,
        {tier:"private",status:"private",ownerEntity:entity,personalOwner:""}),/legacy personal owner/);
      const claimed=await W.submitWidgetPackage(db,{...retainerExceptionsManifest("Legacy Owner"),version:"1.0.1"},
        "Legacy Owner",{tier:"private",status:"private",ownerEntity:entity,personalOwner:ownerEmail});
      const claimedRows=await db.prepare(
        "SELECT personal_owner FROM widget_packages WHERE slug='retainer-exceptions' AND owner_entity=?").all(entity);
      assert.ok(claimedRows.length>=2 && claimedRows.every(r=>r.personal_owner===ownerEmail));
      await assert.rejects(W.installWidget(db,{entity,slug:"retainer-exceptions",scope:"business",ownerEmail,actor,releaseId:claimed.releaseId}),/catalog|personal/);
      const moved=await W.updateWidget(db,entity,"retainer-exceptions","user",ownerEmail,actor,
        {installId:legacy.install.id,releaseId:claimed.releaseId});
      assert.equal(moved.releaseId,claimed.releaseId);
      assert.equal(moved.ownerEmail,"Legacy Owner");
      // Team adoption of that legacy-name install: the roster
      // uniquely resolves "Legacy Owner" to the signed-in
      // manager's email, so adoption succeeds and reviewed
      // migration copies data stored under the legacy name.
      await put("users:users",["legacy-owner","Legacy Owner","Manager","","Active",0,ownerEmail]);
      await W.setWidgetData(db,entity,"retainer-exceptions","user","Legacy Owner","entries",[{units:3}]);
      const adoptLegacy={entity,slug:"retainer-exceptions",ownerEmail,actor,releaseId:claimed.releaseId,
        actorRole:"Manager",managerAuthorized:true,migratePersonalData:true,migrationReviewed:true};
      await assert.rejects(W.adoptTeamWidget(db,{...adoptLegacy,ownerEmail:"other@example.test"}));
      const adopted=await W.adoptTeamWidget(db,adoptLegacy);
      assert.notEqual(adopted.install.slug,"retainer-exceptions");
      assert.equal(adopted.migratedKeys,1);
      assert.deepEqual((await W.getWidgetData(db,entity,adopted.install.slug,"business","")).entries,[{units:3}]);
      const second=await W.submitWidgetPackage(db,{...manifest,version:"1.0.1",parentKey:"crm"},actor,opts);
      for (const releaseId of [second.releaseId,first.releaseId]) {
        const updated=await W.updateWidget(db,entity,slug,"user",ownerEmail,actor,{installId:install.id,releaseId});
        assert.equal(updated.releaseId,releaseId);
        const tab=await db.prepare("SELECT parent_key FROM workspace_tabs WHERE id=?").get(updated.tabId);
        assert.equal(tab.parent_key,releaseId===second.releaseId?"crm":"projects");
        if (releaseId===second.releaseId) {
          const copy=await W.adoptTeamWidget(db,{...promote,releaseId,migratePersonalData:true,migrationReviewed:true});
          assert.equal(copy.migratedKeys,1);
          assert.deepEqual((await W.getWidgetData(db,entity,copy.install.slug,"business","")).entries,[{units:7}]);
        }
        assert.deepEqual((await W.getWidgetData(db,entity,slug,"user",ownerEmail)).entries,[{units:7}]);
      }
    } finally {
      if(prior===undefined) delete process.env.ACTUS_WIDGET_SIGNING_SECRET;
      else process.env.ACTUS_WIDGET_SIGNING_SECRET=prior;
    }
  });
  await t.test("operational report builder reads inspected receipts, reversals and scoped records",async()=>{
    const {compileDesign,operationsSeries}=await import("../src/lib/operations-widget.ts");
    const {validateManifest}=await import("../src/lib/widgets.ts");
    const {purchaseStock}=await import("../src/lib/purchase-stock.ts");
    const entity="Inspection";
    const design=compileDesign({name:"Receiving review",reports:["ops:suppliers","ops:lead","ops:jobs"],fields:["Notes","Follow up:date"]});
    const valid=validateManifest(design);
    assert.ok(valid.ok,JSON.stringify(valid.errors));
    assert.equal(valid.manifest.parentKey,"purchasing");
    assert.equal(valid.manifest.blocks[0].source,"ops:suppliers/85");
    assert.throws(()=>compileDesign({name:"Unauthorized",reports:["other"]}));
    assert.throws(()=>compileDesign({name:"Score",reports:["ops:suppliers"],threshold:101}));
    const read=(key,role="Admin",business=entity)=>operationsSeries(db,business,key,role);
    await assert.rejects(read("ops:jobs","Viewer"),/Administrator/);
    await put("purchasing:suppliers-and-vendors",["ins-v","Supplier A","",0,0,entity]);
    await put("purchasing:purchase-orders",["ins-po","PO","@sb:purchasing:suppliers-and-vendors:ins-v",100,"Ordered","2001-01-01",entity]);
    await put("purchasing:products-and-stock",["ins-product","Timber","",0,1,"",10,entity]);
    await put("purchasing:locations",["ins-location","Main","Shop","","",entity]);
    await put("projects:projects",["ins-project","Fit out","","","","","",1000,entity]);
    const move=(kind,quantity,extra={})=>purchaseStock(db,entity,"tester",{kind,quantity,ordered:10,itemId:"ins-product",poId:"ins-po",locationId:"ins-location",
      reference:kind,requestId:crypto.randomUUID(),...extra});
    await assert.rejects(move("receipt",10,{defects:11}));
    const receipt=await move("receipt",10,{defects:1,incorrect:2,orderedOn:new Date().toISOString().slice(0,10)});
    const {setSupplierWatch,queueSupplierReviews}=await import("../src/lib/supplier-watch.ts");
    const widgets=await import("../src/lib/widgets.ts");
    const pkg=await widgets.submitWidgetPackage(db,design,"tester",{ownerEntity:entity,status:"private",tier:"private",actorRole:"Admin"});
    const team=await widgets.installWidget(db,{entity,slug:design.slug,scope:"business",ownerEmail:"",actor:"tester",releaseId:pkg.releaseId,actorRole:"Admin"});
    const target={entity,installId:team.install.id,releaseId:pkg.releaseId};
    const actor={userId:"actor",role:"Admin"};
    await db.prepare("INSERT INTO business_roles(id,name,entity) VALUES ('buy','Purchasing',?)").run(entity);
    for(const kind of ["primary","backup"]){
      await put("users:users",[kind+"69",kind+" tester","Staff","","Active"]);
      await put("users:entity-access",[kind+"-access",kind+" tester",entity,entity]);
      await db.prepare("INSERT INTO role_assignments(id,entity,business_role_id,user_id,kind,effective_from) VALUES (?,?,'buy',?,?,'2025-01-01')").run(kind+"-role",entity,kind+"69",kind);
    }
    await assert.rejects(setSupplierWatch(db,target,"buy",{...actor,role:"Viewer"}));
    await setSupplierWatch(db,target,"buy",actor);
    const check=()=>queueSupplierReviews(db,"2026-12-19T12:00:00.000Z");
    assert.deepEqual(await check(),{queued:1,failed:0,uncovered:0,invalidated:0});
    assert.equal((await check()).queued,0);
    await db.prepare("UPDATE role_assignments SET effective_to='2026-12-19' WHERE id='primary-role'").run();
    assert.equal((await check()).queued,1);
    const notices=await db.prepare("SELECT recipient_user_id FROM notification_outbox WHERE entity=? ORDER BY recipient_user_id").all(entity);
    assert.deepEqual(notices.map(r=>r.recipient_user_id),["backup69","primary69"]);
    await setSupplierWatch(db,target,"",actor);
    assert.equal((await queueSupplierReviews(db,"2026-12-20T12:00:00.000Z")).queued,0);
    // Central ops gate + watch invalidation: non-Admin submit and
    // install of an ops manifest refuse; disabling deletes the
    // watch; stop works while disabled and after a release change.
    await assert.rejects(widgets.submitWidgetPackage(db,{...design,version:"1.0.1"},"tester",
      {ownerEntity:entity,status:"private",tier:"private",actorRole:"Manager"}),/Admin/);
    await assert.rejects(widgets.installWidget(db,{entity,slug:design.slug,scope:"user",
      ownerEmail:"mgr@example.test",actor:"tester",releaseId:pkg.releaseId,actorRole:"Manager"}),/Admin/);
    await setSupplierWatch(db,target,"buy",actor);
    await widgets.setWidgetEnabled(db,entity,design.slug,"business","",false,"tester",team.install.id,{canManageBusiness:true});
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM widget_install_bindings WHERE install_id=?").get(team.install.id)).n,0);
    await setSupplierWatch(db,target,"",actor);
    await widgets.setWidgetEnabled(db,entity,design.slug,"business","",true,"tester",team.install.id,{canManageBusiness:true});
    await setSupplierWatch(db,target,"buy",actor);
    const v2=await widgets.submitWidgetPackage(db,{...design,version:"1.0.1"},"tester",
      {ownerEntity:entity,status:"private",tier:"private",actorRole:"Admin"});
    await assert.rejects(widgets.updateWidget(db,entity,design.slug,"business","","tester",
      {installId:team.install.id,releaseId:v2.releaseId,canManageBusiness:true,actorRole:"Manager"}),/Admin/);
    await widgets.updateWidget(db,entity,design.slug,"business","","tester",
      {installId:team.install.id,releaseId:v2.releaseId,canManageBusiness:true,actorRole:"Admin"});
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM widget_install_bindings WHERE install_id=?").get(team.install.id)).n,0);
    await setSupplierWatch(db,target,"",actor);
    const scores=await read("ops:suppliers/85");
    assert.equal(scores[0].value,56.7);
    assert.match(scores[0].label,/Review/);
    assert.doesNotMatch((await read("ops:suppliers/50"))[0].label,/Review/);
    assert.equal((await read("ops:lead"))[0].value,0);
    await assert.rejects(move("consumption",2,{projectId:"pj1"}),/project/);
    const usage=await move("consumption",2,{projectId:"ins-project"});
    assert.deepEqual(await read("ops:jobs"),[{label:"Fit out",value:20}]);
    await move("reversal",1,{reference:usage.entries[1].movement.id});
    assert.deepEqual(await read("ops:jobs"),[]);
    await move("reversal",1,{reference:receipt.entries[0].movement.id});
    assert.deepEqual(await read("ops:suppliers"),[]);
    await put("website:sites",["ins-site","Inspect",entity,"test.invalid","Draft",""]);
    await put("website:pages",["ins-page","Welcome","welcome","Draft","","","","","ins-site","","","","","",entity]);
    assert.equal((await read("ops:website"))[1].value,1);
    assert.equal((await read("ops:website","Admin","Elsewhere"))[1].value,0);
    const body=JSON.stringify({root:{props:{}},content:[]});
    await put("website:pages",["ins-page2","About","about","Draft",body,"","","","ins-site","","","","","",entity]);
    assert.equal((await read("ops:website"))[1].value,1);
    await put("website:posts",["ins-post","About","about","","","Published","","","",body,"","","","","","Inspect",entity]);
    assert.equal((await read("ops:website"))[1].value,2);
    assert.equal((await read("ops:website"))[3].value,0);
    for(const [id,slug] of ["About/"," bad","FOO","trailing/","/valid/path"].entries()){
      await put("website:pages",["ins-slug-"+id,"Slug",slug,"Draft",body,"","","","ins-site","","","","","",entity]);
    }
    assert.equal((await read("ops:website"))[1].value,6);
    const {escalateDueHandoffs}=await import("../src/lib/business-roles.ts");
    assert.deepEqual(await escalateDueHandoffs(db),{escalated:0,failed:0});
    const {restoreBackup,exportBackup}=await import("../src/lib/backup.ts");
    const backup=await exportBackup(db);
    assert.equal(backup.tables.notification_outbox.find(r=>r.id==="5").payload_json,"null");
    await assert.rejects(restoreBackup(db,backup,true),/blank target/);
    assert.equal((await read("ops:website"))[1].value,6);
  });
  const accounts = "accounting:chart-of-accounts";
  const chart = (await rows(accounts)).filter(r=>r[5]==="Entity 1");
  for(const s of CYCLE_SCENARIOS) await t.test(s.industry,async()=>{
    const {entity,key,visitorEmail,visitorName,amountCents,serviceTitle}=s;
    const siteId="site-"+key, host=key+".invalid";
    await put("website:sites",[siteId,s.businessName,entity,host,"Published",""]);
    for(const row of chart) await put(accounts,[key+row[0],row[1],row[2],row[3],0,entity]);
    const signup = ()=>joinWebsiteWaitlist(db,visitorEmail,{source:"website-waitlist",utmCampaign:key},{siteId,host,name:visitorName});
    assert.equal((await signup()).created,true);
    assert.equal((await signup()).created,false);
    const deals = (await db.prepare("SELECT data FROM crm_records WHERE db='deals'").all()).map(r=>JSON.parse(r.data)).filter(d=>d.entity===entity);
    assert.equal(deals.length,1);
    const deal=deals[0], total=amountCents/100, invoiceId="inv-"+key;
    // Persist the intermediate sales records as fixtures. Production
    // CRM and payment services book the two ends of this trace.
    await put("sales:quotes-and-proposals",["q-"+key,serviceTitle,"","@dl:"+deal.id,"@ct:"+deal.contactId,total,0,total,"Accepted","2026-12-20","","","","",entity]);
    await put("sales:sales-orders",["so-"+key,serviceTitle,"","@dl:"+deal.id,"@sb:sales:quotes-and-proposals:q-"+key,total,0,total,"2026-12-15","In production","","","",entity]);
    const cycle=runBusinessCycle(s);
    assert.equal(cycle.constraint.loadRatio,2);
    await put("accounting:invoices-and-payments",[invoiceId,serviceTitle,"","@sb:sales:sales-orders:so-"+key,total,0,total,"2026-12-20","Sent","","","","","",entity]);
    const pay = handle=>recordStripePayment({invoiceId,amountCents,stripePaymentId:"pi_cycle_"+key,date:"2026-12-15",actor:"Test"},handle);
    await assert.rejects(db.withTransaction(async tx=>{await pay(tx);throw Error("interrupted posting")}),/interrupted posting/);
    const payments = async()=> (await rows("accounting:payments")).filter(r=>r[2]==="@sb:accounting:invoices-and-payments:"+invoiceId);
    assert.equal((await payments()).length,0);
    const {operationsSeries}=await import("../src/lib/operations-widget.ts");
    const progress=async label=>(await operationsSeries(db,entity,"ops:sales","Admin")).find(r=>r.label===label).value;
    assert.equal(await progress("Fulfill order"),1);
    const order=(await rows("sales:sales-orders")).find(r=>r[0]==="so-"+key);
    order[9]="Delivered";
    await db.prepare("UPDATE seed_rows SET cells=? WHERE id=? AND db_key=?").run(JSON.stringify(order),order[0],"sales:sales-orders");
    assert.equal(await progress("Collect"),1);
    order[9]="Invoiced";
    await db.prepare("UPDATE seed_rows SET cells=? WHERE id=? AND db_key=?").run(JSON.stringify(order),order[0],"sales:sales-orders");
    const posted=await pay(db);
    assert.equal(await progress("Settled"),1);
    const expected=order[7];
    order[7]=expected+1;
    await db.prepare("UPDATE seed_rows SET cells=? WHERE id=? AND db_key=?").run(JSON.stringify(order),order[0],"sales:sales-orders");
    assert.equal(await progress("Review totals"),1);
    order[7]=expected;
    await db.prepare("UPDATE seed_rows SET cells=? WHERE id=? AND db_key=?").run(JSON.stringify(order),order[0],"sales:sales-orders");
    assert.equal(posted.amountOwed,0);
    assert.equal((await pay(db)).alreadyRecorded,true);
    assert.equal((await payments()).length,1);
    assert.equal((await payments())[0][8],entity);
    const journals=(await rows("accounting:journal-entries")).filter(r=>r[4]===entity);
    assert.deepEqual(journals.map(r=>r[0]),[posted.journalEntryId]);
    const lines=(await rows("accounting:journal-lines")).filter(r=>r[2]===posted.journalEntryId);
    for(const index of [4,5]) assert.equal(lines.reduce((n,row)=>n+Number(row[index]),0),total);

    const { recordStripeRefund } = await import("../src/lib/stripe-payments.ts");
    const { retryPendingRefunds } = await import("../src/lib/refund-recovery.ts");
    const eventCreated = Date.parse("2026-12-19T17:00:00Z")/1000;
    const payment = "pi_cycle_"+key;
    const pending = await recordStripeRefund({
      invoiceId, stripePaymentId:payment, cumulative:true, amountCents:6000,
      date:"2026-12-19",eventCreated,eventId:"evt_partial_"+key,
      constituentRefunds:[{refundId:"re_newer_"+key,amountCents:3500}],
    },db);
    assert.equal(pending.pendingReconciliationCents,2500);
    const failed = await retryPendingRefunds(db, async()=>{ throw Error("offline"); });
    assert.equal(failed.deferred,1);
    await db.prepare("UPDATE stripe_refund_reconciliations SET last_attempt_at=NULL WHERE stripe_payment_id=?").run(payment);
    const provider = async id=>{
      assert.equal(id,payment);
      return [
        {id:"re_older_"+key,amount:2500,created:eventCreated-10,status:"succeeded"},
        {id:"re_newer_"+key,amount:3500,created:eventCreated,status:"succeeded"},
        {id:"re_later_"+key,amount:100,created:eventCreated+1,status:"succeeded"},
      ];
    };
    const runs = await Promise.all([retryPendingRefunds(db,provider),retryPendingRefunds(db,provider)]);
    assert.equal(runs.reduce((n,r)=>n+r.recovered,0),1);
    assert.equal((await retryPendingRefunds(db,provider)).attempted,0);
    const replay = await recordStripeRefund({invoiceId,stripePaymentId:payment,refundId:"re_older_"+key,
      amountCents:2500,date:"2026-12-19",eventId:"evt_late_"+key},db);
    assert.equal(replay.alreadyRecorded,true);
    assert.equal(replay.amountOwed,60);
    assert.equal(await progress("Collect"),1);
    assert.deepEqual((await payments()).filter(p=>Number(p[3])<0).map(p=>p[4]),["2026-12-19","2026-12-19"]);
  });

  await t.test("Drive concurrent versions, isolation, revoke and trash",async()=>{
    const [north,south]=CYCLE_SCENARIOS.map(s=>s.entity);
    const data={name:"fixture.pdf",storageName:"test/v1",contentType:"application/pdf",sizeBytes:10,ownerId:"test",ownerName:"Tester",folderId:""};
    const file=await drive.createDriveFile(db,north,data);
    const upload=(entity,n)=>drive.addDriveFileVersion(db,entity,file,{...data,storageName:"test/v"+n,uploadedBy:"Tester"});
    await assert.rejects(upload(south,4),/unavailable/);
    await Promise.all([upload(north,2),upload(north,3)]);
    assert.deepEqual((await drive.listDriveVersions(db,north,file.id)).map(v=>v.version),[3,2,1]);
    assert.deepEqual(await drive.listDriveVersions(db,south,file.id),[]);
    const share=await drive.createDriveShare(db,north,file,{days:1,createdBy:"Tester"});
    assert.ok(await drive.resolveDriveShare(db,share.token));
    await drive.revokeDriveShare(db,north,file.id,share.share.id,"Tester");
    assert.equal(await drive.resolveDriveShare(db,share.token),null);
    await drive.updateDriveFile(db,north,file.id,{trashed:true},"Tester");
    await assert.rejects(upload(north,5),/unavailable/);
  });
});
