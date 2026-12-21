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
// never carry a nonzero (or negative) value. When an attributed
// return's PO-priced vendor credit differs from the carrying
// value it can remove (exhausting a mixed-cost pool, or a PO cost
// above the value left after weighted-average consumption), the
// credit is preserved in full and the difference is recorded
// separately as a valuation difference, never discarded into
// the payable. Reversing a receipt after weighted-average
// consumption is the same shape: the payable unwinds the full
// receipt value, inventory removes only the carrying value the
// pool holds (an exhausting reversal clears it to exactly zero,
// a partial one never below zero), and the shortfall or surplus
// is that same separately recorded valuation difference, so a
// receipt reversal can never leave zero units carrying a
// nonzero value or any units carrying a negative one. Lots,
// taxes, and scrap are out of scope here.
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
   * then the rounded per-unit figure. On the reversal of a
   * receipt this is the carrying value actually removed from
   * the pool, which need not equal the original receipt value
   * after weighted-average consumption; the gap is
   * valuationDifferenceCents. Absent on legacy movements, whose
   * value is quantity times unitCostCents.
   */
  valueCents?: number;
  /**
   * Vendor returns only: the full credit against the payable, in
   * cents. For a return attributed to one PO this is that PO's
   * receipt cost, even when valueCents (the inventory carrying
   * value actually removed) is smaller or larger because earlier
   * weighted-average consumption left the pool carrying a
   * different value. Absent on legacy vendor returns, whose
   * credit is their movement value.
   */
  vendorCreditCents?: number;
  /**
   * The valuation difference to account for separately: the
   * amount settled against the payable less the inventory
   * carrying value (valueCents) the movement removes. On a
   * vendor return that is vendorCreditCents less valueCents (a
   * credit above the carrying value removed is positive, below
   * it negative; zero when they agree, which is every
   * unattributed return), copied onto the reversal of the
   * return so reversing it unwinds the credit and the
   * difference, not just the inventory value. On the reversal
   * of a receipt it is the original receipt value unwound from
   * the payable less the carrying value the reversal could
   * remove from the pool: positive when weighted-average
   * consumption left the pool carrying less than the receipt
   * (the shortfall), negative when it left more (the surplus
   * an exhausting reversal clears to zero), zero when the
   * reversal removes the receipt value exactly.
   */
  valuationDifferenceCents?: number;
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

/** Payable credit a vendor return carries: its recorded credit
 *  when it has one, else its movement value (legacy returns). */
function movementVendorCreditCents(m: StockMovement): number {
  return m.vendorCreditCents ?? movementValueCents(m);
}

/** Valuation difference a movement carries: amount settled
 *  against the payable less inventory value removed. Derived
 *  for movements that record a credit but no difference; zero
 *  for legacy movements, whose payable amount is their value. */
function movementValuationDifferenceCents(m: StockMovement): number {
  return (
    m.valuationDifferenceCents ??
    movementVendorCreditCents(m) - movementValueCents(m)
  );
}

/** Original receipt value a receipt reversal unwinds from the
 *  payable: the carrying value it removed plus its valuation
 *  difference. The two differ when weighted-average consumption
 *  left the pool carrying more or less than the receipt, and
 *  the payable must still unwind the receipt in full. Equals
 *  the movement value for a legacy reversal with no difference
 *  recorded. */
function receiptReversalValueCents(m: StockMovement): number {
  return movementValueCents(m) + movementValuationDifferenceCents(m);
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
 *  to it would exceed what it received.
 *
 *  Partial receipts at different costs make the per-unit credit
 *  a rounded share of the receipt total (three units received
 *  for 34, 33, and 33 cents credit 33 each if every return
 *  re-rounds 100 / 3, leaving a cent of payable on a fully
 *  returned PO). Net credits already issued against the PO are
 *  therefore tracked, net of vendor-return reversals, and the
 *  return that takes the last received unit allocates the
 *  receipt value still uncredited (34 in that case), so a fully
 *  returned PO's payable clears to exactly zero. No return
 *  credits more than the receipt value still uncredited. */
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
  // Net vendor credit already issued against this PO: credits
  // on its attributed returns, less the credit a reversal of
  // one of those returns unwinds. This is what lets the final
  // return allocate the exact uncredited remainder instead of
  // re-rounding the per-unit share.
  let netVendorCreditCents = 0;
  for (const m of input.movements) {
    if (m.itemId !== input.itemId || m.locationId !== input.locationId) continue;
    if (m.kind === "reversal") {
      const original = input.movements.find((o) => o.id === m.reversesId);
      if (!original || original.purchaseOrderId !== input.purchaseOrderId) continue;
      if (original.kind === "receipt") {
        receivedQuantity -= m.quantity;
        // The PO's received value drops by the whole receipt,
        // not just the carrying value the reversal removed from
        // the pool, or a later return would credit the
        // valuation difference a second time.
        receivedValueCents -= receiptReversalValueCents(m);
      } else if (original.kind === "vendor-return") {
        returnedQuantity -= m.quantity;
        netVendorCreditCents -= movementVendorCreditCents(m);
      }
    } else if (m.purchaseOrderId !== input.purchaseOrderId) {
      continue;
    } else if (m.kind === "receipt") {
      receivedQuantity += m.quantity;
      receivedValueCents += movementValueCents(m);
    } else if (m.kind === "vendor-return") {
      returnedQuantity += m.quantity;
      netVendorCreditCents += movementVendorCreditCents(m);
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
  const uncreditedCents = Math.max(0, receivedValueCents - netVendorCreditCents);
  if (returnedQuantity + input.quantity === receivedQuantity) {
    // The final return takes whatever receipt value is still
    // uncredited, absorbing the rounding the earlier partial
    // returns left behind.
    return uncreditedCents;
  }
  return Math.min(
    uncreditedCents,
    Math.max(0, Math.round((receivedValueCents * input.quantity) / receivedQuantity))
  );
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
 * unitCostCents in the input is ignored, whatever it says.
 *
 * costCents is the inventory carrying value the issue removes.
 * For an attributed vendor return that need not equal the
 * vendor credit: exhausting a mixed-cost pool removes whatever
 * carrying value weighted-average consumption left behind, and
 * a partial return cannot remove more carrying value than the
 * pool holds (the units left behind must not go negative), yet
 * the vendor still credits the full PO cost. The movement
 * therefore records valueCents (inventory), vendorCreditCents
 * (payable), and valuationDifferenceCents (credit less value)
 * separately, and the return value mirrors all three, so no
 * part of the PO-priced credit is discarded into the payable
 * and zero units still carry exactly zero value. */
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
}): {
  movement: StockMovement;
  /** Inventory carrying value removed (the movement's valueCents). */
  costCents: number;
  /** Full payable credit for a vendor return; 0 for consumption. */
  vendorCreditCents: number;
  /** Vendor credit less carrying value removed; 0 when they agree. */
  valuationDifferenceCents: number;
  remaining: { quantity: number; valueCents: number };
} {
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
  let vendorCreditCents = 0;
  if (poReturnCostCents !== null) {
    // The vendor credits the full PO cost, whatever carrying
    // value the pool has left to remove. Exhausting the pool
    // removes its whole remaining carrying value so zero units
    // clear to exactly zero; a partial return removes at most
    // the carrying value on hand (never below zero), so the
    // units left behind cannot carry a negative value. Any gap
    // between the credit and the value removed is the valuation
    // difference recorded below, not a lost credit.
    vendorCreditCents = poReturnCostCents;
    costCents =
      quantity === onHand.quantity
        ? onHand.valueCents
        : Math.min(poReturnCostCents, Math.max(onHand.valueCents, 0));
  } else if (quantity === onHand.quantity) {
    // Exhausting the pool clears its carrying value to zero,
    // whatever rounding or legacy valuation left in it.
    costCents = onHand.valueCents;
  } else {
    costCents =
      onHand.valueCents <= 0
        ? 0
        : Math.round((onHand.valueCents * quantity) / onHand.quantity);
  }
  if (input.kind === "vendor-return" && poReturnCostCents === null) {
    // An unattributed return credits exactly the carrying value
    // it removes; there is no PO price to preserve.
    vendorCreditCents = costCents;
  }
  const valuationDifferenceCents =
    input.kind === "vendor-return" ? vendorCreditCents - costCents : 0;
  const movement: StockMovement = {
    id: `mov-${input.kind}-${input.reference}-${input.movements.length + 1}`,
    kind: input.kind,
    itemId: input.itemId,
    locationId: input.locationId,
    quantity,
    unitCostCents: Math.round(costCents / quantity),
    valueCents: costCents,
    ...(input.kind === "vendor-return"
      ? { vendorCreditCents, valuationDifferenceCents }
      : {}),
    reference: input.reference,
    ...(purchaseOrderId ? { purchaseOrderId } : {}),
    at: input.at,
  };
  return {
    movement,
    costCents,
    vendorCreditCents,
    valuationDifferenceCents,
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
 * not the receipt's own PO, because shelf stock is fungible.
 *
 * Quantity on hand is not the whole check: after weighted-average
 * consumption the pool can hold the units while carrying less
 * value than the receipt being reversed (receive 1 at 100 and 1
 * at 300, consume 1 at the average 200, and the shelf unit
 * carries 200, not 300), or more (reversing the 100 receipt
 * instead). Removing the full receipt value then leaves zero
 * units at negative or positive value. So a receipt reversal
 * removes only the carrying value the pool holds: an exhausting
 * reversal takes the whole remaining carrying value, clearing
 * zero units to exactly zero, and a partial one takes at most
 * the value on hand, never driving the units left behind
 * negative. The payable still unwinds the full receipt value;
 * the shortfall or surplus is recorded on the reversal as
 * valuationDifferenceCents to account for separately, the same
 * treatment an attributed vendor return gets. */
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
    const receiptValueCents = movementValueCents(original);
    // Carrying value actually removed from the pool. Exhausting
    // the pool clears its value to exactly zero whatever the
    // receipt was worth; a partial reversal removes the receipt
    // value, clamped at the value on hand so the units left
    // behind cannot carry a negative value.
    const removedValueCents =
      original.quantity === onHand.quantity
        ? onHand.valueCents
        : Math.min(receiptValueCents, Math.max(onHand.valueCents, 0));
    return {
      id: `mov-reversal-${original.id}`,
      kind: "reversal",
      itemId: original.itemId,
      locationId: original.locationId,
      quantity: original.quantity,
      unitCostCents: Math.round(removedValueCents / original.quantity),
      valueCents: removedValueCents,
      // Full receipt value unwound from the payable less the
      // carrying value removed: the shortfall (positive) or
      // surplus (negative) to account for separately.
      valuationDifferenceCents: receiptValueCents - removedValueCents,
      reference: original.reference,
      ...(original.purchaseOrderId ? { purchaseOrderId: original.purchaseOrderId } : {}),
      reversesId: original.id,
      at: input.at,
    };
  }
  return {
    id: `mov-reversal-${original.id}`,
    kind: "reversal",
    itemId: original.itemId,
    locationId: original.locationId,
    quantity: original.quantity,
    unitCostCents: original.unitCostCents,
    ...(original.valueCents !== undefined ? { valueCents: original.valueCents } : {}),
    ...(original.vendorCreditCents !== undefined
      ? { vendorCreditCents: original.vendorCreditCents }
      : {}),
    ...(original.valuationDifferenceCents !== undefined
      ? { valuationDifferenceCents: original.valuationDifferenceCents }
      : {}),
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
 * received into the pool, less production and the inventory
 * value vendor returns removed, plus the net of reversals.
 * The payable is this PO's net received value less its net
 * vendor credit, so a reversed receipt or a reversed vendor
 * return moves it back, each by its full payable amount: the
 * PO-priced credit for a return, the whole receipt value for
 * a receipt reversal, not just the carrying value either
 * removed from the pool. When that amount and the carrying
 * value removed differ (a mixed-cost pool exhausted or
 * clamped, by a return or by a receipt reversal after
 * weighted-average consumption), the gap is reported as
 * valuationDifferenceCents, net of reversals, to account for
 * separately instead of leaving it in the payable or in
 * inventory value.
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
  // Credit against the payable, which for an attributed return
  // is the full PO cost even when the inventory value it
  // removed was clamped or cleared at a different amount.
  const vendorCreditCents = attributedOrLegacy
    .filter((m) => m.kind === "vendor-return")
    .reduce((total, m) => total + movementVendorCreditCents(m), 0);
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
      // A reversed vendor return unwinds its full credit from
      // the payable, and a reversed receipt the whole receipt
      // value, not just the inventory value either removed.
      .reduce(
        (s, m) =>
          s +
          (kind === "vendor-return"
            ? movementVendorCreditCents(m)
            : kind === "receipt"
              ? receiptReversalValueCents(m)
              : movementValueCents(m)),
        0
      );
  const valuationDifferenceCents =
    attributedOrLegacy
      .filter((m) => m.kind === "vendor-return")
      .reduce((total, m) => total + movementValuationDifferenceCents(m), 0) -
    pool
      .filter((m) => m.kind === "reversal")
      .filter((m) => {
        const original = input.movements.find((o) => o.id === m.reversesId);
        return (
          original?.kind === "vendor-return" &&
          (original.purchaseOrderId === purchaseOrderId || !original.purchaseOrderId)
        );
      })
      .reduce((total, m) => total + movementValuationDifferenceCents(m), 0) +
    // A receipt reversal's shortfall or surplus belongs to the
    // receipt's PO, the same attribution as its payable unwind.
    pool
      .filter((m) => m.kind === "reversal")
      .filter((m) => {
        const original = input.movements.find((o) => o.id === m.reversesId);
        return (
          original?.kind === "receipt" && original.purchaseOrderId === purchaseOrderId
        );
      })
      .reduce((total, m) => total + movementValuationDifferenceCents(m), 0);
  const poolReceivedCents = sum(pool, "receipt");
  const poolProductionCents = sum(pool, "consumption");
  // Inventory value vendor returns removed from the pool, which
  // is what balanced checks; the payable credit can differ.
  const poolVendorValueCents = sum(pool, "vendor-return");
  return {
    purchaseOrderId,
    receivedQuantity,
    remainingToReceive: input.po.quantity - receivedQuantity,
    receivedCents,
    productionCostCents,
    vendorCreditCents,
    valuationDifferenceCents,
    onHandQuantity: onHand.quantity,
    onHandValueCents: onHand.valueCents,
    payableCents:
      receivedCents - reversalCentsFor("receipt") -
      (vendorCreditCents - reversalCentsFor("vendor-return")),
    balanced:
      onHand.valueCents ===
      poolReceivedCents - poolProductionCents - poolVendorValueCents + reversalNetFor(pool),
  };
}
