import type { ActusDb } from "./db";
import { isPublicContent, PUBLIC_SLUG, publicationSlug as slugOf } from "./website/publication";
import { entityTag } from "./website/ownership";
import { parsePuckBody } from "./website/puck-data";
import { listSeedRows } from "./website/store";
import { composePersonalWidget } from "./personal-widget";

export const reports = {
  "ops:suppliers":"Supplier score (%) · on-time completion, quality and accuracy",
  "ops:lead":"Average lead time (days) · completed orders with an order date",
  "ops:sales":"Accepted quotes · next action",
  "ops:jobs":"Project material cost · allocated consumption after reversals",
  "ops:handoffs":"Process transfers awaiting acceptance",
  "ops:website":"Website drafts · publication checks",
} as const;
export function isReport(source:string):source is keyof typeof reports {
  return Object.hasOwn(reports,source);
}

// The model selects typed blocks, never SQL, HTML, secrets or permissions.
export const designPrompt = `Return only a JSON object with name (2-60 ASCII letters, digits or spaces), fields (array of up to 16 strings such as Supplier, Units:number or Due:date), reports (array of supported keys), threshold (integer 1-100, default 85 for supplier score). Available read-only reports: ${JSON.stringify(reports)}. Use both supplier reports for supplier performance. Forms save personal entries only. Supplier threshold notices are available only after creating a team copy and explicitly selecting a role. Never choose a recipient. No automatic emails, writes to ERP tables or executable code. If a requested feature cannot be expressed, respond with {"unsupported":"explain limitation"}. No markdown.`;
export function compileDesign(spec:unknown) {
  if (!spec || typeof spec!=="object") throw Error("Expected a widget design.");
  const {name,fields=[],reports:sources=[],threshold=85,unsupported}=spec as Record<string,unknown>;
  if (typeof unsupported==="string") throw Error(unsupported.slice(0,300));
  if (typeof name!=="string" || !/^[a-z0-9][a-z0-9 ]{1,59}$/i.test(name) ||
    !Array.isArray(fields) || fields.length>16 ||
    !fields.every(f=>typeof f==="string" && f.length<=80 && !/[\r\n]/.test(f)) ||
    !Array.isArray(sources) || sources.length>6 || new Set(sources).size!==sources.length ||
    !sources.every(s=>typeof s==="string" && isReport(s)) || (!fields.length && !sources.length) ||
    typeof threshold!=="number" || !Number.isInteger(threshold) || threshold<1 || threshold>100)
    throw Error("Use a name, valid fields or supported reports and a score threshold from 1 to 100.");
  const form=composePersonalWidget(name,fields.length?fields.join("\n"):"Note");
  const charts=sources.map(s=>({type:"chart",title:reports[s as keyof typeof reports],
    source:s==="ops:suppliers"?s+"/"+threshold:s}));
  return {...form,parentKey:sources.some(s=>s==="ops:suppliers" || s==="ops:lead")?"purchasing":sources.length?"reporting":form.parentKey,
    description:"Private workspace for "+name,permissions:["network:none",
    ...(charts.length?["records:read-counts"]:[]),...(fields.length?["data:read-own","data:write-own"]:[])],
    blocks:[...charts,...(fields.length?form.blocks:[])]};
}
/** Any chart block reading an operational (ops:) report. */
export function manifestHasOpsSource(manifest:{blocks?:{source?:string}[]}):boolean {
  return (manifest.blocks??[]).some(b=>typeof b.source==="string" && reportKey(b.source)!==null);
}
/**
 * Central Admin gate for operational dashboards: every path that
 * submits, saves, installs, adopts, or updates a manifest with an
 * ops: source requires an Admin actor. A missing role fails
 * closed, so a new caller cannot forget the check.
 */
export function assertOpsAdmin(manifest:{blocks?:{source?:string}[]},role?:string):void {
  if(manifestHasOpsSource(manifest) && role!=="Admin")
    throw Error("Operational dashboards currently require an Admin.");
}
export function reportKey(source:string) {
  const key=source.replace(/^ops:suppliers\/(100|[1-9]\d?)$/,"ops:suppliers");
  return isReport(key)?key:null;
}
type Point={label:string;value:number;review?:boolean};
function day(s:string) {
  const ms=Date.parse(s+"T00:00:00Z");
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0,10)===s ? ms/86400000 : NaN;
}
export async function operationsSeries(db:ActusDb, entity:string, source:string, role:string, now=new Date()):Promise<Point[]> {
  const key=reportKey(source);
  if (!entity.trim() || role!=="Admin" || !key) throw Error("Administrator access required for operational reports.");
  const rows=async (table:string,website=false)=>{
    const data=await listSeedRows(db,table);
    if(!data.cols.includes("Entity")) throw Error("Missing business ownership column.");
    // Website rows with a blank Entity cell belong to the default
    // business (entityTag), exactly as publishing treats them, so
    // the report covers the same records instead of dropping them.
    return data.rows.filter(r=>website
      ? entityTag(r.get("Entity"))===entityTag(entity)
      : r.get("Entity")===entity);
  };
  if(key==="ops:handoffs") {
    const pending=await db.prepare("SELECT status,accept_by FROM process_run_transfers WHERE entity=? AND status IN ('pending-acceptance','escalated')")
      .all<{status:string;accept_by:string}>(entity);
    const escalated=pending.filter(r=>r.status==="escalated").length;
    const late=pending.filter(r=>r.status!=="escalated" && Date.parse(r.accept_by)<now.getTime()).length;
    return [{label:"Pending",value:pending.length-escalated-late},{label:"Overdue",value:late},{label:"Escalated",value:escalated}];
  }
  if(key==="ops:sales"){
    const quotes=await rows("sales:quotes-and-proposals"), orders=await rows("sales:sales-orders"), invoices=await rows("accounting:invoices-and-payments");
    const counts={"Create order":0,"Fulfill order":0,"Invoice":0,"Collect":0,"Review totals":0,"Settled":0};
    const amount=(raw:string)=>raw.trim()?Math.round(Number(raw)*100):NaN;
    for(const q of quotes.filter(q=>q.get("Status")==="Accepted")){
      const linked=orders.filter(o=>o.get("Quote")==="@sb:sales:quotes-and-proposals:"+q.id);
      if(!linked.length){counts["Create order"]++;continue;}
      if(linked.some(o=>!["Delivered","Completed","Fulfilled","Invoiced"].includes(o.get("Status")))){counts["Fulfill order"]++;continue;}
      const groups=linked.map(o=>invoices.filter(i=>i.get("Sales order")==="@sb:sales:sales-orders:"+o.id));
      if(groups.some(g=>!g.length)){counts.Invoice++;continue;}
      const reconciles=linked.every((order,n)=>{
        const total=amount(order.get("Total"));
        const billed=groups[n].map(i=>amount(i.get("Amount")));
        return Number.isSafeInteger(total) && total>0 && billed.every(v=>Number.isSafeInteger(v) && v>0) &&
          billed.reduce((a,b)=>a+b,0)===total;
      });
      if(!reconciles || linked.reduce((v,o)=>v+amount(o.get("Total")),0)!==amount(q.get("Total"))){
        counts["Review totals"]++;continue;
      }
      if(groups.flat().some(i=>i.get("Status")!=="Paid" || amount(i.get("Amount paid"))!==amount(i.get("Amount")) || !i.get("Amount owed").trim() || Number(i.get("Amount owed"))!==0))counts.Collect++;
      else counts.Settled++;
    }
    return Object.entries(counts).map(([label,value])=>({label,value}));
  }
  if(key==="ops:website"){
    const sites=await rows("website:sites",true);
    const output:Point[]=[];
    const pages=await rows("website:pages",true),posts=await rows("website:posts",true);
    const all=[...pages,...posts].filter(r=>isPublicContent({status:r.get("Status"),publishAt:r.get("Publish at"),unpublishAt:r.get("Unpublish at")},now));
    const siteId=(ref:string)=>{
      const matches=sites.filter(s=>s.id===ref || s.get("Site")===ref);
      return matches.length===1?matches[0].id:null;
    };

    for(const type of ["pages","posts"]){
      const content=type==="pages"?pages:posts;
      const drafts=content.filter(r=>r.get("Status")==="Draft");
      const flagged=drafts.filter(r=>{
        const site=siteId(r.get("Site")),slug=slugOf(r.get("Slug"));
        return !site || !PUBLIC_SLUG.test(slug) || !parsePuckBody(r.get("Body")) ||
          all.some(x=>x!==r && (!x.get("Site").trim() || siteId(x.get("Site"))===site) && slugOf(x.get("Slug"))===slug);
      });
      output.push({label:"Draft "+type,value:drafts.length},{label:"Check "+type,value:flagged.length});
    }
    return output;
  }
  const entries=(await db.prepare("SELECT entry_json FROM purchase_movements WHERE entity=? ORDER BY sequence_no").all<{entry_json:string}>(entity))
    .map(r=>JSON.parse(r.entry_json) as {input:{poId:string;projectId?:string;ordered:number;defects?:number;incorrect?:number;orderedOn?:string};movement:import("./purchasing-ledger").StockMovement});
  const reversed=new Set(entries.map(e=>e.movement.reversesId).filter(Boolean));
  const active=entries.filter(e=>!reversed.has(e.movement.id));
  if(key==="ops:jobs"){
    const projects=await rows("projects:projects");
    return projects.flatMap(p=>{
      const costs=active.filter(e=>e.movement.kind==="consumption" && e.input.projectId===p.id);
      return costs.length?[{label:p.get("Project"),value:costs.reduce((v,e)=>v+(e.movement.valueCents??e.movement.quantity*e.movement.unitCostCents),0)/100}]:[];
    });
  }
  const suppliers=await rows("purchasing:suppliers-and-vendors"),orders=await rows("purchasing:purchase-orders");
  const threshold=Number(source.split("/")[1]??85);
  const points:Point[]=[];
  for(const supplier of suppliers){
    const scores:number[]=[],leads:number[]=[];
    let incomplete=0;
    for(const order of orders.filter(o=>o.get("Supplier")==="@sb:purchasing:suppliers-and-vendors:"+supplier.id)){
      const deliveries=active.filter(e=>e.input.poId===order.id && e.movement.kind==="receipt");
      if(!deliveries.length)continue;
      const units=deliveries.reduce((sum,e)=>sum+e.movement.quantity,0);
      if(units!==deliveries[0].input.ordered)continue;
      const received=day(deliveries[deliveries.length-1].movement.at.slice(0,10));
      const started=day(deliveries[0].input.orderedOn??"");
      if(received>=started)leads.push(received-started);
      const due=day(order.get("Due date"));
      if(!Number.isFinite(due+received) || deliveries.some(e=>e.input.defects==null || e.input.incorrect==null)){incomplete++;continue;}
      const bad=deliveries.reduce((sum,e)=>sum+Number(e.input.defects)+Number(e.input.incorrect),0);
      scores.push(100*((received<=due?1:0)+2-bad/units)/3);
    }
    const values=key==="ops:lead"?leads:scores;
    const value=Math.round(values.reduce((a,b)=>a+b,0)/values.length*10)/10;
    const label=supplier.get("Supplier");
    if(values.length)points.push({review:key==="ops:suppliers" && value<threshold,label:(key==="ops:suppliers" && value<threshold?"Review · ":"")+label+" ("+values.length+")",value});
    if(key==="ops:suppliers" && incomplete)points.push({label:label+" · unscored orders",value:incomplete});
  }
  return points;
}
