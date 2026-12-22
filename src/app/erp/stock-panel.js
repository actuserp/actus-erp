// The form stays in the existing Purchase Orders page and inherits the ERP write guard.
export function mountStockPanel(host, entity, request, canUse, esc) {
  const url = "/api/purchase-stock?entity=" + encodeURIComponent(entity);
  const money = cents => (cents / 100).toFixed(2);
  const choices = rows => rows.map(row => '<option value="' + esc(row.id) + '">' + esc(row.label) + '</option>').join("");
  const active = () => host.isConnected && canUse();
  host.innerHTML = '<details class="stock-panel"><summary>Stock movements</summary><div></div></details>';
  const panel = host.firstElementChild;
  const body = panel.querySelector("div");
  panel.ontoggle = async () => {
    if (!panel.open || !active() || body.dataset.loaded) return;
    body.textContent = "Loading stock ledger…";
    try {
      const data = await (await request(url)).json();
      if (!active()) return;
      if (data.error) throw Error(data.error);
      render(data, "", "");
      body.dataset.loaded = "true";
    } catch (err) { body.textContent = err.message; }
  };

  function render(data, selected, message) {
    const orders = data.orders.filter(o => ["Ordered","Approved","Shipped"].includes(o.status) || data.balances.some(b=>b.po.id===o.id));
    // Snapshot-backed orders stay available for corrections even after the
    // PO, product or location record is deleted; receipts still need live
    // records and are disabled for snapshot-only orders below.
    for (const b of data.balances) {
      if (!orders.some(o=>o.id===b.po.id))
        orders.push({id:b.po.id,label:b.po.id+" (deleted record)",status:"",cents:b.po.quantity*b.po.unitCostCents,snapshotOnly:true});
    }
    const items = [...data.items], locations = [...data.locations];
    for (const b of data.balances) {
      if (!items.some(i=>i.id===b.po.itemId)) items.push({id:b.po.itemId,label:b.po.itemId+" (deleted record)"});
      if (!locations.some(l=>l.id===b.po.locationId)) locations.push({id:b.po.locationId,label:b.po.locationId+" (deleted record)"});
    }
    if (!orders.length || !items.length || !locations.length) {
      body.textContent = "Add an ordered PO, product and purchasing location in this business first.";
      return;
    }
    body.innerHTML = `<p>For single-product orders only. Confirm the product, location and total ordered units on the first receipt. Unit cost comes from the PO total.</p>
      <form style="display:flex;flex-wrap:wrap;gap:12px;align-items:end">
      <label>Order<br><select name="poId">${choices(orders)}</select></label>
      <label>Product<br><select name="itemId">${choices(items)}</select></label>
      <label>Location<br><select name="locationId">${choices(locations)}</select></label>
      <label>Ordered units<br><input name="ordered" type="number" min="1" required style="width:105px"></label>
      <label>Action<br><select name="kind"><option value="receipt">Receive</option><option value="consumption">Use in production</option><option value="vendor-return">Return to vendor</option></select></label>
      <label>Units<br><input name="quantity" type="number" min="1" required style="width:78px"></label>
      <label>Delivery, job or credit reference<br><input name="reference" required maxlength="100"></label>
      <label data-job hidden>Project<br><select name="projectId"><option value="">Unallocated</option>${choices(data.projects||[])}</select></label>
      <fieldset data-inspection style="border:0;padding:0;flex-basis:100%;min-width:0"><legend>Delivery inspection · leave unknown counts blank</legend>
      <label>Order date <input name="orderedOn" type="date"></label>
      <label>Defective units <input name="defects" type="number" min="0" style="width:80px"></label>
      <label>Incorrect units <input name="incorrect" type="number" min="0" style="width:80px"></label></fieldset>
      <button class="btn btn-primary">Record movement</button></form>
      <p role="status"></p><div data-history></div><small>Movement totals exclude opening stock. Bills, journal entries and the PO status are managed separately.</small>`;
    const form = body.querySelector("form"), fields = form.elements;
    const status = body.querySelector('[role="status"]');
    status.textContent = message;
    if (selected) fields.poId.value = selected;
    const refresh = () => {
      const id = fields.poId.value;
      const balance = data.balances.find(b=>b.po.id===id);
      const snapshotOnly = !!orders.find(o=>o.id===id)?.snapshotOnly;
      fields.kind.querySelector('[value="receipt"]').disabled = snapshotOnly;
      if (snapshotOnly && fields.kind.value === "receipt") { fields.kind.value = "consumption"; fields.kind.onchange?.(); }
      for (const name of ["itemId","locationId","ordered"]) fields[name].disabled = !!balance;
      fields.ordered.value = balance ? balance.po.quantity : "";
      const history = body.querySelector("[data-history]");
      history.textContent = "Order total " + money(orders.find(o=>o.id===id).cents);
      if (!balance) return;
      fields.itemId.value = balance.po.itemId;
      fields.locationId.value = balance.po.locationId;
      history.append(" · Location stock " + balance.onHandQuantity + " (" + money(balance.onHandValueCents) +
        ") · Production cost " + money(balance.productionCostCents) + " · Vendor credit " + money(balance.vendorCreditCents) +
        " · Payable " + money(balance.payableCents));
      for (const entry of data.entries.filter(e=>e.po.id===id).reverse()) {
        const m = entry.movement;
        const line = document.createElement("p");
        line.textContent = m.at.slice(0,10) + " · " + m.kind + " · " + m.quantity + " units · " + entry.input.reference + " ";
        if (m.kind !== "reversal" && !data.entries.some(e=>e.movement.reversesId===m.id)) {
          const btn = document.createElement("button");
          btn.className = "btn"; btn.textContent = "Reverse";
          btn.onclick = () => {
            if (btn.textContent === "Reverse") { btn.textContent = "Confirm reversal"; return; }
            submit("reversal",m.id,1);
          };
          line.append(btn);
        }
        history.append(line);
      }
    };
    let busy = false, retryKey, previous;
    async function submit(kind,reference,quantity) {
      if (!active() || busy) return;
      const op = {kind,reference,quantity,ordered:Number(fields.ordered.value),poId:fields.poId.value,
        itemId:fields.itemId.value,locationId:fields.locationId.value};
      if(kind==="consumption" && fields.projectId.value) op.projectId=fields.projectId.value;
      if(kind==="receipt"){
        for(const k of ["defects","incorrect"]) if(fields[k].value!=="")op[k]=Number(fields[k].value);
        if(fields.orderedOn.value)op.orderedOn=fields.orderedOn.value;
      }
      const fingerprint = JSON.stringify(op);
      if (fingerprint !== previous) retryKey = crypto.randomUUID();
      previous = fingerprint;
      busy = true;
      status.textContent = "Saving…";
      try {
        const result = await (await request(url,{method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({...op,requestId:retryKey})})).json();
        if (result.error) throw Error(result.error);
        if (active()) render(result,op.poId,"Movement recorded.");
      } catch (err) { status.textContent = err.message; }
      finally { busy = false; }
    }
    fields.kind.onchange = () => {
      const inspection=form.querySelector("[data-inspection]");
      inspection.hidden=inspection.disabled=fields.kind.value!=="receipt";
      form.querySelector("[data-job]").hidden=fields.kind.value!=="consumption";
    };
    fields.poId.onchange = () => {
      for(const k of ["orderedOn","defects","incorrect","projectId","reference","quantity"])fields[k].value="";
      refresh();
    };
    form.onsubmit = ev => { ev.preventDefault(); submit(fields.kind.value, fields.reference.value.trim(), Number(fields.quantity.value)); };
    refresh();
  }
}
