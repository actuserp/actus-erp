import { randomUUID } from "node:crypto";
import type {ActusDb} from "./db";
import {assignmentActiveAt,listBusinessRoles,listRoleAssignments} from "./business-roles";
import {listSeedRows} from "./website/store";
import {authorizeWidgetBridge,SUPPLIER_WATCH_BINDING} from "./widgets";
import {operationsSeries,reportKey} from "./operations-widget";

const binding=SUPPLIER_WATCH_BINDING;
type Target={entity:string;installId:string;releaseId:string};

async function watchSource(db:ActusDb,target:Target) {
  if(!target.installId || !target.releaseId)throw Error("Open a team dashboard first.");
  const {pkg,install}=await authorizeWidgetBridge(db,{...target,ownerEmail:"",permission:"records:read-counts"});
  const source=pkg.manifest.blocks.find(b=>b.type==="chart" && reportKey(b.source??"")==="ops:suppliers")?.source;
  if(install.scope!=="business" || !source)throw Error("Choose an installed team supplier dashboard.");
  return source;
}

export async function setSupplierWatch(db:ActusDb,target:Target,roleId:string,actor:{userId:string;role:string}){
  if(actor.role!=="Admin" || !actor.userId)throw Error("Admin required.");
  return db.withTransaction(async tx=>{
    const {entity,installId,releaseId}=target;
    const install=await tx.prepare("SELECT id FROM widget_installs WHERE entity=? AND id=? FOR UPDATE").get(entity,installId);
    if(!install)throw Error("That widget is not installed here.");
    if(!roleId){
      // Stopping a watch only needs Admin plus entity/install
      // checks: it must work when the install is disabled, its
      // release changed, or the new release has no supplier chart.
      await tx.prepare("DELETE FROM widget_install_bindings WHERE entity=? AND install_id=? AND binding_key=?").run(entity,installId,binding);
      return;
    }
    await watchSource(tx,target);
    if(!(await listBusinessRoles(tx,entity,false)).some(r=>r.id===roleId))throw Error("Select an active business role.");
    await tx.prepare(`INSERT INTO widget_install_bindings (entity,install_id,binding_key,source_db,config_json,updated_by,updated_at)
      VALUES (?,?,?,'purchase_movements',?,?,?) ON CONFLICT(entity,install_id,binding_key)
      DO UPDATE SET config_json=excluded.config_json,updated_by=excluded.updated_by,updated_at=excluded.updated_at,
      revision=widget_install_bindings.revision+1`).run(entity,installId,binding,JSON.stringify({roleId,releaseId}),actor.userId,new Date().toISOString());
  });
}

// Notify the job holder without forwarding confidential metrics or vendor names.
// The dashboard still enforces the recipient's actual permissions.
export type SupplierReviewSummary={queued:number;uncovered:number;failed:number;invalidated:number;error?:string};
export async function queueSupplierReviews(db:ActusDb,at=new Date().toISOString()):Promise<SupplierReviewSummary>{
  const summary:SupplierReviewSummary={queued:0,uncovered:0,failed:0,invalidated:0};
  let watches:{entity:string;install_id:string}[];
  try{
    watches=await db.prepare("SELECT entity,install_id FROM widget_install_bindings WHERE binding_key=? AND source_db='purchase_movements'")
      .all<{entity:string;install_id:string}>(binding);
  }catch(error){
    summary.failed=1;
    summary.error=error instanceof Error?error.message:String(error);
    return summary;
  }
  for(const {entity,install_id:installId} of watches){
    try{
      const result=await db.withTransaction(async tx=>{
        const install=await tx.prepare("SELECT enabled,release_id FROM widget_installs WHERE entity=? AND id=? AND scope='business' FOR UPDATE")
          .get<{enabled:number;release_id:string}>(entity,installId);
        const row=await tx.prepare("SELECT config_json FROM widget_install_bindings WHERE entity=? AND install_id=? AND binding_key=? FOR UPDATE")
          .get<{config_json:string}>(entity,installId,binding);
        if(!row)return;
        const invalidate=async()=>{
          await tx.prepare("DELETE FROM widget_install_bindings WHERE entity=? AND install_id=? AND binding_key=?")
            .run(entity,installId,binding);
          return "invalidated" as const;
        };
        // A watch pinned to a release that is gone, disabled, or
        // superseded is deleted, never left to reactivate silently
        // when the install is re-enabled or rolled back.
        if(!install?.enabled)return invalidate();
        const {roleId,releaseId}=JSON.parse(row.config_json);
        if(releaseId!==install.release_id)return invalidate();
        let source:string;
        try{ source=await watchSource(tx,{entity,installId,releaseId}); }
        catch{ return invalidate(); }
        const scores=await operationsSeries(tx,entity,source,"Admin");
        if(!scores.some(s=>s.review===true))return;
        const role=(await listBusinessRoles(tx,entity,false)).find(r=>r.id===roleId);
        if(!role)return "uncovered";
        const users=(await listSeedRows(tx,"users:users")).rows;
        const access=(await listSeedRows(tx,"users:entity-access")).rows;
        const eligible=(await listRoleAssignments(tx,entity)).filter(a=>{
          if(a.businessRoleId!==roleId || !assignmentActiveAt(a,at))return false;
          const person=users.find(u=>u.id===a.userId);
          if(!person || person.cells[4]!=="Active" || users.filter(u=>u.cells[1]===person.cells[1]).length!==1)return false;
          const grants=access.filter(g=>g.cells[1]===person.cells[1]);
          // No entity-access row means default-business access:
          // getEntityAccess/listProcessUsers grant Entity 1 then.
          if(grants.length===0)return entity==="Entity 1";
          return grants.length===1 && String(grants[0].cells[2]).split(",").map(e=>e.trim()).includes(entity);
        });
        const holder=eligible.find(a=>a.kind==="primary")??eligible.find(a=>a.kind==="backup");
        if(!holder)return "uncovered";
        const dedupe=JSON.stringify([binding,installId,holder.userId,at.slice(0,10)]);
        const inserted=await tx.prepare(`INSERT INTO notification_outbox
          (id,entity,recipient_user_id,kind,subject,body,payload_json,dedupe_key,created_at)
          VALUES (?,?,?,'supplier-review','Supplier review due','Ask the purchasing admin to review supplier performance.',?,?,?)
          ON CONFLICT(entity,dedupe_key) DO NOTHING RETURNING id`)
          .get(randomUUID(),entity,holder.userId,JSON.stringify({installId,roleId}),dedupe,at);
        if(inserted)return "queued";
      });
      if(result)summary[result]++;
    }catch{summary.failed++;}
  }
  if(summary.failed || summary.uncovered)console.warn("Supplier reviews need attention",summary);
  return summary;
}
