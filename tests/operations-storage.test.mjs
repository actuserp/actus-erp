import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {register} from "node:module";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
register("./ts-resolve-hooks.mjs",import.meta.url);
register("./ts-alias-hooks.mjs",import.meta.url);
const {verifyStorage}=await import("../scripts/verify-storage.mjs");
const {backupManifestDigest}=await import("../src/lib/hosted-lab.ts");
test("storage rehearsal checks nested restored bytes against a separately pinned inventory",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"actus-proof-"));
  fs.mkdirSync(path.join(root,"drive"));
  const file=path.join(root,"drive","file");
  t.after(()=>{fs.unlinkSync(file);fs.rmdirSync(path.dirname(file));fs.rmdirSync(root);});
  fs.writeFileSync(file,"abc");
  const list=[{name:"drive/file",size:3,sha256:createHash("sha256").update("abc").digest("hex")}];
  const digest=backupManifestDigest(list);
  assert.equal((await verifyStorage(root,list,digest,list)).verified,true);
  await assert.rejects(verifyStorage(root,list,"bad",list));
  await assert.rejects(verifyStorage(root,list,digest,[{name:"missing"}]));
  fs.writeFileSync(file,"xyz");
  await assert.rejects(verifyStorage(root,list,digest,list),/bytes/);
});
test("hosted operator review requires independent artifacts and fresh telemetry",async()=>{
  const {hostedPreflight}=await import("../scripts/hosted-evidence-review.mjs");
  const {PILOT_EVIDENCE_KINDS,pilotEvidenceDigest}=await import("../src/lib/hosted-lab.ts");
  const at="2026-12-19T12:00:00Z",releaseDigest="a".repeat(64),installationPair="red-lab-01+blue-lab-02";
  const files={};
  const receipts=PILOT_EVIDENCE_KINDS.map(kind=>{
    const header={kind,releaseDigest,installationPair,at,operator:"tester"};
    files[kind]=Buffer.from(JSON.stringify({...header,status:"passed",synthetic:false,proofId:kind,
      restore:{status:"passed",journalBalanced:true,countsMatch:true,comparison:{checksumMatch:true},storage:{verified:true}}}));
    const receipt={...header,artifactHash:createHash("sha256").update(files[kind]).digest("hex")};
    return {...receipt,digest:pilotEvidenceDigest(receipt)};
  });
  const schemaLevel=Math.max(...fs.readdirSync(new URL("../supabase/migrations/",import.meta.url)).filter(f=>/^\d+_.*\.sql$/.test(f)).map(f=>parseInt(f,10)));
  const installations=installationPair.split("+").map(id=>({id,domain:id+".invalid",synthetic:false,
    deployment:{mode:"hosted-lab",instanceId:id,origin:"https://"+id+".invalid",supabaseProjectRef:id[0].repeat(20),releaseDigest,schemaLevel,outboundDisabled:true},
    providerRefs:{database:id[0].repeat(20),storage:id},
    credentialFingerprints:[id],sample:{at,metrics:{backupAgeHours:1,outboxAgeMinutes:0,errorRatePct:0,failedLogins:0,storageFailures:0,billingLagHours:0}}}));
  const packet={releaseDigest,installationPair,receipts,installations,ownerApproved:true,termsReviewed:true,privacyReviewed:true,costsRecorded:true,perInstallationCents:100};
  const run=(time=at)=>hostedPreflight(packet,releaseDigest,k=>files[k],time);
  assert.equal(run().readyForIndependentReview,true);
  assert.equal(run().invitingPayingCustomers,false);
  assert.equal(run("2026-12-19T12:10:00Z").readyForIndependentReview,false);
  files.recovery=files.onboarding;
  assert.equal(run().readyForIndependentReview,false);
});
