// Purchasing and inventory ledger (A-plan 27, Dec 20, 2026).
//
// Append-only stock movements with reversal links: purchase request
// to approved PO to partial receipts to location stock to production
// consumption to vendor return. Duplicate receipts are blocked by
// receipt key, unsupported negative stock is blocked, and money is
// integer cents throughout so inventory, job, and payable totals
// reconcile to the cent. Receipts carry the PO unit cost. Issues
// never take a caller-supplied cost: consumption (and an
// unattributed vendor return) is valued at the pool's weighted
// average carrying value, a vendor return attributed to one PO at
// that PO's receipt cost, and an issue that exhausts the pool
// clears its carrying value to exactly zero, so zero units can
// never carry a nonzero (or negative) value. Lots, taxes, and
// scrap are out of scope here.
//
// Received quantities are scoped to one purchase order: a receipt
// movement persists the PO it was received against, and only that
// PO's receipts count toward its ordered quantity, so a second PO
// for the same item at the same location starts from zero received
// instead of inheriting the first PO's receipts. On-hand stays an
// item-and-location pool across every PO, because stock on the
// shelf is fungible: issuing checks the pool, never one PO.

export type StockMovementKind = "receipt" | "consumption" | "vendor-return" | "reversal";

export type StockMovement = {
  id: string;
  kind: StockMovementKind;
  itemId: string;
  locationId: string;
  quantity: number;
  unitCostCents: number;
  /**
   * Total carrying value this movement moves, in cents. Set on
   * every movement written now, because a weighted-average issue
   * total need not divide evenly by quantity; unitCostCents is
   * then the rounded per-unit figure. Absent on legacy movements,
   * whose value is quantity times unitCostCents.
   */
  valueCents?: number;
  /** Receipt key, job id, or vendor bill reference, by kind. */
  reference: string;
  /**
   * The purchase order this movement belongs to. Always set on a
   * receipt, copied onto its reversal, and set on a consumption or
   * vendor return when the caller attributes it to one PO. Absent
   * on legacy movements written before PO scoping: an unattributed
   * receipt still counts toward item/location on-hand, but toward
   * no PO's received quantity, because which PO it fulfilled is
   * unknown and guessing would credit every PO for it.
   */
  purchaseOrderId?: string;
  reversesId?: string;
  at: string;
};

export type PurchaseOrder = {
  id: string;
  itemId: string;
  locationId: string;
  quantity: number;
  unitCostCents: number;
  approved: boolean;
};

export class PurchasingError extends Error {
  status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.name = "PurchasingError";
    this.status = status;
  }
}

function whole(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new PurchasingError(`${label} must be a positive whole number.`, 400);
  }
  return value;
}

/** Carrying value a movement moves: its recorded total when it
 *  has one, else quantity times unit cost (legacy movements). */
function movementValueCents(m: StockMovement): number {
  return m.valueCents ?? m.quantity * m.unitCostCents;
}

function purchaseOrderIdOf(po: PurchaseOrder): string {
  const id = typeof po?.id === "string" ? po.id.trim() : "";
  if (!id) {
    throw new PurchasingError(
      "A purchase order needs its id, so receipts can be scoped to it instead of to the item and location.",
      400
    );
  }
  return id;
}

/** Net quantity received against one PO: its receipt movements,
 *  less reversals of those receipts. Receipts for another PO, and
 *  legacy receipts with no PO recorded, do not count here even
 *  when the item and location match. */
function receivedQuantityForPo(movements: StockMovement[], purchaseOrderId: string): number {
  let received = 0;
  for (const m of movements) {
    if (m.kind === "receipt" && m.purchaseOrderId === purchaseOrderId) {
      received += m.quantity;
    } else if (m.kind === "reversal") {
      const original = movements.find((o) => o.id === m.reversesId);
      if (original?.kind === "receipt" && original.purchaseOrderId === purchaseOrderId) {
        received -= m.quantity;
      }
    }
  }
  return received;
}

/** Receive against an approved PO. Partial receipts accumulate
 * against that PO only, a replayed receipt key returns the first
 * movement, and receiving more than ordered is refused. The same
 * receipt key presented for a different PO is a conflict, never a
 * duplicate of the other PO's receipt and never a second receipt. */
export function receiveStock(input: {
  po: PurchaseOrder;
  movements: StockMovement[];
  receiptKey: string;
  quantity: number;
  at: string;
}): { movement: StockMovement; duplicate: boolean; receivedTotal: number; remainingToReceive: number } {
  const purchaseOrderId = purchaseOrderIdOf(input.po);
  if (!input.po.approved) throw new PurchasingError("This purchase order is not approved yet.", 403);
  if (!input.receiptKey.trim()) throw new PurchasingError("A receipt key is required.", 400);
  const prior = input.movements.find((m) => m.kind === "receipt" && m.reference === input.receiptKey);
  if (prior && prior.purchaseOrderId !== purchaseOrderId) {
    throw new PurchasingError(
      "That receipt key was already used for a different purchase order. Review it before receiving again."
    );
  }
  const receivedTotal = receivedQuantityForPo(input.movements, purchaseOrderId);
  if (prior) {
    return { movement: prior, duplicate: true, receivedTotal, remainingToReceive: input.po.quantity - receivedTotal };
  }
  const quantity = whole(input.quantity, "Receipt quantity");
  if (receivedTotal + quantity > input.po.quantity) {
    throw new PurchasingError(
      `Receiving ${quantity} would exceed the ordered ${input.po.quantity} (${receivedTotal} already received).`
    );
  }
  const movement: StockMovement = {
    id: `mov-${input.receiptKey}`,
    kind: "receipt",
    itemId: input.po.itemId,
    locationId: input.po.locationId,
    quantity,
    unitCostCents: input.po.unitCostCents,
    valueCents: quantity * input.po.unitCostCents,
    reference: input.receiptKey,
    purchaseOrderId,
    at: input.at,
  };
  return {
    movement,
    duplicate: false,
    receivedTotal: receivedTotal + quantity,
    remainingToReceive: input.po.quantity - receivedTotal - quantity,
  };
}

/** On-hand by item and location from the movement ledger alone.
 *  This is the shelf pool across every purchase order; PO scoping
 *  applies to received quantities, never to what is on hand. */
export function stockOnHand(movements: StockMovement[], itemId: string, locationId: string) {
  let quantity = 0;
  let valueCents = 0;
  for (const m of movements) {
    if (m.itemId !== itemId || m.locationId !== locationId) continue;
    let sign = m.kind === "receipt" ? 1 : -1;
    if (m.kind === "reversal") {
      const original = movements.find((o) => o.id === m.reversesId);
      sign = original?.kind === "receipt" ? -1 : 1;
    }
    quantity += sign * m.quantity;
    valueCents += sign * movementValueCents(m);
  }
  return { quantity, valueCents };
}

/** Cost of a vendor return attributed to one PO, derived from
 *  that PO's own receipts in the pool (net of receipt reversals):
 *  the vendor credits what that PO paid, not the pool average and
 *  never a caller-supplied figure. Refused when the PO has no
 *  receipts here to derive from, or when net returns attributed
 *  to it would exceed what it received. */
function vendorReturnCostCents(input: {
  movements: StockMovement[];
  itemId: string;
  locationId: string;
  purchaseOrderId: string;
  quantity: number;
}): number {
  let receivedQuantity = 0;
  let receivedValueCents = 0;
  let returnedQuantity = 0;
  for (const m of input.movements) {
    if (m.itemId !== input.itemId || m.locationId !== input.locationId) continue;
    if (m.kind === "reversal") {
      const original = input.movements.find((o) => o.id === m.reversesId);
      if (!original || original.purchaseOrderId !== input.purchaseOrderId) continue;
      if (original.kind === "receipt") {
        receivedQuantity -= m.quantity;
        receivedValueCents -= movementValueCents(m);
      } else if (original.kind === "vendor-return") {
        returnedQuantity -= m.quantity;
      }
    } else if (m.purchaseOrderId !== input.purchaseOrderId) {
      continue;
    } else if (m.kind === "receipt") {
      receivedQuantity += m.quantity;
      receivedValueCents += movementValueCents(m);
    } else if (m.kind === "vendor-return") {
      returnedQuantity += m.quantity;
    }
  }
  if (receivedQuantity <= 0) {
    throw new PurchasingError(
      `Cannot value this vendor return: no receipts for purchase order ${input.purchaseOrderId} ` +
        `at this location to derive its cost from. Attribute it to the PO it was received on, or leave it unattributed.`
    );
  }
  if (returnedQuantity + input.quantity > receivedQuantity) {
    throw new PurchasingError(
      `Returning ${input.quantity} would exceed the ${receivedQuantity} received on purchase order ` +
        `${input.purchaseOrderId} (${returnedQuantity} already returned).`
    );
  }
  return Math.max(0, Math.round((receivedValueCents * input.quantity) / receivedQuantity));
}

/** Consume stock into production or return unused stock to the
 * vendor. Both refuse to drive a location negative. The pool
 * checked is item and location across every PO; purchaseOrderId
 * only attributes the movement to one PO for reconciliation.
 *
 * The issue value is always derived here, never taken from the
 * caller: consumption and unattributed vendor returns move at
 * the pool's weighted average carrying value, a vendor return
 * attributed to one PO at that PO's receipt cost, and an issue
 * that exhausts the pool takes the whole remaining carrying
 * value so zero units are left valued at exactly zero. A legacy
 * unitCostCents in the input is ignored, whatever it says. */
export function issueStock(input: {
  movements: StockMovement[];
  kind: "consumption" | "vendor-return";
  itemId: string;
  locationId: string;
  quantity: number;
  /** @deprecated Ignored. Issue value is derived from carrying
   *  value; a caller-supplied cost must not revalue stock. */
  unitCostCents?: number;
  reference: string;
  purchaseOrderId?: string;
  at: string;
}): { movement: StockMovement; costCents: number; remaining: { quantity: number; valueCents: number } } {
  const quantity = whole(input.quantity, "Quantity");
  if (!input.reference.trim()) throw new PurchasingError("A job or vendor reference is required.", 400);
  const purchaseOrderId = input.purchaseOrderId?.trim() ? input.purchaseOrderId.trim() : undefined;
  const onHand = stockOnHand(input.movements, input.itemId, input.locationId);
  if (quantity > onHand.quantity) {
    throw new PurchasingError(
      `Only ${onHand.quantity} on hand at this location; issuing ${quantity} would drive stock negative.`
    );
  }
  // An attributed vendor return is validated against its PO even
  // when it exhausts the pool, so an unknown or over-returned PO
  // is refused rather than credited the whole carrying value.
  const poReturnCostCents =
    input.kind === "vendor-return" && purchaseOrderId
      ? vendorReturnCostCents({
          movements: input.movements,
          itemId: input.itemId,
          locationId: input.locationId,
          purchaseOrderId,
          quantity,
        })
      : null;
  let costCents: number;
  if (quantity === onHand.quantity) {
    // Exhausting the pool clears its carrying value to zero,
    // whatever rounding or legacy valuation left in it.
    costCents = onHand.valueCents;
  } else if (poReturnCostCents !== null) {
    costCents = poReturnCostCents;
    // Units remain after this return, so their carrying value
    // must not go negative even if this PO cost more than the
    // pool average the earlier issues left behind.
    if (onHand.valueCents >= 0) costCents = Math.min(costCents, onHand.valueCents);
  } else {
    costCents =
      onHand.valueCents <= 0
        ? 0
        : Math.round((onHand.valueCents * quantity) / onHand.quantity);
  }
  const movement: StockMovement = {
    id: `mov-${input.kind}-${input.reference}-${input.movements.length + 1}`,
    kind: input.kind,
    itemId: input.itemId,
    locationId: input.locationId,
    quantity,
    unitCostCents: Math.round(costCents / quantity),
    valueCents: costCents,
    reference: input.reference,
    ...(purchaseOrderId ? { purchaseOrderId } : {}),
    at: input.at,
  };
  return {
    movement,
    costCents,
    remaining: {
      quantity: onHand.quantity - quantity,
      valueCents: onHand.valueCents - costCents,
    },
  };
}

/** Reverse a movement with a linked compensating movement. The
 * original stays in the ledger; history is never edited. The
 * reversal carries the original's purchase order, so reversing a
 * receipt frees that PO's remaining quantity and no other PO's.
 * Reversing a receipt takes stock back out of the item-and-location
 * pool, so it is refused when that pool no longer holds enough:
 * units already consumed into production or returned to the vendor
 * cannot be un-received, and the reversal must not drive stock
 * negative any more than an issue may. The pool is what counts,
 * not the receipt's own PO, because shelf stock is fungible. */
export function reverseMovement(input: {
  movements: StockMovement[];
  movementId: string;
  at: string;
}): StockMovement {
  const original = input.movements.find((m) => m.id === input.movementId);
  if (!original) throw new PurchasingError("That movement does not exist.", 404);
  if (original.kind === "reversal") {
    throw new PurchasingError(
      "A reversal cannot itself be reversed. Reverse the original movement it compensates, or record a new movement."
    );
  }
  if (input.movements.some((m) => m.kind === "reversal" && m.reversesId === original.id)) {
    throw new PurchasingError("That movement was already reversed.");
  }
  if (original.kind === "receipt") {
    const onHand = stockOnHand(input.movements, original.itemId, original.locationId);
    if (original.quantity > onHand.quantity) {
      throw new PurchasingError(
        `Only ${onHand.quantity} on hand at this location; reversing this receipt of ${original.quantity} would drive stock negative. ` +
          `Some of the received stock has already been consumed or returned, so the receipt cannot be reversed until enough stock is back on hand.`
      );
    }
  }
  return {
    id: `mov-reversal-${original.id}`,
    kind: "reversal",
    itemId: original.itemId,
    locationId: original.locationId,
    quantity: original.quantity,
    unitCostCents: original.unitCostCents,
    ...(original.valueCents !== undefined ? { valueCents: original.valueCents } : {}),
    reference: original.reference,
    ...(original.purchaseOrderId ? { purchaseOrderId: original.purchaseOrderId } : {}),
    reversesId: original.id,
    at: input.at,
  };
}

/**
 * Reconcile the ledgers for one PO. Received value and quantity
 * are this PO's receipts only. Production cost and vendor credit
 * count movements attributed to this PO, plus legacy movements
 * with no PO recorded, which predate attribution; a movement
 * attributed to a different PO never counts here. On-hand quantity
 * and value stay the item-and-location pool across every PO, and
 * balanced checks that pool: pool on-hand equals everything
 * received into the pool, less production and vendor returns,
 * plus the net of reversals. The payable is this PO's net
 * received value less its net vendor credit, so a reversed
 * receipt or a reversed vendor return moves it back.
 */
export function reconcilePurchasing(input: {
  po: PurchaseOrder;
  movements: StockMovement[];
}) {
  const purchaseOrderId = purchaseOrderIdOf(input.po);
  const pool = input.movements.filter(
    (m) => m.itemId === input.po.itemId && m.locationId === input.po.locationId
  );
  const mine = pool.filter((m) => m.purchaseOrderId === purchaseOrderId);
  const attributedOrLegacy = pool.filter(
    (m) => m.purchaseOrderId === purchaseOrderId || !m.purchaseOrderId
  );
  const sum = (rows: StockMovement[], kind: StockMovementKind) =>
    rows.filter((m) => m.kind === kind).reduce((s, m) => s + movementValueCents(m), 0);
  const receivedCents = sum(mine, "receipt");
  const receivedQuantity = receivedQuantityForPo(input.movements, purchaseOrderId);
  const productionCostCents = sum(attributedOrLegacy, "consumption");
  const vendorCreditCents = sum(attributedOrLegacy, "vendor-return");
  const onHand = stockOnHand(pool, input.po.itemId, input.po.locationId);
  const reversalNetFor = (rows: StockMovement[]) =>
    rows
      .filter((m) => m.kind === "reversal")
      .reduce((s, m) => {
        const original = input.movements.find((o) => o.id === m.reversesId);
        const cents = movementValueCents(m);
        return s + (original?.kind === "receipt" ? -cents : cents);
      }, 0);
  const reversalCentsFor = (kind: StockMovementKind) =>
    pool
      .filter((m) => m.kind === "reversal")
      .filter((m) => {
        const original = input.movements.find((o) => o.id === m.reversesId);
        if (original?.kind !== kind) return false;
        // A receipt reversal belongs to the receipt's PO. Other
        // reversals follow the same attribution as the movement
        // they reverse: this PO, or legacy with no PO recorded.
        return kind === "receipt"
          ? original.purchaseOrderId === purchaseOrderId
          : original.purchaseOrderId === purchaseOrderId || !original.purchaseOrderId;
      })
      .reduce((s, m) => s + movementValueCents(m), 0);
  const poolReceivedCents = sum(pool, "receipt");
  const poolProductionCents = sum(pool, "consumption");
  const poolVendorCents = sum(pool, "vendor-return");
  return {
    purchaseOrderId,
    receivedQuantity,
    remainingToReceive: input.po.quantity - receivedQuantity,
    receivedCents,
    productionCostCents,
    vendorCreditCents,
    onHandQuantity: onHand.quantity,
    onHandValueCents: onHand.valueCents,
    payableCents:
      receivedCents - reversalCentsFor("receipt") -
      (vendorCreditCents - reversalCentsFor("vendor-return")),
    balanced:
      onHand.valueCents ===
      poolReceivedCents - poolProductionCents - poolVendorCents + reversalNetFor(pool),
  };
}
