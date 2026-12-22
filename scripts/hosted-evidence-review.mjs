// Read-only. Run against a directory supplied by the isolated lab operator.
// No credentials, record data or provider requests are needed here.
import {checkLabPair} from "./hosted-preflight.mjs";
import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import {register} from "node:module";
import {pathToFileURL} from "node:url";
register("../tests/ts-resolve-hooks.mjs",import.meta.url);
register("../tests/ts-alias-hooks.mjs",import.meta.url);
const lab=await import("../src/lib/hosted-lab.ts");

export function hostedPreflight(input, releaseDigest, readArtifact, now=new Date().toISOString()){
  const blockers=[];
  if(!/^[0-9a-f]{64}$/i.test(releaseDigest)||releaseDigest!==input.releaseDigest)
    blockers.push("Release digest mismatch");
  const schema=Math.max(...fs.readdirSync(new URL("../supabase/migrations/",import.meta.url))
    .filter(f=>/^\d+_.*\.sql$/.test(f)).map(f=>parseInt(f,10)));
  const deployments=input.installations.map(i=>i.deployment);
  if(!checkLabPair(deployments,schema).ok || input.installations.some(i=>
    i.deployment.releaseDigest!==releaseDigest || i.deployment.instanceId!==i.id ||
    new URL(i.deployment.origin).hostname!==i.domain || i.providerRefs.database!==i.deployment.supabaseProjectRef))
    blockers.push("Deployment metadata mismatch");
  const pair=lab.parseInstallationPair(input.installationPair);
  if(!pair || input.installations.length!==2 || !lab.validateInstallationBindings(input.installations).ok ||
     !pair.every(id=>input.installations.some(i=>i.id===id && i.synthetic===false)))
    blockers.push("Two independent installation bindings required");
  for(const installation of input.installations){
    const signal=lab.evaluateHostedAlerts({installationId:installation.id,at:installation.sample?.at??"",
      metrics:installation.sample?.metrics??{},now});
    if(!signal.healthy)blockers.push("Telemetry "+signal.status);
  }
  const receipts=[];
  for(const kind of lab.PILOT_EVIDENCE_KINDS){
    try{
      const receipt=input.receipts.find(r=>r.kind===kind);
      const bytes=readArtifact(kind);
      if(!receipt || createHash("sha256").update(bytes).digest("hex")!==receipt.artifactHash)throw Error();
      const artifact=JSON.parse(bytes.toString("utf8"));
      if(artifact.kind!==kind || artifact.releaseDigest!==releaseDigest ||
        artifact.installationPair!==input.installationPair || artifact.at!==receipt.at ||
        artifact.operator!==receipt.operator || artifact.status!=="passed" ||
        artifact.synthetic!==false || !artifact.proofId?.trim())throw Error();
      if(kind==="recovery" && (artifact.restore?.status!=="passed" ||
          !artifact.restore?.comparison?.checksumMatch || artifact.restore?.storage?.verified!==true ||
          artifact.restore?.journalBalanced!==true || artifact.restore?.countsMatch!==true))throw Error();
      receipts.push(receipt);
    } catch { blockers.push("Missing or invalid artifact for "+kind); }
  }
  if(input.receipts.length!==receipts.length)blockers.push("Unexpected or duplicate receipts");
  const decision=lab.pilotEvidenceDecision({...input,receipts,now,maxAgeDays:30});
  blockers.push(...decision.blockers);
  return {readyForIndependentReview:blockers.length===0,blockers,invitingPayingCustomers:false};
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const [dir,digest]=process.argv.slice(2);
    const input=JSON.parse(fs.readFileSync(path.join(dir,"evidence.json"),"utf8"));
    const report=hostedPreflight(input,digest,kind=>fs.readFileSync(path.join(dir,kind+".json")));
    console.log(JSON.stringify(report,null,2));
    if(!report.readyForIndependentReview)process.exitCode=1;
  } catch {console.error("Evidence incomplete. Supply a lab directory and independent release SHA-256 digest.");process.exitCode=2;}
}
