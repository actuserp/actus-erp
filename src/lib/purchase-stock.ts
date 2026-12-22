import type { ActusDb } from "./db";
import { receiveStock, issueStock, reverseMovement, reconcilePurchasing, PurchasingError,
  type PurchaseOrder, type StockMovement } from "./purchasing-ledger";

type Operation = {
  projectId?:string; defects?:number; incorrect?:number; orderedOn?:string;
  requestId: string; poId: string; itemId: string; locationId: string;
  ordered: number; quantity: number; kind: StockMovement["kind"]; reference: string;
};
type Entry = { input: Operation; po: PurchaseOrder; movement: StockMovement };

async function catalog(db: ActusDb, entity: string, key: string) {
  const table = key==="projects"?"projects:projects":"purchasing:" + key;
  const schema = await db.prepare("SELECT cols FROM seed_dbs WHERE key=?").get<{cols:string}>(table);
  if (!schema) return [];
  const labels = (JSON.parse(schema.cols) as string[][]).map(c => c[0]);
  const rows = await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key=?").all<{id:string;cells:string}>(table);
  return rows.flatMap(r => {
    const cells = JSON.parse(r.cells);
    const get = (label:string) => labels.includes(label) ? cells[labels.indexOf(label)+1] : undefined;
    if (get("Entity") !== entity) return [];
    return [{ id:r.id, label:String(cells[1]), status:String(get("Status") ?? ""),
      cents:Math.round(Number(get("Total") ?? 0)*100) }];
  });
}

export async function purchaseStock(db: ActusDb, entity: string, actor: string, op?: Operation) {
  return db.withTransaction(async tx => {
    await tx.prepare("SELECT pg_advisory_xact_lock(hashtext(?))").get("stock:"+entity);
    const projects = await catalog(tx,entity,"projects");
    const orders = await catalog(tx, entity, "purchase-orders");
    const items = await catalog(tx, entity, "products-and-stock");
    const locations = await catalog(tx, entity, "locations");
    const rows = await tx.prepare("SELECT entry_json FROM purchase_movements WHERE entity=? ORDER BY sequence_no")
      .all<{entry_json:string}>(entity);
    const entries: Entry[] = rows.map(r => JSON.parse(r.entry_json));
    const movements = entries.map(e => e.movement);
    const terms = new Map(entries.map(e => [e.po.id,e.po]));
    if (op) {
      const {poId, itemId, locationId, ordered, quantity, kind, requestId, reference} = op;
      const input:Operation = {poId, itemId, locationId, ordered, quantity, kind, requestId, reference};
      if (kind==="consumption" && op.projectId) input.projectId=op.projectId;
      if (kind==="receipt") {
        for(const k of ["defects","incorrect"] as const){
          const count=op[k];
          if(count===undefined)continue;
          if(!Number.isSafeInteger(count)||count<0||count>quantity)throw new PurchasingError("Inspection counts must be whole units within the receipt.",400);
          input[k]=count;
        }
        if(op.orderedOn){
          const d=new Date(op.orderedOn);
          if(typeof op.orderedOn!=="string" || !Number.isFinite(+d) || d.toISOString().slice(0,10)!==op.orderedOn || +d>Date.now())
            throw new PurchasingError("Use an order date on or before today.",400);
          input.orderedOn=op.orderedOn;
        }
      }
      if (!actor || typeof requestId !== "string" || !/^[a-zA-Z0-9_-]{8,80}$/.test(requestId) ||
          typeof reference !== "string" || !reference.trim() || reference.length > 180 ||
          !Number.isSafeInteger(ordered) || ordered <= 0 || !Number.isSafeInteger(quantity) || quantity <= 0)
        throw new PurchasingError("Use a reference and positive whole units.",400);
      const prior = entries.find(e => e.input.requestId === requestId);
      if (prior && JSON.stringify(prior.input) !== JSON.stringify(input)) throw new PurchasingError("Retry does not match the original request.",409);
      if (!prior) {
        if(input.projectId && !projects.some(p=>p.id===input.projectId))throw new PurchasingError("Select a project from this business.",400);
        const order = orders.find(o=>o.id === poId);
        const saved = terms.get(poId);
        // Corrections (consumption, vendor return, reversal) run from the
        // persisted PO snapshot, so deleting the PO, product or location
        // record cannot strand stock that still needs correcting. A new
        // receipt still requires the live order, product and location.
        const correction = Boolean(saved) && kind !== "receipt";
        if (!correction && (!order || !items.some(i=>i.id===itemId) || !locations.some(l=>l.id===locationId)))
          throw new PurchasingError("Choose an order, product and location in this business.",400);
        if (!saved && (kind !== "receipt" || !["Ordered","Approved","Shipped"].includes(order?.status ?? "")))
          throw new PurchasingError("Start with a receipt on an approved, ordered or shipped PO.",400);
        if (saved && (saved.itemId !== itemId || saved.locationId !== locationId || saved.quantity !== ordered))
          throw new PurchasingError("Order terms are fixed at the first receipt.",409);
        const po = saved ?? {id:poId,itemId,locationId,quantity:ordered,unitCostCents:(order?.cents ?? 0)/ordered,approved:true};
        if (!Number.isSafeInteger(po.unitCostCents) || po.unitCostCents <= 0 || (!correction && !Number.isSafeInteger(order?.cents)))
          throw new PurchasingError("The single-product total must divide into whole cents.",400);
        if (kind === "receipt" && (!order || po.unitCostCents*ordered !== order.cents ||
            !["Approved","Ordered","Shipped"].includes(order.status)))
          throw new PurchasingError("Check the order status and total before receiving.",409);
        if (kind !== "reversal" && entries.some(e=>e.input.poId===poId && e.input.kind===kind && e.input.reference===reference))
          throw new PurchasingError("That order reference was already used for this action.",409);
        const at = new Date().toISOString();
        let movement: StockMovement;
        if (kind === "receipt") {
          movement = receiveStock({po,movements,receiptKey:requestId,quantity,at}).movement;
        } else if (kind === "consumption" || kind === "vendor-return") {
          movement = issueStock({movements,kind,itemId,locationId,quantity,reference:requestId,purchaseOrderId:poId,at}).movement;
        } else if (kind === "reversal") {
          if (!entries.some(e=>e.po.id===poId && e.movement.id===reference))
            throw new PurchasingError("Choose a movement of this order.",400);
          movement = reverseMovement({movements,movementId:reference,at});
        } else throw new PurchasingError("Unknown stock action.",400);
        const entry = {input,po,movement};
        movements.push(movement);
        if (!reconcilePurchasing({po,movements}).balanced) throw new PurchasingError("Stock valuation did not reconcile.",409);
        await tx.prepare("INSERT INTO purchase_movements (entity,request_id,sequence_no,po_id,actor_id,entry_json) VALUES (?,?,?,?,?,?)")
          .run(entity,requestId,entries.length+1,poId,actor,JSON.stringify(entry));
        entries.push(entry);
        terms.set(poId,po);
      }
    }
    return {orders,items,locations,projects,entries,balances:[...terms.values()].map(po=>({po,...reconcilePurchasing({po,movements})}))};
  });
}
